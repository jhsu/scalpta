#!/usr/bin/env bun
// Zero-dependency Bun HTTP server exposing the Sculta HTTP API on top of the local Scalpta CLI.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const VERSION = "0.2.0";
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
export const MAX_STATEMENTS = 1024;
const MAX_STDERR_BYTES = 1024 * 1024;
const MAX_ASSETS = 128;
const MAX_FACES = 200_000;
const MAX_IMPORT_BYTES = 33_554_432;
const DEFAULT_TIMEOUT_MS = 15_000;

const LOAD_LIMIT_ARGS = ["--max-faces", String(MAX_FACES), "--max-import-bytes", String(MAX_IMPORT_BYTES)];

const LIMITS_TOPIC = `Scalpta-Pipe // Script, Geometry & Server Limits:
  - Statements per eval: ${MAX_STATEMENTS} (line-based server guard; Scalpta CLI also caps ranges/comprehensions)
  - Host filesystem: disabled (--no-fs); uploaded assets use a private per-request --fs-root
  - Request body: ${MAX_BODY_BYTES} bytes; Content-Length required (chunked transfer encoding is rejected)
  - Request execution timeout: ${DEFAULT_TIMEOUT_MS / 1000}s by default (--timeout-ms)
  - Worker queue: workers * 8 pending jobs, then 503 Service Unavailable
  - Imports: ${MAX_FACES} faces and ${MAX_IMPORT_BYTES} bytes per file (up to ${MAX_ASSETS} uploaded assets)
  - Output: ${MAX_OUTPUT_BYTES} bytes per subprocess stream/file
`;

export interface ServerConfig {
  hostname: string;
  port: number;
  workers: number;
  bin: string;
  timeoutMs: number;
}

export interface CliResult {
  exitCode: number | null;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
  overflow: boolean;
  spawnError?: string;
}

export class JobQueue {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  readonly capacity: number;

  constructor(readonly workers: number) {
    this.capacity = workers * 8;
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.waiting.length;
  }

  /** Returns a release function, a promise for one when queued, or null when saturated. */
  acquire(): (() => void) | Promise<() => void> | null {
    if (this.active < this.workers && this.waiting.length === 0) {
      this.active++;
      return this.grant();
    }
    if (this.waiting.length >= this.capacity) return null;
    return new Promise((resolve) => {
      this.waiting.push(() => resolve(this.grant()));
    });
  }

  private grant(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    };
  }
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function errorResponse(status: number, message: string, headers: Record<string, string> = {}, withOk = true): Response {
  return jsonResponse(status, withOk ? { ok: false, error: message } : { error: message }, headers);
}

function textResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
}

function contentLength(req: Request): number | null {
  const raw = req.headers.get("content-length");
  if (raw === null) return null;
  if (!/^\d+$/.test(raw.trim())) return NaN;
  return Number(raw);
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readLimited(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  onOverflow: () => void,
): Promise<{ bytes: Uint8Array; overflow: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflow = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > limit) {
        const keep = value.subarray(0, Math.max(0, limit - total));
        if (keep.byteLength > 0) {
          chunks.push(keep);
          total += keep.byteLength;
        }
        overflow = true;
        onOverflow();
        try {
          await reader.cancel();
        } catch {
          // The process may already be gone.
        }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // Stream errors after a timeout/kill still return any bytes already captured.
  }
  return { bytes: concatBytes(chunks, total), overflow };
}

export async function runCli(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<CliResult> {
  if (!(timeoutMs > 0)) {
    return { exitCode: null, stdout: new Uint8Array(0), stderr: "", timedOut: true, overflow: false };
  }
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([bin, ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, TMPDIR: cwd },
    });
  } catch (err) {
    return {
      exitCode: null,
      stdout: new Uint8Array(0),
      stderr: "",
      timedOut: false,
      overflow: false,
      spawnError: err instanceof Error ? err.message : String(err),
    };
  }

  let timedOut = false;
  let overflow = false;
  const kill = () => {
    try {
      proc.kill("SIGKILL");
    } catch {
      try {
        proc.kill();
      } catch {
        // Already exited.
      }
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, Math.max(1, timeoutMs));

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readLimited(proc.stdout as ReadableStream<Uint8Array>, MAX_OUTPUT_BYTES, () => {
        overflow = true;
        kill();
      }),
      readLimited(proc.stderr as ReadableStream<Uint8Array>, MAX_STDERR_BYTES, () => {
        overflow = true;
        kill();
      }),
      proc.exited,
    ]);
    return {
      exitCode,
      stdout: stdout.bytes,
      stderr: new TextDecoder().decode(stderr.bytes),
      timedOut,
      overflow,
    };
  } finally {
    clearTimeout(timer);
  }
}

