import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startScalptaServer } from "../server.mjs";
import * as edge from "../edge.mjs";
import { loadScalpta, configure, evalPipe, exportMesh, renderPng, drawSvg, getSpec, getSpecTopic } from "../edge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const BIN = join(ROOT, "scalpta");
const serverOpts = existsSync(BIN) ? { bin: BIN } : {};

function pngSize(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [dv.getUint32(16), dv.getUint32(20)];
}

function glbJson(bytes) {
  const b = Buffer.from(bytes);
  const len = b.readUInt32LE(12);
  return JSON.parse(b.toString("utf8", 20, 20 + len));
}

test("edge entry points contain zero node:* imports", () => {
  for (const name of ["edge.mjs", "workerd.mjs", "shared.mjs"]) {
    const src = readFileSync(join(HERE, "..", name), "utf8");
    assert.ok(!src.includes("node:"), name + " must not reference node:*");
  }
});

test("HTTP server + edge top-level helpers", async () => {
  const srv = await startScalptaServer({ ...serverOpts, port: 0 });
  try {
    const health = await (await fetch(srv.endpoint + "/health")).json();
    assert.equal(health.status, "ok");
    assert.equal(typeof health.version, "string");
    assert.equal(health.workers, 1);

    configure({ endpoint: srv.endpoint });
    assert.match(await getSpec(), /SCALPTA-PIPE/);
    assert.match(await getSpec({ gbnf: true }), /root\s+::=/);
    assert.match(await getSpec({ dialect: "compact" }), /SCALPTA-DSL/);
    assert.match(await getSpecTopic("deform"), /solidify/);
    await assert.rejects(() => getSpecTopic("nope"), /unknown topic/);

    const obs = await evalPipe("p = box(1, 2, 3)");
    assert.equal(obs.ok, true);
    assert.equal(obs.parts.p.volume, 6);
    assert.match(obs.text, /WT=ok/);
    assert.match(obs.text, /NM=0/);
    assert.equal(typeof obs.elapsed_ms, "number");

    const direct = await evalPipe("p = box(1,1,1)", { endpoint: srv.endpoint, unit: "mm", strict: true });
    assert.match(direct.text, /unit=mm/);

    const code = "p = box(2, 3, 4) | cut(cyl(0.5, 10))";
    for (const fmt of ["glb", "step", "3mf", "stl", "obj"]) {
      const bytes = await exportMesh(code, fmt, { endpoint: srv.endpoint });
      assert.ok(bytes instanceof Uint8Array && bytes.length > 100, fmt);
    }
    const png = await renderPng(code, 128, { endpoint: srv.endpoint });
    assert.deepEqual([png[0], png[1]], [0x89, 0x50]);
    assert.deepEqual(pngSize(png), [128, 128]);
    const svg = await drawSvg(code, { endpoint: srv.endpoint });
    assert.match(svg, /<svg/);

    const multi = "a = box(1,1,1)\nb = box(1,1,1, at=(3,0,0))";
    const sceneGlb = await exportMesh(multi, "glb", { endpoint: srv.endpoint, scene: true });
    assert.deepEqual(glbJson(sceneGlb).nodes.map((n) => n.name).sort(), ["a", "b"]);
    const partGlb = await exportMesh(multi, "glb", { endpoint: srv.endpoint, part: "a" });
    assert.equal(glbJson(partGlb).nodes[0].name, "a");
    await assert.rejects(() => exportMesh(multi, "glb", { endpoint: srv.endpoint, part: "a", scene: true }), /Choose 'part' or 'scene=true'/);

    const warns = [];
    const origWarn = console.warn;
    console.warn = (...args) => warns.push(args.join(" "));
    try {
      await exportMesh(multi, "glb", { endpoint: srv.endpoint });
      assert.equal(warns.length, 1);
      assert.match(warns[0], /only the last part 'b'/);
      await assert.rejects(() => exportMesh(multi, "glb", { endpoint: srv.endpoint, completeScene: true }), /only the last part 'b'/);
    } finally {
      console.warn = origWarn;
    }

    const approxCode = "base = box(2,2,2)\np = base | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))";
    const approxObs = await evalPipe(approxCode, { endpoint: srv.endpoint, strict: false });
    assert.equal(approxObs.boolean_approximate, true);
    assert.match(approxObs.text, /SCULTA_BOOLEAN_APPROXIMATE/);
    await assert.rejects(
      () => exportMesh(approxCode, "glb", { endpoint: srv.endpoint, strict: false }),
      /SCULTA_BOOLEAN_APPROXIMATE/
    );
    await assert.rejects(() => renderPng("p=box(1,1,1)", 2 ** 32 + 1, { endpoint: srv.endpoint }), /32-bit integer/);
    await assert.rejects(() => renderPng("p=box(1,1,1)", 64, { endpoint: srv.endpoint, transparent: true }), /not supported/);
  } finally {
    await srv.close();
  }
});

