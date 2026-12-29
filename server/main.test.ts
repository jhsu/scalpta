// SPDX-License-Identifier: GPL-3.0-or-later
// Scalpta contributors, 2026-12-25: tests for the optional Bun HTTP server.

import { describe, expect, test } from "bun:test";
import { connect } from "node:net";
import { resolve } from "node:path";
import {
  JobQueue,
  MAX_BODY_BYTES,
  parseBind,
  parseConfig,
  startServer,
  type ServerConfig,
} from "./main";

const bin = process.env.SCALPTA_BIN ?? resolve(import.meta.dir, "../scalpta");

async function withServer<T>(overrides: Partial<ServerConfig>, fn: (base: string) => Promise<T>): Promise<T> {
  const server = startServer({
    hostname: "127.0.0.1",
    port: 0,
    workers: 2,
    bin,
    timeoutMs: 15_000,
    ...overrides,
  });
  try {
    return await fn(`http://127.0.0.1:${server.port}`);
  } finally {
    server.stop(true);
  }
}

function postEval(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/v1/eval`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function postProcess(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/v1/process`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function boxGlb(base: string): Promise<string> {
  const res = await postEval(base, { code: "p = box(1, 2, 3)", format: "glb" });
  expect(res.status).toBe(200);
  const asset = Buffer.from(await res.arrayBuffer());
  expect(asset.subarray(0, 4).toString("ascii")).toBe("glTF");
  return asset.toString("base64");
}

function rawExchange(port: number, request: string, waitForBody = true): Promise<{ status: number; headers: string; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const split = buffer.indexOf("\r\n\r\n");
      if (split < 0) {
        reject(new Error(`incomplete response: ${buffer}`));
        return;
      }
      const head = buffer.slice(0, split);
      const body = buffer.slice(split + 4);
      const status = Number(head.split(" ")[1]);
      const lengthMatch = /content-length:\s*(\d+)/i.exec(head);
      if (waitForBody && lengthMatch && Buffer.byteLength(body) < Number(lengthMatch[1])) return;
      resolvePromise({ status, headers: head, body });
    };
    socket.setTimeout(5_000, finish);
    socket.on("connect", () => socket.write(request));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const split = buffer.indexOf("\r\n\r\n");
      if (split >= 0) {
        const head = buffer.slice(0, split);
        const lengthMatch = /content-length:\s*(\d+)/i.exec(head);
        if (lengthMatch && Buffer.byteLength(buffer.slice(split + 4)) >= Number(lengthMatch[1])) finish();
      }
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    socket.on("close", () => {
      if (!settled && buffer) finish();
    });
  });
}

async function serverPort(base: string): Promise<number> {
  return Number(new URL(base).port);
}

describe("configuration", () => {
  test("binds loopback by default and parses flags", () => {
    const defaults = parseConfig([], {});
    expect(defaults).not.toBeNull();
    expect(defaults!.hostname).toBe("127.0.0.1");
    expect(defaults!.port).toBe(8080);
    expect(defaults!.workers).toBeGreaterThanOrEqual(1);
    expect(defaults!.workers).toBeLessThanOrEqual(8);
    expect(defaults!.timeoutMs).toBe(15_000);

    expect(parseBind("[::1]:9001")).toEqual({ hostname: "::1", port: 9001 });
    const configured = parseConfig(["--bind", "127.0.0.1:0", "--workers", "999", "--timeout-ms", "500"], {});
    expect(configured!.port).toBe(0);
    expect(configured!.workers).toBe(64);
    expect(configured!.timeoutMs).toBe(500);
    expect(parseConfig(["--help"], {})).toBeNull();
  });

  test("job queue bounds pending work", async () => {
    const queue = new JobQueue(1);
    const first = queue.acquire();
    expect(typeof first).toBe("function");
    const waiting: Promise<() => void>[] = [];
    for (let i = 0; i < 8; i++) {
      const slot = queue.acquire();
      expect(slot).toBeInstanceOf(Promise);
      waiting.push(slot as Promise<() => void>);
    }
    expect(queue.acquire()).toBeNull();
    expect(queue.waitingCount).toBe(8);
    (first as () => void)();
    const release = await waiting[0];
    expect(queue.waitingCount).toBe(7);
    expect(typeof release).toBe("function");
  });
});