function cleanCliError(stderr: string, fallback = "scalpta CLI failed"): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("ERR: ")) return lines[i].slice(5);
  }
  return lines[lines.length - 1] ?? fallback;
}

function cliFailure(res: CliResult, exportContext = false): Response {
  if (res.timedOut) return errorResponse(504, "request timed out");
  if (res.overflow) return errorResponse(502, "subprocess output exceeds limit");
  const message = res.spawnError ?? cleanCliError(res.stderr);
  if (res.spawnError) return errorResponse(500, message);
  if (res.exitCode === 3) return errorResponse(422, message);
  if (res.exitCode === 1) {
    if (exportContext && /unsupported export format/i.test(message)) return errorResponse(400, message);
    return errorResponse(422, message);
  }
  if (res.exitCode === 2) return errorResponse(500, message);
  return errorResponse(500, message || `scalpta exited with code ${res.exitCode}`);
}

function parseObservation(stdout: Uint8Array): Record<string, any> | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(stdout).trim());
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function fixed(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Object.is(value, -0) || Math.abs(value) < 5e-15) value = 0;
  return value.toFixed(decimals);
}

function trimmed(value: number, decimals: number): string {
  const s = fixed(value, decimals).replace(/0+$/, "").replace(/\.$/, "");
  return s === "" || s === "-0" ? "0" : s;
}

function volume(value: number): string {
  return value !== 0 && Math.abs(value) < 0.01 ? fixed(value, 5) : fixed(value, 3);
}

function observationText(obs: Record<string, any>): string {
  const parts: any[] = Array.isArray(obs.parts) ? obs.parts : [];
  let out = `${obs.ok ? "OK" : "WARN"} parts=${parts.length} unit=${obs.unit} op=${obs.op}`;
  if (obs.boolean_approximate) out += " boolean_approximate=true";
  out += "\n";
  for (const p of parts) {
    const wt = p.watertight ? "ok" : "OPEN";
    out += `  ${p.name}: V=${p.verts} F=${p.faces} T=${p.tris} g=${p.genus} WT=${wt} NM=${p.non_manifold_edges} B=${p.boundary_edges} vol=${volume(p.volume)} size=(${trimmed(p.size[0], 3)},${trimmed(p.size[1], 3)},${trimmed(p.size[2], 3)}) bbox=[(${trimmed(p.bbox_min[0], 3)},${trimmed(p.bbox_min[1], 3)},${trimmed(p.bbox_min[2], 3)})..(${trimmed(p.bbox_max[0], 3)},${trimmed(p.bbox_max[1], 3)},${trimmed(p.bbox_max[2], 3)})]\n`;
  }
  if (obs.diff) out += `diff: ${obs.diff}\n`;
  for (const s of Array.isArray(obs.sections) ? obs.sections : []) {
    out += `  section(${s.part}, z=${trimmed(s.z, 3)}): loops=${s.loops} area=${trimmed(s.area, 4)} perim=${trimmed(s.perimeter, 4)}\n`;
  }
  for (const w of Array.isArray(obs.warnings) ? obs.warnings : []) out += `  WARN: ${w}\n`;
  return out;
}

const UNITS = new Map<string, string>([
  ["m", "m"], ["meter", "m"], ["meters", "m"], ["metre", "m"], ["metres", "m"],
  ["mm", "mm"], ["millimeter", "mm"], ["millimeters", "mm"], ["millimetre", "mm"], ["millimetres", "mm"],
  ["cm", "cm"], ["centimeter", "cm"], ["centimeters", "cm"], ["centimetre", "cm"], ["centimetres", "cm"],
  ["um", "um"], ["micron", "um"], ["microns", "um"], ["micrometer", "um"], ["micrometers", "um"],
  ["micrometre", "um"], ["micrometres", "um"],
  ["in", "in"], ["inch", "in"], ["inches", "in"],
  ["ft", "ft"], ["foot", "ft"], ["feet", "ft"],
]);