test("edge engine cache and session parity over HTTP", async () => {
  const srv = await startScalptaServer({ ...serverOpts, port: 0 });
  try {
    const e1 = await loadScalpta({ endpoint: srv.endpoint });
    const e2 = await loadScalpta({ endpoint: srv.endpoint });
    assert.equal(e1, e2);
    const e3 = await loadScalpta({ endpoint: srv.endpoint, fresh: true });
    assert.notEqual(e3, e1);
    assert.match(await e1.spec(), /SCALPTA-PIPE/);
    assert.match(await e1.specTopic("uv"), /TOPIC: uv/);

    const s = e1.createSession();
    try {
      const first = await s.eval("a = box(1,1,1)");
      assert.equal(first.ok, true);
      assert.match(first.text, /WT=ok/);
      assert.equal(s.setUnit("mm"), "mm");
      assert.equal(s.setUnit("millimeters"), "mm");
      const unitRev = s.syncStatus().rev;
      assert.equal(s.syncStatus().rev, unitRev);
      assert.match(s.tx("checkpoint", "v1"), /OK checkpoint 'v1'/);
      const second = await s.eval("b = box(1,1,1, at=(3,0,0))");
      assert.equal(Object.keys(second.parts).length, 2);
      assert.match(second.diff, /\+b/);
      assert.equal(s.syncStatus().parts, 2);
      assert.match(s.tx("rollback", "v1"), /OK rolled back to 'v1'/);
      assert.equal(s.syncStatus().parts, 1);
      assert.match(s.tx("undo"), /OK undo/);
      assert.equal((await s.inspect()).text.includes("parts=1"), true);
      assert.match(await s.inspectPart("a"), /a: V=8/);

      const lint = await s.lint();
      assert.equal(lint.clean, true);
      assert.match(lint.text, /OK lint/);
      await s.eval("clash = box(1,1,1, at=(0.2,0,0.5))");
      const badLint = await s.lint();
      assert.equal(badLint.clean, false);
      assert.ok(badLint.findings.some((f) => f.code === "PART_INTERSECTION"));
      await assert.rejects(() => s.lint({ profile: "nope" }), /unknown lint profile/);

      const inv = await s.invariants("a");
      assert.equal(inv.volume, 1);
      await assert.rejects(() => s.invariants("missing"), /unknown part/);
      const feat = await s.features("a");
      assert.match(feat.text, /features\(a\)/);

      const glb = await s.exportBytes("glb", { part: "a" });
      assert.equal(glbJson(glb).nodes[0].name, "a");
      const sceneGlb = await s.exportSceneBytes();
      assert.equal(glbJson(sceneGlb).nodes.length, 2);
      const png = await s.exportScenePngBytes(64, "iso");
      assert.deepEqual(pngSize(png), [64, 64]);
      const viewPng = await s.exportViewPngBytes({ part: "a", size: 96, view: "top" });
      assert.deepEqual(pngSize(viewPng), [96, 96]);
      await assert.rejects(() => s.exportViewPngBytes({ part: "a", scene: true }), /Choose 'part' or 'scene=true'/);
      await assert.rejects(() => s.exportViewPngBytes({ size: 64, transparent: true }), /not supported/);
      assert.match(await s.exportSceneSvg(), /<svg/);
      const idx = await s.exportIndexedTriangles({ part: "a", normalize: true });
      assert.ok(idx.vertexCount > 0 && idx.indexCount > 0);
      assert.equal(idx.positions.length, idx.vertexCount * 3);
      assert.equal(idx.indices.length, idx.indexCount);

      s.markRendered();
      assert.equal(s.syncStatus().stale_render, false);
      s.tx("reset");
      assert.equal(s.syncStatus().parts, 0);
      assert.throws(() => s.tx("rollback", "missing"), /unknown checkpoint/);
      s.setUnit("mm");
      void s.free();
      await assert.rejects(() => s.eval("a = box(1,1,1)"), /freed/);
      assert.throws(() => s.insertAsset("x.glb", new Uint8Array(1)), /freed/);
    } finally {
      s.free();
    }

    const approx = e1.createSession();
    try {
      await approx.eval("base = box(2,2,2)");
      await approx.eval("p = base | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))", { strict: false });
      const glb = glbJson(await approx.exportBytes("glb"));
      assert.equal(glb.asset.extras.boolean_approximate, true);
      const sceneGlb = glbJson(await approx.exportSceneBytes("glb"));
      assert.equal(sceneGlb.asset.extras.boolean_approximate, true);
      await assert.rejects(
        () => approx.eval("p = base | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))"),
        /SCULTA_BOOLEAN_APPROXIMATE/
      );
      assert.equal(approx.syncStatus().parts, 2);
    } finally {
      approx.free();
    }

    const boxGlb = await exportMesh("p = box(2,2,2)", "glb", { endpoint: srv.endpoint });
    const s2 = e1.createSession();
    try {
      assert.equal(s2.insertAsset("in.glb", boxGlb), "OK");
      const loaded = await s2.eval('q = load("in.glb")');
      assert.equal(loaded.ok, true);
      assert.equal(loaded.parts.q.volume, 8);
      assert.throws(() => s2.insertAsset("../bad.glb", boxGlb), /invalid asset name/);
    } finally {
      s2.free();
    }
  } finally {
    await srv.close();
  }
});