describe("HTTP API", () => {
  test("health, spec, and unknown routes", async () => {
    await withServer({}, async (base) => {
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ status: "ok", version: "0.2.0", workers: 2 });

      const spec = await fetch(`${base}/spec`);
      expect(spec.status).toBe(200);
      expect(spec.headers.get("content-type")).toContain("text/plain");
      expect(await spec.text()).toContain("SCALPTA-PIPE");

      const compact = await fetch(`${base}/spec?dialect=compact`);
      expect(compact.status).toBe(200);
      expect(await compact.text()).toContain("SCALPTA-DSL");

      const gbnf = await fetch(`${base}/spec?gbnf=1`);
      expect(gbnf.status).toBe(200);
      expect(await gbnf.text()).toContain("root");

      const limits = await fetch(`${base}/spec?topic=limits`);
      expect(limits.status).toBe(200);
      expect(await limits.text()).toContain("Statements per eval");

      const unknownTopic = await fetch(`${base}/spec?topic=bogus`);
      expect(unknownTopic.status).toBe(400);
      expect((await unknownTopic.json()).ok).toBe(false);

      const unknownRoute = await fetch(`${base}/nope`);
      expect(unknownRoute.status).toBe(404);
      expect((await unknownRoute.json()).ok).toBe(false);
    });
  });

  test("eval returns JSON, text, binary formats and invariants", async () => {
    await withServer({}, async (base) => {
      const jsonRes = await postEval(base, { code: "p = box(1, 2, 3)", unit: "mm" });
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get("x-sculta-exec-ms")).toBeTruthy();
      const json = await jsonRes.json();
      expect(json.ok).toBe(true);
      expect(json.boolean_approximate).toBe(false);
      expect(typeof json.elapsed_ms).toBe("number");
      expect(json.text).toContain("OK parts=1 unit=mm op=1");
      expect(json.text).toContain("p: V=8 F=6");
      expect(json.parts[0].faces).toBe(6);
      expect(json.parts[0].volume).toBe(6);
      expect(Array.isArray(json.warnings)).toBe(true);
      expect(typeof json.diff).toBe("string");

      const textRes = await postEval(base, { code: "p = box(1, 1, 1)", format: "text" });
      expect(textRes.status).toBe(200);
      expect(textRes.headers.get("content-type")).toContain("text/plain");
      expect(await textRes.text()).toStartWith("OK parts=1 unit=m op=1");

      const glbRes = await postEval(base, { code: "p = box(1, 2, 3)", format: "glb" });
      expect(glbRes.status).toBe(200);
      expect(glbRes.headers.get("content-type")).toBe("model/gltf-binary");
      expect(glbRes.headers.get("x-sculta-watertight")).toBe("true");
      expect(glbRes.headers.get("x-sculta-nonmanifold")).toBe("0");
      expect(glbRes.headers.get("x-sculta-verts")).toBe("8");
      expect(glbRes.headers.get("x-sculta-faces")).toBe("6");
      const glb = Buffer.from(await glbRes.arrayBuffer());
      expect(glb.subarray(0, 4).toString("ascii")).toBe("glTF");

      const pngRes = await postEval(base, { code: "p = box(1, 1, 1)", format: "png", size: 64 });
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await pngRes.arrayBuffer()).subarray(0, 4).toString("hex")).toBe("89504e47");

      const partRes = await postEval(base, {
        code: "a = box(1, 1, 1)\nb = cyl(0.5, 2, segs=8)",
        format: "glb",
        part: "a",
      });
      expect(partRes.status).toBe(200);
      expect(partRes.headers.get("x-sculta-faces")).toBe("6");
      expect(partRes.headers.get("x-sculta-verts")).toBe("8");

      const badUnit = await postEval(base, { code: "p = box(1, 1, 1)", unit: "parsec" });
      expect(badUnit.status).toBe(400);
      expect((await badUnit.json()).ok).toBe(false);

      const badDialect = await postEval(base, { code: "p = box(1, 1, 1)", dialect: "nope" });
      expect(badDialect.status).toBe(400);

      const missingCode = await postEval(base, { format: "json" });
      expect(missingCode.status).toBe(400);
      const malformed = await fetch(`${base}/v1/eval`, { method: "POST", body: "{" });
      expect(malformed.status).toBe(400);
    });
  });

  test("strict manifold and shifted-boolean errors are enforced", async () => {
    await withServer({}, async (base) => {
      const shifted = "p=box(2,2,2)|add(box(1,1,1)|rot(0,0,0.0000001),at=(1.499999,1,1.5))";
      const strictJson = await postEval(base, { code: shifted, strict: true, format: "json" });
      expect(strictJson.status).toBe(422);
      expect((await strictJson.json()).error).toContain("SCULTA_BOOLEAN_APPROXIMATE");

      const looseJson = await postEval(base, { code: shifted, strict: false, format: "json" });
      expect(looseJson.status).toBe(200);
      expect((await looseJson.json()).boolean_approximate).toBe(true);

      const looseBinary = await postEval(base, { code: shifted, strict: false, format: "glb" });
      expect(looseBinary.status).toBe(422);
      expect((await looseBinary.json()).error).toContain("SCULTA_BOOLEAN_APPROXIMATE");

      const syntax = await postEval(base, { code: "p = box(" });
      expect(syntax.status).toBe(422);
      expect((await syntax.json()).ok).toBe(false);
    });
  });

  test("script isolation: --no-fs and private --fs-root for staged assets", async () => {
    await withServer({}, async (base) => {
      const hostLoad = await postEval(base, { code: 'p = load("/etc/hosts")' });
      expect(hostLoad.status).toBe(422);
      expect((await hostLoad.json()).error).toContain("filesystem imports are disabled");

      const hostInclude = await postEval(base, { code: 'include("/etc/hosts")' });
      expect(hostInclude.status).toBe(422);
      expect((await hostInclude.json()).error).toContain("filesystem imports are disabled");

      const traversal = await postEval(base, {
        code: 'p = load("../escape.glb")',
        assets: { "../escape.glb": "AA==" },
      });
      expect(traversal.status).toBe(400);
      expect((await traversal.json()).error).toContain("invalid asset path");

      const asset = await boxGlb(base);
      const loaded = await postEval(base, {
        code: 'p = load("part.glb") | scale(0.5, 0.5, 0.5)',
        format: "glb",
        assets: { "part.glb": asset },
      });
      expect(loaded.status).toBe(200);
      expect(loaded.headers.get("x-sculta-watertight")).toBe("true");
      expect(loaded.headers.get("x-sculta-verts")).toBe("8");
      expect(Number(loaded.headers.get("x-sculta-faces"))).toBeGreaterThan(0);

      const escapeWithRoot = await postEval(base, {
        code: 'p = load("/etc/hosts")',
        assets: { "part.glb": asset },
      });
      expect(escapeWithRoot.status).toBe(422);
      expect((await escapeWithRoot.json()).ok).toBe(false);

      const badBase64 = await postEval(base, { code: "p = box(1,1,1)", assets: { "x.glb": "!!!" } });
      expect(badBase64.status).toBe(400);
      expect((await badBase64.json()).error).toContain("base64");
    });
  });

  test("process imports in-memory assets, transforms, and exports", async () => {
    await withServer({}, async (base) => {
      const asset = await boxGlb(base);
      const processed = await postProcess(base, {
        asset_base64: asset,
        input_format: "glb",
        output_format: "glb",
        scale: 2,
        center_z0: true,
        decimate: 0.5,
      });
      expect(processed.status).toBe(200);
      expect(processed.headers.get("content-type")).toBe("model/gltf-binary");
      expect(processed.headers.get("x-sculta-watertight")).toBe("true");
      expect(processed.headers.get("x-sculta-faces")).toBeTruthy();
      const out = Buffer.from(await processed.arrayBuffer());
      expect(out.subarray(0, 4).toString("ascii")).toBe("glTF");

      const inspected = await postEval(base, {
        code: 'p = load("processed.glb")',
        format: "json",
        assets: { "processed.glb": out.toString("base64") },
      });
      expect(inspected.status).toBe(200);
      const part = (await inspected.json()).parts[0];
      expect(part.bbox_min[2]).toBeCloseTo(0, 4);
      expect(part.size[0]).toBeCloseTo(2, 4);
      expect(part.size[1]).toBeCloseTo(4, 4);
      expect(part.size[2]).toBeCloseTo(6, 4);

      const png = await postProcess(base, {
        asset_base64: asset,
        output_format: "png",
        size: 64,
      });
      expect(png.status).toBe(200);
      expect(png.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await png.arrayBuffer()).subarray(0, 4).toString("hex")).toBe("89504e47");

      const missing = await postProcess(base, {});
      expect(missing.status).toBe(400);
      const badBase64 = await postProcess(base, { asset_base64: "@@@" });
      expect(badBase64.status).toBe(400);
      const badScale = await postProcess(base, { asset_base64: asset, scale: 0 });
      expect(badScale.status).toBe(400);
      const nullScale = await postProcess(base, { asset_base64: asset, scale: null });
      expect(nullScale.status).toBe(400);
      const badDecimate = await postProcess(base, { asset_base64: asset, decimate: 1.5 });
      expect(badDecimate.status).toBe(422);
      const badFormat = await postProcess(base, { asset_base64: asset, output_format: "nope" });
      expect(badFormat.status).toBe(400);
      const badInput = await postProcess(base, { asset_base64: asset, input_format: "nope" });
      expect(badInput.status).toBe(422);
      const badUnit = await postProcess(base, { asset_base64: asset, unit: "parsec" });
      expect(badUnit.status).toBe(400);
    });
  });
});