function parseUnit(raw: string): string | null {
  return UNITS.get(raw.trim().toLowerCase()) ?? null;
}

function parseDialect(raw: string): string | null {
  const low = raw.trim().toLowerCase();
  if (["pipe", "scalpta-pipe", "sculta-pipe", "a", "default"].includes(low)) return "pipe";
  if (["compact", "dsl", "scalpta-dsl", "sculta-dsl", "b"].includes(low)) return "compact";
  return null;
}

function contentTypes(format: string): string {
  switch (format) {
    case "glb": return "model/gltf-binary";
    case "gltf": return "model/gltf+json";
    case "obj": return "text/plain; charset=utf-8";
    case "stl": return "model/stl";
    case "3mf": return "model/3mf";
    case "step": case "stp": return "application/step";
    case "png": return "image/png";
    case "svg": return "image/svg+xml";
    default: return "application/octet-stream";
  }
}

const INPUT_FORMATS = new Set(["glb", "obj", "stl", "3mf", "ply", "off", "dxf", "svg"]);
const OUTPUT_FORMATS = new Set(["glb", "gltf", "obj", "stl", "3mf", "ply", "off", "step", "stp", "usda", "dxf", "svg", "png"]);

function parseJsonBody(body: Uint8Array): Record<string, any> | Response {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch (err) {
    return errorResponse(400, `invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return errorResponse(400, "JSON request body must be an object");
  }
  return value as Record<string, any>;
}

function decodeBase64(input: string): Uint8Array {
  const bytes = new TextEncoder().encode(input);
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    if (b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue;
    if (b === 61) break;
    let val: number;
    if (b >= 65 && b <= 90) val = b - 65;
    else if (b >= 97 && b <= 122) val = b - 97 + 26;
    else if (b >= 48 && b <= 57) val = b - 48 + 52;
    else if (b === 43 || b === 45) val = 62;
    else if (b === 47 || b === 95) val = 63;
    else throw new Error(`invalid base64 byte 0x${b.toString(16).padStart(2, "0")}`);
    buf = (buf << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function assetParts(key: string): string[] | null {
  if (!key || key.includes("\0") || key.includes("\\") || key.startsWith("/") || /^[A-Za-z]:/.test(key)) return null;
  const parts = key.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts;
}

function statementLimitExceeded(code: string): boolean {
  let count = 0;
  for (const raw of code.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^[|,)\]}]/.test(line)) continue;
    count++;
    if (count > MAX_STATEMENTS) return true;
  }
  return false;
}

function isU64(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && Number.isFinite(value);
}

async function stageAsset(tmp: string, key: string, bytes: Uint8Array): Promise<void> {
  const parts = assetParts(key);
  if (!parts) throw new Error(`invalid asset path '${key}'`);
  const target = join(tmp, ...parts);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, bytes, { mode: 0o600 });
}

export interface AppContext {
  config: ServerConfig;
  queue: JobQueue;
  specCache: Map<string, string>;
}

export function createHandler(config: ServerConfig): { fetch: (req: Request) => Promise<Response>; queue: JobQueue } {
  const queue = new JobQueue(config.workers);
  const specCache = new Map<string, string>();
  const ctx: AppContext = { config, queue, specCache };

  return {
    queue,
    fetch: async (req: Request): Promise<Response> => {
      try {
        if ((req.headers.get("transfer-encoding") ?? "").toLowerCase().includes("chunked")) {
          return errorResponse(501, "chunked transfer-encoding not supported; send Content-Length", {}, false);
        }
        const len = contentLength(req);
        if (Number.isNaN(len)) {
          return errorResponse(400, "invalid Content-Length header", {}, false);
        }
        if (len !== null && len > MAX_BODY_BYTES) {
          return errorResponse(413, `payload exceeds ${MAX_BODY_BYTES} bytes`, {}, false);
        }
        let headerCount = 0;
        for (const _ of req.headers) {
          headerCount++;
          if (headerCount > 64) return errorResponse(431, "too many headers", {}, false);
        }

        const acquisition = queue.acquire();
        if (acquisition === null) {
          return errorResponse(503, "worker queue saturated", { "retry-after": "1" });
        }
        const release = typeof acquisition === "function" ? acquisition : await acquisition;
        try {
          const url = new URL(req.url);
          let body = new Uint8Array(0);
          if (req.method !== "GET" && req.method !== "HEAD") {
            let buffer: ArrayBuffer;
            try {
              buffer = await req.arrayBuffer();
            } catch (err) {
              return errorResponse(413, `payload exceeds ${MAX_BODY_BYTES} bytes`, {}, false);
            }
            if (buffer.byteLength > MAX_BODY_BYTES) {
              return errorResponse(413, `payload exceeds ${MAX_BODY_BYTES} bytes`, {}, false);
            }
            body = new Uint8Array(buffer);
          }
          return await route(ctx, req, url, body);
        } finally {
          release();
        }
      } catch (err) {
        console.error("ERR: request handling failed:", err);
        return errorResponse(500, "internal server error");
      }
    },
  };
}

async function route(ctx: AppContext, req: Request, url: URL, body: Uint8Array): Promise<Response> {
  const method = req.method;
  const path = url.pathname;
  if (method === "GET" && path === "/health") {
    return jsonResponse(200, { status: "ok", version: VERSION, workers: ctx.config.workers });
  }
  if (method === "GET" && path === "/spec") return handleSpec(ctx, url);
  if (method === "POST" && path === "/v1/eval") return handleEval(ctx, body);
  if (method === "POST" && path === "/v1/process") return handleProcess(ctx, body);
  return errorResponse(
    404,
    `unknown route ${method} ${url.pathname}${url.search}; valid endpoints: GET /health, GET /spec, POST /v1/eval, POST /v1/process`,
  );
}

async function runSpecCli(ctx: AppContext, args: string[]): Promise<Response> {
  const key = args.join("\0");
  const cached = ctx.specCache.get(key);
  if (cached !== undefined) return textResponse(200, cached);
  const res = await runCli(ctx.config.bin, ["spec", ...args], tmpdir(), ctx.config.timeoutMs);
  if (res.timedOut) return errorResponse(504, "request timed out");
  if (res.exitCode !== 0) {
    if (res.exitCode === 2) return errorResponse(400, cleanCliError(res.stderr, "spec request failed"));
    return cliFailure(res);
  }
  const text = new TextDecoder().decode(res.stdout);
  ctx.specCache.set(key, text);
  return textResponse(200, text);
}

async function handleSpec(ctx: AppContext, url: URL): Promise<Response> {
  const params = url.searchParams;
  const topic = params.get("topic");
  if (topic) {
    if (topic.trim().toLowerCase() === "limits") return textResponse(200, LIMITS_TOPIC);
    return runSpecCli(ctx, ["--topic", topic]);
  }
  if (params.get("gbnf") === "1") return runSpecCli(ctx, ["--gbnf"]);
  if (params.get("dialect") === "compact") return runSpecCli(ctx, ["--dialect", "compact"]);
  return runSpecCli(ctx, []);
}

async function handleEval(ctx: AppContext, body: Uint8Array): Promise<Response> {
  const started = performance.now();
  const parsed = parseJsonBody(body);
  if (parsed instanceof Response) return parsed;
  const req = parsed;

  if (typeof req.code !== "string") return errorResponse(400, "missing 'code' string");
  const code = req.code;
  if (statementLimitExceeded(code)) return errorResponse(422, `script exceeds ${MAX_STATEMENTS} statement limit`);

  const strict = typeof req.strict === "boolean" ? req.strict : true;
  const dialectRaw = typeof req.dialect === "string" ? req.dialect : "pipe";
  const dialect = parseDialect(dialectRaw);
  if (!dialect) return errorResponse(400, `unknown dialect '${dialectRaw}' (use 'pipe' or 'compact')`);

  const formatRaw = typeof req.format === "string" ? req.format : "json";
  const format = formatRaw.replace(/^\.+/, "").toLowerCase();
  const textMode = format === "text";
  const jsonMode = format === "json";
  if (!textMode && !jsonMode && !/^[a-z0-9]+$/.test(format)) {
    return errorResponse(400, `unsupported export format '${format}'`);
  }
  const size = isU64(req.size) ? Math.min(req.size, 2048) : 512;
  const part = typeof req.part === "string" ? req.part : undefined;

  let unit = "m";
  if (typeof req.unit === "string") {
    const parsedUnit = parseUnit(req.unit);
    if (!parsedUnit) return errorResponse(400, `unknown unit '${req.unit}'`);
    unit = parsedUnit;
  }

  let stagedAssets: Array<{ key: string; bytes: Uint8Array }> = [];
  if (req.assets && typeof req.assets === "object" && !Array.isArray(req.assets)) {
    const entries = Object.entries(req.assets as Record<string, unknown>);
    if (entries.length > MAX_ASSETS) return errorResponse(400, `too many assets (max ${MAX_ASSETS})`);
    for (const [key, value] of entries) {
      if (typeof value !== "string") continue;
      if (!assetParts(key)) return errorResponse(400, `invalid asset path '${key}'`);
      let bytes: Uint8Array;
      try {
        bytes = decodeBase64(value);
      } catch (err) {
        return errorResponse(400, `asset '${key}' base64 decode: ${err instanceof Error ? err.message : String(err)}`);
      }
      stagedAssets.push({ key, bytes });
    }
  }

  if (part !== undefined && !jsonMode && !textMode && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) {
    return errorResponse(422, `unknown part '${part}'`);
  }

  let tmp: string;
  try {
    tmp = await mkdtemp(join(tmpdir(), "scalpta-server-"));
  } catch (err) {
    return errorResponse(500, "failed to create request workspace");
  }

  try {
    const assetNames = new Set(stagedAssets.map((a) => a.key));
    let scriptName: string;
    do {
      scriptName = `script-${crypto.randomUUID()}.scalpta`;
    } while (assetNames.has(scriptName));
    const scriptPath = join(tmp, scriptName);

    let script = code;
    if (part !== undefined && !jsonMode && !textMode) {
      script += `\n${part} = ${part} | move(0, 0, 0)\n`;
    }
    await writeFile(scriptPath, script, { mode: 0o600 });

    for (const asset of stagedAssets) await stageAsset(tmp, asset.key, asset.bytes);
    const fsRoot = stagedAssets.length > 0 ? tmp : undefined;

    const args = ["eval", "--dialect", dialect, strict ? "--strict" : "--no-strict", "--unit", unit];
    if (fsRoot) args.push("--fs-root", fsRoot);
    else args.push("--no-fs");
    args.push(...LOAD_LIMIT_ARGS);

    let outPath: string | undefined;
    if (jsonMode) {
      args.push("--json");
    } else if (textMode) {
      // Plain text observation, matching scalpta eval output.
    } else {
      outPath = join(tmp, `output-${crypto.randomUUID()}.${format}`);
      args.push("--json", "--out", outPath);
      if (format === "png") args.push("--size", String(size));
    }
    args.push(scriptPath);

    const deadline = Date.now() + ctx.config.timeoutMs;
    const res = await runCli(ctx.config.bin, args, tmp, deadline - Date.now());
    if (res.exitCode !== 0 || res.timedOut || res.overflow || res.spawnError) {
      return cliFailure(res, !jsonMode && !textMode);
    }

    if (textMode) {
      const ms = performance.now() - started;
      const text = new TextDecoder().decode(res.stdout);
      return new Response(text, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", "x-sculta-exec-ms": ms.toFixed(2) },
      });
    }

    const obs = parseObservation(res.stdout);
    if (!obs) return errorResponse(500, "invalid Scalpta observation output");

    if (jsonMode) {
      const ms = performance.now() - started;
      return jsonResponse(
        200,
        {
          ok: Boolean(obs.ok),
          boolean_approximate: Boolean(obs.boolean_approximate),
          elapsed_ms: Math.round(ms * 100) / 100,
          text: observationText(obs),
          parts: Array.isArray(obs.parts) ? obs.parts : [],
          diff: typeof obs.diff === "string" ? obs.diff : "",
          warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
        },
        { "x-sculta-exec-ms": ms.toFixed(2) },
      );
    }

    if (obs.boolean_approximate) {
      return jsonResponse(422, {
        ok: false,
        error: "SCULTA_BOOLEAN_APPROXIMATE: request format=json to review the shifted Boolean before exporting",
        warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
      });
    }

    const parts: any[] = Array.isArray(obs.parts) ? obs.parts : [];
    const chosen = part !== undefined ? parts.find((p) => p.name === part) : parts[parts.length - 1];
    if (!chosen) return errorResponse(422, part !== undefined ? `unknown part '${part}'` : "scene has no parts");
    if (!outPath) return errorResponse(500, "missing output path");

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(outPath));
    } catch {
      return errorResponse(500, "export did not produce output");
    }
    if (bytes.byteLength > MAX_OUTPUT_BYTES) return errorResponse(502, "exported output exceeds limit");

    const ms = performance.now() - started;
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": contentTypes(format),
        "x-sculta-exec-ms": ms.toFixed(2),
        "x-sculta-watertight": chosen.watertight ? "true" : "false",
        "x-sculta-nonmanifold": String(chosen.non_manifold_edges ?? 0),
        "x-sculta-verts": String(chosen.verts ?? 0),
        "x-sculta-faces": String(chosen.faces ?? 0),
      },
    });
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

function scaleFromRequest(req: Record<string, any>): { ok: true; value: [number, number, number] | null } | { ok: false; error: string } {
  if (!("scale" in req)) return { ok: true, value: null };
  const raw = req.scale;
  let scale: [number, number, number] | null = null;
  if (typeof raw === "number") {
    scale = [raw, raw, raw];
  } else if (Array.isArray(raw) && raw.length === 3 && raw.every((x) => typeof x === "number")) {
    scale = [raw[0], raw[1], raw[2]];
  }
  if (!scale) return { ok: false, error: "'scale' must be a non-zero number or 3-element array [sx, sy, sz]" };
  if (scale.some((x) => !Number.isFinite(x) || Math.abs(x) <= 1e-9)) {
    return { ok: false, error: "'scale' values must be finite and non-zero" };
  }
  return { ok: true, value: scale };
}

function processLoadLine(inputName: string, yup: boolean | undefined): string {
  const file = JSON.stringify(inputName);
  return yup === undefined ? `p = load(${file})` : `p = load(${file}, yup=${yup})`;
}

function processScript(
  inputName: string,
  yup: boolean | undefined,
  scale: [number, number, number] | null,
  centerZ0: boolean,
  decimateRatio: number | null,
): string {
  const lines = [processLoadLine(inputName, yup)];
  if (scale) lines.push(`p = p | scale(${scale[0]}, ${scale[1]}, ${scale[2]})`);
  if (centerZ0) lines.push("p = p | align(x, center, 0) | align(y, center, 0) | align(z, min, 0)");
  if (decimateRatio !== null) lines.push(`p = p | decimate(ratio=${decimateRatio})`);
  return lines.join("\n") + "\n";
}

async function handleProcess(ctx: AppContext, body: Uint8Array): Promise<Response> {
  const started = performance.now();
  const parsed = parseJsonBody(body);
  if (parsed instanceof Response) return parsed;
  const req = parsed;

  if (typeof req.asset_base64 !== "string") return errorResponse(400, "missing 'asset_base64'");
  let raw: Uint8Array;
  try {
    raw = decodeBase64(req.asset_base64);
  } catch (err) {
    return errorResponse(400, err instanceof Error ? err.message : String(err));
  }

  const inputFormatRaw = typeof req.input_format === "string" ? req.input_format : "glb";
  const inputFormat = inputFormatRaw.trim().replace(/^\.+/, "").toLowerCase();
  if (!INPUT_FORMATS.has(inputFormat)) {
    return errorResponse(422, `unsupported import format '${inputFormat}'`);
  }
  const outputFormatRaw = typeof req.output_format === "string" ? req.output_format : "glb";
  const outputFormat = outputFormatRaw.trim().replace(/^\.+/, "").toLowerCase();
  if (!OUTPUT_FORMATS.has(outputFormat)) {
    return errorResponse(400, `unsupported export format '${outputFormat}'`);
  }
  const size = isU64(req.size) ? Math.min(req.size, 2048) : 512;
  const yup = typeof req.yup === "boolean" ? req.yup : undefined;
  const centerZ0 = req.center_z0 === true;

  let unit = "m";
  if (typeof req.unit === "string") {
    const parsedUnit = parseUnit(req.unit);
    if (!parsedUnit) return errorResponse(400, `unknown unit '${req.unit}'`);
    unit = parsedUnit;
  }

  const scaleResult = scaleFromRequest(req);
  if (!scaleResult.ok) return errorResponse(400, scaleResult.error);
  const scale = scaleResult.value;

  const decimateValue = typeof req.decimate === "number" && Number.isFinite(req.decimate) ? req.decimate : undefined;
  if (decimateValue !== undefined && !(decimateValue > 0 && decimateValue <= 1)) {
    return errorResponse(
      422,
      `decimate: ratio must be greater than 0 and at most 1 (got ${decimateValue}); use faces= for an absolute triangle target`,
    );
  }
  const targetFaces = isU64(req.target_faces) ? req.target_faces : undefined;

  let tmp: string;
  try {
    tmp = await mkdtemp(join(tmpdir(), "scalpta-server-"));
  } catch {
    return errorResponse(500, "failed to create request workspace");
  }

  try {
    const inputName = `input.${inputFormat}`;
    await writeFile(join(tmp, inputName), raw, { mode: 0o600 });
    const deadline = Date.now() + ctx.config.timeoutMs;
    const common = [
      "eval",
      "--no-strict",
      "--unit",
      unit,
      ...LOAD_LIMIT_ARGS,
      "--fs-root",
      tmp,
    ];
    let scriptPath = join(tmp, `process-${crypto.randomUUID()}.scalpta`);
    let decimateRatio: number | null = decimateValue ?? null;

    if (targetFaces !== undefined) {
      const probePath = join(tmp, `probe-${crypto.randomUUID()}.scalpta`);
      await writeFile(probePath, processLoadLine(inputName, yup) + "\n", { mode: 0o600 });
      const probe = await runCli(
        ctx.config.bin,
        [...common, "--json", probePath],
        tmp,
        deadline - Date.now(),
      );
      if (probe.exitCode !== 0 || probe.timedOut || probe.overflow || probe.spawnError) {
        return cliFailure(probe);
      }
      const probeObs = parseObservation(probe.stdout);
      if (!probeObs) return errorResponse(500, "invalid Scalpta observation output");
      const faces = Number(probeObs.parts?.[0]?.faces ?? 0);
      const goal = Math.max(4, targetFaces);
      if (faces > goal) decimateRatio = goal / faces;
      else decimateRatio = null;
    }

    await writeFile(scriptPath, processScript(inputName, yup, scale, centerZ0, decimateRatio), { mode: 0o600 });
    const outPath = join(tmp, `output-${crypto.randomUUID()}.${outputFormat}`);
    const args = [...common, "--json", "--out", outPath];
    if (outputFormat === "png") args.push("--size", String(size));
    args.push(scriptPath);

    const res = await runCli(ctx.config.bin, args, tmp, deadline - Date.now());
    if (res.exitCode !== 0 || res.timedOut || res.overflow || res.spawnError) {
      return cliFailure(res, true);
    }
    const obs = parseObservation(res.stdout);
    if (!obs) return errorResponse(500, "invalid Scalpta observation output");
    if (obs.boolean_approximate) {
      return jsonResponse(422, {
        ok: false,
        error: "SCULTA_BOOLEAN_APPROXIMATE: request format=json to review the shifted Boolean before exporting",
        warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
      });
    }
    const parts: any[] = Array.isArray(obs.parts) ? obs.parts : [];
    const chosen = parts.find((p) => p.name === "p") ?? parts[parts.length - 1];
    if (!chosen) return errorResponse(422, "processed mesh is empty");
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(outPath));
    } catch {
      return errorResponse(500, "export did not produce output");
    }
    if (bytes.byteLength > MAX_OUTPUT_BYTES) return errorResponse(502, "exported output exceeds limit");
    const ms = performance.now() - started;
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": contentTypes(outputFormat),
        "x-sculta-exec-ms": ms.toFixed(2),
        "x-sculta-watertight": chosen.watertight ? "true" : "false",
        "x-sculta-nonmanifold": String(chosen.non_manifold_edges ?? 0),
        "x-sculta-verts": String(chosen.verts ?? 0),
        "x-sculta-faces": String(chosen.faces ?? 0),
      },
    });
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export function parseBind(raw: string): { hostname: string; port: number } {
  let hostname = "127.0.0.1";
  let portText = "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end < 0 || raw[end + 1] !== ":") throw new Error(`invalid bind address '${raw}'`);
    hostname = raw.slice(1, end);
    portText = raw.slice(end + 2);
  } else {
    const colon = raw.lastIndexOf(":");
    if (colon < 0) throw new Error(`invalid bind address '${raw}' (expected host:port)`);
    const host = raw.slice(0, colon);
    hostname = host || "127.0.0.1";
    portText = raw.slice(colon + 1);
  }
  if (!/^\d+$/.test(portText)) throw new Error(`invalid port in bind address '${raw}'`);
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid port in bind address '${raw}'`);
  return { hostname, port };
}

export function parseConfig(argv: string[], env: Record<string, string | undefined> = process.env): ServerConfig | null {
  const defaultWorkers = Math.min(8, Math.max(1, navigator.hardwareConcurrency || 4));
  let bind = env.SCULTA_BIND ?? env.SCALPTA_BIND ?? "127.0.0.1:8080";
  let workersRaw = env.SCULTA_WORKERS ?? env.SCALPTA_WORKERS;
  let binRaw = env.SCALPTA_BIN ?? resolve(import.meta.dir, "../scalpta");
  let timeoutRaw = env.SCULTA_TIMEOUT_MS ?? env.SCALPTA_TIMEOUT_MS;

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--bind" || arg === "-b") {
      if (i + 1 >= argv.length) throw new Error("missing value for --bind");
      bind = argv[++i];
    } else if (arg === "--workers" || arg === "-w") {
      if (i + 1 >= argv.length) throw new Error("missing value for --workers");
      workersRaw = argv[++i];
    } else if (arg === "--bin") {
      if (i + 1 >= argv.length) throw new Error("missing value for --bin");
      binRaw = argv[++i];
    } else if (arg === "--timeout-ms") {
      if (i + 1 >= argv.length) throw new Error("missing value for --timeout-ms");
      timeoutRaw = argv[++i];
    } else if (arg === "-h" || arg === "--help") {
      return null;
    } else {
      throw new Error(`unknown flag '${arg}'`);
    }
    i++;
  }

  const { hostname, port } = parseBind(bind);
  const parsedWorkers = workersRaw !== undefined && /^\d+$/.test(workersRaw.trim()) ? Number(workersRaw) : NaN;
  const workers = Number.isFinite(parsedWorkers) ? Math.min(64, Math.max(1, parsedWorkers)) : defaultWorkers;
  const parsedTimeout = timeoutRaw !== undefined && /^\d+$/.test(timeoutRaw.trim()) ? Number(timeoutRaw) : NaN;
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS;
  const bin = resolve(binRaw);
  return { hostname, port, workers, bin, timeoutMs };
}