test("Sculta-compatible HTTP routes: spec, eval JSON/text/binary, process, headers, errors", async () => {
  const srv = await startScalptaServer({ ...serverOpts, port: 0 });
  try {
    const specRes = await fetch(srv.endpoint + "/spec?topic=deform");
    assert.equal(specRes.status, 200);
    assert.match(await specRes.text(), /solidify/);
    const gbnfRes = await fetch(srv.endpoint + "/spec?gbnf=1");
    assert.match(await gbnfRes.text(), /root\s+::=/);
    const badTopic = await fetch(srv.endpoint + "/spec?topic=nope");
    assert.equal(badTopic.status, 400);

    const jsonRes = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "p = box(2,2,2)", format: "json" }),
    });
    assert.equal(jsonRes.status, 200);
    assert.ok(jsonRes.headers.get("x-sculta-exec-ms"));
    const jsonBody = await jsonRes.json();
    assert.equal(jsonBody.ok, true);
    assert.equal(jsonBody.parts.p.volume, 8);
    assert.equal(typeof jsonBody.text, "string");

    const textRes = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "p = box(1,1,1)", format: "text" }),
    });
    assert.equal(textRes.status, 200);
    assert.match(await textRes.text(), /WT=ok/);

    const glbRes = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "p = box(2,2,2)", format: "glb", unit: "mm" }),
    });
    assert.equal(glbRes.status, 200);
    assert.equal(glbRes.headers.get("content-type"), "model/gltf-binary");
    assert.equal(glbRes.headers.get("x-sculta-watertight"), "true");
    assert.equal(glbRes.headers.get("x-sculta-nonmanifold"), "0");
    assert.equal(glbRes.headers.get("x-sculta-verts"), "8");
    assert.equal(glbRes.headers.get("x-sculta-faces"), "6");
    assert.ok(new Uint8Array(await glbRes.arrayBuffer()).length > 100);

    const pngRes = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "p = box(1,1,1)", format: "png", size: 64, view: "top" }),
    });
    assert.equal(pngRes.status, 200);
    assert.deepEqual(pngSize(new Uint8Array(await pngRes.arrayBuffer())), [64, 64]);

    for (const body of [{}, { code: 5 }, { code: "p=box(1,1,1)", dialect: "bogus" }, { code: "p=box(1,1,1)", unit: "parsec" }]) {
      const res = await fetch(srv.endpoint + "/v1/eval", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400);
      const err = await res.json();
      assert.equal(err.ok, false);
      assert.equal(typeof err.error, "string");
    }
    const badJson = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(badJson.status, 400);

    const badCode = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "invalid(" }),
    });
    assert.equal(badCode.status, 422);
    assert.equal((await badCode.json()).ok, false);

    const approxRes = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: "p = box(2,2,2) | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))",
        strict: false,
        format: "glb",
      }),
    });
    assert.equal(approxRes.status, 422);
    assert.match((await approxRes.json()).error, /SCULTA_BOOLEAN_APPROXIMATE/);

    const assetsBox = await exportMesh("p = box(2,2,2)", "glb", { endpoint: srv.endpoint });
    const assetEval = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: 'p = load("in.glb")',
        assets: { "in.glb": Buffer.from(assetsBox).toString("base64") },
        format: "json",
      }),
    });
    assert.equal(assetEval.status, 200);
    assert.equal((await assetEval.json()).parts.p.volume, 8);

    const fsGuard = await fetch(srv.endpoint + "/v1/eval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: 'p = load("in.glb")', assets: { "in.glb": "!!!" } }),
    });
    assert.equal(fsGuard.status, 400);

    const lintRes = await fetch(srv.endpoint + "/v1/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "lint", code: "a = box(1,1,1,z0=0)\nb = cyl(0.3,2,z0=1)" }),
    });
    assert.equal(lintRes.status, 200);
    const lintBody = await lintRes.json();
    assert.equal(lintBody.clean, true);
    assert.equal(lintBody.contacts[0].kind, "FlushContact");
    const unknownAction = await fetch(srv.endpoint + "/v1/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "bogus" }),
    });
    assert.equal(unknownAction.status, 400);

    const stl = await exportMesh("p = box(2,4,6)", "stl", { endpoint: srv.endpoint });
    const processRes = await fetch(srv.endpoint + "/v1/process", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        asset_base64: Buffer.from(stl).toString("base64"),
        input_format: "stl",
        output_format: "glb",
        scale: 2,
        center_z0: true,
      }),
    });
    assert.equal(processRes.status, 200);
    assert.equal(processRes.headers.get("x-sculta-watertight"), "true");
    const processed = new Uint8Array(await processRes.arrayBuffer());
    assert.ok(processed.length > 100);
    const decimated = await fetch(srv.endpoint + "/v1/process", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        asset_base64: Buffer.from(stl).toString("base64"),
        input_format: "stl",
        output_format: "stl",
        target_faces: 6,
      }),
    });
    assert.equal(decimated.status, 200);
    assert.equal(Number(decimated.headers.get("x-sculta-faces")) <= 6, true);

    for (const bad of [{}, { asset_base64: "abc", scale: 0 }, { asset_base64: "abc", output_format: "glb", decimate: -1 }]) {
      const res = await fetch(srv.endpoint + "/v1/process", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bad),
      });
      assert.ok(res.status === 400 || res.status === 422);
    }

    const missing = await fetch(srv.endpoint + "/nope");
    assert.equal(missing.status, 404);
    const optionsRes = await fetch(srv.endpoint + "/health", { method: "OPTIONS" });
    assert.equal(optionsRes.status, 204);
    assert.equal(optionsRes.headers.get("access-control-allow-origin"), "*");
  } finally {
    await srv.close();
  }
});