describe("limits", () => {
  test("statement limit rejects oversized scripts", async () => {
    await withServer({}, async (base) => {
      const code = Array.from({ length: 1025 }, (_, i) => `p${i} = box(1, 1, 1)`).join("\n");
      const res = await postEval(base, { code });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("statement limit");
    });
  });

  test("body, header, and chunked limits", async () => {
    await withServer({}, async (base) => {
      const port = await serverPort(base);
      const tooLarge = await rawExchange(
        port,
        `POST /v1/eval HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${MAX_BODY_BYTES + 1}\r\n\r\n`,
      );
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body).toContain("payload exceeds");

      const malformed = await rawExchange(
        port,
        "POST /v1/eval HTTP/1.1\r\nHost: localhost\r\nContent-Length: nope\r\n\r\n",
      );
      expect(malformed.status).toBe(400);

      const chunked = await rawExchange(
        port,
        "POST /v1/eval HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n",
      );
      expect(chunked.status).toBe(501);
      expect(chunked.body).toContain("chunked");

      let tooManyHeaders = "GET /health HTTP/1.1\r\nHost: localhost\r\n";
      for (let i = 0; i < 70; i++) tooManyHeaders += `X-Test-${i}: value\r\n`;
      const headerLimit = await rawExchange(port, tooManyHeaders + "\r\n");
      expect(headerLimit.status).toBe(431);
      expect(headerLimit.body).toContain("too many headers");
    });
  });

  test("execution timeout returns 504", async () => {
    await withServer({ timeoutMs: 1 }, async (base) => {
      const res = await postEval(base, { code: "p = box(1, 1, 1)" });
      expect(res.status).toBe(504);
      expect((await res.json()).error).toContain("timed out");
    });
  });
});