export function startServer(config: ServerConfig) {
  const { fetch } = createHandler(config);
  return Bun.serve({
    hostname: config.hostname,
    port: config.port,
    // Keep Bun's parser limit above our handler limit so oversized requests get our JSON 413.
    maxRequestBodySize: MAX_BODY_BYTES * 2,
    idleTimeout: 60,
    fetch,
    error(err) {
      console.error("ERR: server error:", err);
      return errorResponse(500, "internal server error");
    },
  });
}

function printHelp(): void {
  console.log(`scalpta-server ${VERSION} — zero-dependency Bun HTTP wrapper for the Scalpta CLI

USAGE: bun server/main.ts [Options]
       scalpta-server [Options] (if installed as executable)

OPTIONS:
  --bind, -b <HOST:PORT>   Bind address (default: 127.0.0.1:8080; env SCULTA_BIND / SCALPTA_BIND)
  --workers, -w <N>        Concurrent CLI job slots, clamped 1..64 (default: min(8, CPUs); env SCULTA_WORKERS)
  --bin <PATH>             Scalpta CLI executable (default: ../scalpta; env SCALPTA_BIN)
  --timeout-ms <MS>        Per-request execution timeout (default: 15000; env SCULTA_TIMEOUT_MS)
  -h, --help               Show this help

ENDPOINTS:
  GET  /health
  GET  /spec[?dialect=compact|gbnf=1|topic=NAME]
  POST /v1/eval
  POST /v1/process`);
}

async function main(): Promise<void> {
  let config: ServerConfig | null;
  try {
    config = parseConfig(process.argv.slice(2));
  } catch (err) {
    console.error(`ERR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  if (!config) {
    printHelp();
    return;
  }
  if (!existsSync(config.bin)) {
    console.error(`ERR: Scalpta CLI binary not found at '${config.bin}'`);
    process.exit(1);
  }
  const server = startServer(config);
  const host = config.hostname.includes(":") ? `[${config.hostname}]` : config.hostname;
  console.error(`scalpta-server ${VERSION} listening on http://${host}:${server.port} (workers=${config.workers})`);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("ERR:", err);
    process.exit(1);
  });
}
