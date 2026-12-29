/**
 * scalpta-3d/server — Zero-dependency Node HTTP bridge over the native CLI.
 *
 * Implements Sculta-server-compatible GET /health, GET /spec, POST /v1/eval
 * (with Scalpta extensions for scene/view/mode/allow_approximate) plus
 * POST /v1/process and a small POST /v1/session lint endpoint used by the
 * browser/edge client. Run directly with:
 *   node js/server.mjs [--bind 127.0.0.1] [--port 8080] [--bin PATH]
 */

import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CliError,
  cleanupDir,
  lintCli,
  makeContext,
  runEval,
  runEvalWithOutput,
  specCli,
  tempDir,
  withAssetDir,
  writeAssetFiles,
} from "./cli.mjs";
import {
  EXPORT_TARGET_CONFLICT,
  VERSION,
  canonicalUnit,
  isolateCode,
  mapLintReport,
  markGlbBooleanApproximate,
  normalizeFormat,
  observationFromCli,
  parseDialect,
  previewSize,
} from "./shared.mjs";

class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "*",
};

const CONTENT_TYPES = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  obj: "text/plain; charset=utf-8",
  stl: "model/stl",
  "3mf": "model/3mf",
  step: "application/step",
  stp: "application/step",
  png: "image/png",
  svg: "image/svg+xml",
  ply: "application/octet-stream",
  off: "application/octet-stream",
  usda: "text/plain; charset=utf-8",
  dxf: "application/dxf",
};

function sendHeaders(res, status, headers = {}) {
  res.writeHead(status, { ...CORS, ...headers });
}

function sendJson(res, status, value, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  sendHeaders(res, status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = Buffer.from(String(text), "utf8");
  sendHeaders(res, status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function sendBytes(res, status, bytes, contentType, extraHeaders = {}) {
  const body = Buffer.from(bytes);
  sendHeaders(res, status, {
    "content-type": contentType,
    "content-length": String(body.length),
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) rejectBody(new HttpError(413, `payload exceeds ${limit} bytes`));
      else resolveBody(Buffer.concat(chunks));
    });
    req.on("error", rejectBody);
  });
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  if (raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected JSON object");
    }
    return parsed;
  } catch (err) {
    throw new HttpError(400, `invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function decodeBase64Asset(name, value) {
  if (typeof value !== "string") {
    throw new HttpError(400, `asset '${name}' base64 decode: expected base64 string`);
  }
  const clean = value.replace(/\s+/g, "");
  if (clean.length === 0) return Buffer.alloc(0);
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new HttpError(400, `asset '${name}' base64 decode: invalid base64`);
  }
  return Buffer.from(clean.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function prepareRequestContext(serverCtx, assets, temps) {
  if (assets == null) return serverCtx;
  if (typeof assets !== "object" || Array.isArray(assets)) {
    throw new HttpError(400, "'assets' must be an object mapping names to base64 strings");
  }
  const entries = [];
  for (const [name, value] of Object.entries(assets)) {
    entries.push([name, decodeBase64Asset(name, value)]);
  }
  if (entries.length === 0) return serverCtx;
  const dir = tempDir("scalpta-http-assets-");
  temps.push(dir);
  try {
    writeAssetFiles(dir, entries);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  return withAssetDir(serverCtx, dir);
}

function targetInvariant(obs, order, partName, scene) {
  if (partName) return obs.parts[partName];
  if (scene) {
    const agg = { watertight: true, non_manifold_edges: 0, verts: 0, faces: 0 };
    for (const name of order) {
      const inv = obs.parts[name];
      if (!inv) continue;
      agg.watertight = agg.watertight && inv.watertight;
      agg.non_manifold_edges += inv.non_manifold_edges;
      agg.verts += inv.verts;
      agg.faces += inv.faces;
    }
    return agg;
  }
  const name = order[order.length - 1];
  return name ? obs.parts[name] : { watertight: false, non_manifold_edges: 0, verts: 0, faces: 0 };
}

function omittedWarning(order) {
  if (order.length <= 1) return null;
  const last = order[order.length - 1];
  const omitted = order.slice(0, -1);
  return `Scalpta exportMesh exported only the last part '${last}' and omitted ${omitted.join(", ")}. Pass { scene: true } to export all objects or { part: "${last}" } to silence this warning.`;
}

async function handleSpec(req, res, url, serverCtx) {
  const topic = url.searchParams.get("topic");
  try {
    if (topic && topic.length > 0) {
      return sendText(res, 200, specCli(serverCtx, { topic }));
    }
    const gbnf = url.searchParams.get("gbnf") === "1" || url.searchParams.get("gbnf") === "true";
    const dialect = url.searchParams.get("dialect") ?? "pipe";
    return sendText(res, 200, specCli(serverCtx, { dialect, gbnf }));
  } catch (err) {
    if (err instanceof CliError) throw new HttpError(400, err.message);
    throw err;
  }
}

async function handleEval(req, res, serverCtx, maxBodyBytes) {
  const body = await readJson(req, maxBodyBytes);
  if (typeof body.code !== "string") throw new HttpError(400, "missing 'code' string");
  let dialect;
  try {
    dialect = parseDialect(body.dialect ?? "pipe");
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const strict = body.strict === undefined ? true : body.strict;
  if (typeof strict !== "boolean") throw new HttpError(400, "'strict' must be a boolean");
  const format = String(body.format ?? "json").trim().replace(/^\./, "").toLowerCase() || "json";
  let unit = null;
  if (body.unit != null) {
    try {
      unit = canonicalUnit(body.unit);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }
  const part = body.part == null ? null : String(body.part);
  const scene = body.scene === undefined ? false : body.scene;
  if (typeof scene !== "boolean") throw new HttpError(400, "'scene' must be a boolean");
  if (part && scene) throw new HttpError(400, EXPORT_TARGET_CONFLICT);
  let size = 512;
  if (body.size != null) {
    try {
      size = previewSize(body.size);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }
  const view = body.view == null ? "quad" : String(body.view);
  const mode = body.mode == null ? "shaded" : String(body.mode);
  const allowApproximate = body.allow_approximate === true;
  const transparent = body.transparent === true;
  const labels = body.labels !== false;
  if (format === "png" && (transparent || !labels)) {
    throw new HttpError(422, "PNG transparent/labels options are not supported by the native CLI backend");
  }

  const temps = [];
  try {
    const ctx = prepareRequestContext(serverCtx, body.assets, temps);
    if (format === "json" || format === "text") {
      const { raw, elapsedMs } = runEval(ctx, body.code, { strict, dialect, unit });
      const obs = observationFromCli(raw, { elapsedMs }).observation;
      const ms = elapsedMs.toFixed(2);
      if (format === "text") return sendText(res, 200, obs.text, { "X-Sculta-Exec-Ms": ms });
      return sendJson(res, 200, obs, { "X-Sculta-Exec-Ms": ms });
    }

    const evalRes = runEval(ctx, body.code, { strict, dialect, unit });
    const built = observationFromCli(evalRes.raw, { elapsedMs: evalRes.elapsedMs });
    const obs = built.observation;
    if (obs.boolean_approximate && !allowApproximate) {
      throw new HttpError(422, "SCULTA_BOOLEAN_APPROXIMATE: request format=json to review the shifted Boolean before exporting", { warnings: obs.warnings });
    }
    if (part && !obs.parts[part]) throw new HttpError(422, `unknown part '${part}'`);
    let code = body.code;
    if (part) code = isolateCode(code, built.order, part);
    const outDir = tempDir("scalpta-http-out-");
    temps.push(outDir);
    const outPath = `${outDir}/out.${format}`;
    const exp = runEvalWithOutput(ctx, code, {
      format,
      outPath,
      scene: scene && !part,
      size,
      view,
      mode,
      strict,
      dialect,
      unit,
    });
    let bytes = exp.bytes;
    if (format === "glb" && obs.boolean_approximate) bytes = markGlbBooleanApproximate(bytes);
    const inv = targetInvariant(obs, built.order, part, scene);
    const headers = {
      "X-Sculta-Exec-Ms": evalRes.elapsedMs.toFixed(2),
      "X-Sculta-Watertight": String(Boolean(inv.watertight)),
      "X-Sculta-NonManifold": String(inv.non_manifold_edges ?? 0),
      "X-Sculta-Verts": String(inv.verts ?? 0),
      "X-Sculta-Faces": String(inv.faces ?? 0),
    };
    const warning = !part && !scene ? omittedWarning(built.order) : null;
    if (warning) headers["X-Scalpta-Warning"] = encodeURIComponent(warning);
    return sendBytes(res, 200, bytes, CONTENT_TYPES[format] ?? "application/octet-stream", headers);
  } finally {
    for (const dir of temps) cleanupDir(dir);
  }
}

async function handleSession(req, res, serverCtx, maxBodyBytes) {
  const body = await readJson(req, maxBodyBytes);
  const action = String(body.action ?? "");
  if (action !== "lint") {
    throw new HttpError(400, `unknown session action '${action}' (supported: lint)`);
  }
  if (typeof body.code !== "string") throw new HttpError(400, "missing 'code' string");
  let dialect;
  try {
    dialect = parseDialect(body.dialect ?? "pipe");
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const temps = [];
  try {
    const ctx = prepareRequestContext(serverCtx, body.assets, temps);
    const raw = lintCli(ctx, body.code, {
      dialect,
      profile: body.profile ?? "general",
      rawBox: Boolean(body.raw_box ?? body.include_raw_box),
      reportDisjoint: Boolean(body.report_disjoint),
    });
    return sendJson(res, 200, mapLintReport(raw));
  } finally {
    for (const dir of temps) cleanupDir(dir);
  }
}

function parseScale(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) <= 1e-9) throw new HttpError(400, "'scale' values must be finite and non-zero");
    return [value, value, value];
  }
  if (Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number")) {
    if (value.some((v) => !Number.isFinite(v) || Math.abs(v) <= 1e-9)) {
      throw new HttpError(400, "'scale' values must be finite and non-zero");
    }
    return value;
  }
  throw new HttpError(400, "'scale' must be a non-zero number or 3-element array [sx, sy, sz]");
}

async function handleProcess(req, res, serverCtx, maxBodyBytes) {
  const body = await readJson(req, maxBodyBytes);
  if (typeof body.asset_base64 !== "string") throw new HttpError(400, "missing 'asset_base64'");
  const inFmt = normalizeFormat(body.input_format ?? "glb", "glb");
  const outFmt = normalizeFormat(body.output_format ?? "glb", "glb");
  let size = 512;
  if (body.size != null) {
    try {
      size = previewSize(body.size);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }
  let unit = null;
  if (body.unit != null) {
    try {
      unit = canonicalUnit(body.unit);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  }
  const scale = body.scale != null ? parseScale(body.scale) : null;
  const centerZ0 = body.center_z0 === true;
  const yup = typeof body.yup === "boolean" ? body.yup : null;
  let ratio = null;
  if (body.decimate != null) {
    ratio = Number(body.decimate);
    if (!Number.isFinite(ratio) || ratio <= 0) throw new HttpError(400, "'decimate' must be a positive number");
  }
  let targetFaces = null;
  if (body.target_faces != null) {
    targetFaces = Number(body.target_faces);
    if (!Number.isInteger(targetFaces) || targetFaces <= 0) {
      throw new HttpError(400, "'target_faces' must be a positive integer");
    }
  }
  const raw = decodeBase64Asset("asset_base64", body.asset_base64);
  const dir = tempDir("scalpta-http-process-");
  try {
    const inputName = `input.${inFmt}`;
    writeAssetFiles(dir, [[inputName, raw]]);
    const ctx = withAssetDir(serverCtx, dir);
    let code = `p = load(${JSON.stringify(inputName)}${yup == null ? "" : `, yup=${yup}`})`;
    if (scale) code += ` | scale(${scale.join(", ")})`;
    if (centerZ0) code += ' | align("x", "center", 0) | align("y", "center", 0) | align("z", "min", 0)';
    if (targetFaces != null) {
      const base = runEval(ctx, code, { strict: false, dialect: "pipe", unit });
      const faces = base.raw?.parts?.[0]?.faces ?? 0;
      if (!faces) throw new HttpError(422, "cannot determine face count for target_faces");
      const targetRatio = Math.min(1, targetFaces / faces);
      ratio = ratio == null ? targetRatio : Math.min(ratio, targetRatio);
    }
    if (ratio != null) code += ` | decimate(ratio=${ratio})`;
    const outPath = `${dir}/out.${outFmt}`;
    const exp = runEvalWithOutput(ctx, code, {
      format: outFmt,
      outPath,
      size,
      view: "quad",
      mode: "shaded",
      strict: false,
      dialect: "pipe",
      unit,
    });
    const rawObs = exp.raw ?? runEval(ctx, code, { strict: false, dialect: "pipe", unit }).raw;
    const built = observationFromCli(rawObs, { elapsedMs: exp.elapsedMs });
    const inv = built.observation.parts.p ?? Object.values(built.observation.parts)[0] ?? {
      watertight: false, non_manifold_edges: 0, verts: 0, faces: 0,
    };
    return sendBytes(res, 200, exp.bytes, CONTENT_TYPES[outFmt] ?? "application/octet-stream", {
      "X-Sculta-Exec-Ms": exp.elapsedMs.toFixed(2),
      "X-Sculta-Watertight": String(Boolean(inv.watertight)),
      "X-Sculta-NonManifold": String(inv.non_manifold_edges ?? 0),
      "X-Sculta-Verts": String(inv.verts ?? 0),
      "X-Sculta-Faces": String(inv.faces ?? 0),
    });
  } finally {
    cleanupDir(dir);
  }
}

export function createScalptaServer(options = {}) {
  const maxBodyBytes = Number.isInteger(options.maxBodyBytes) ? options.maxBodyBytes : 16 * 1024 * 1024;
  const workers = Number.isInteger(options.workers) ? options.workers : 1;
  const serverCtx = makeContext({
    bin: options.bin,
    cwd: options.cwd,
    env: options.env,
    fsRoot: options.fsRoot,
    allowFs: options.allowFs === true,
  });

  const server = createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        sendHeaders(res, 204);
        return res.end();
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { status: "ok", version: VERSION, workers });
      }
      if (req.method === "GET" && url.pathname === "/spec") {
        return await handleSpec(req, res, url, serverCtx);
      }
      if (req.method === "POST" && url.pathname === "/v1/eval") {
        return await handleEval(req, res, serverCtx, maxBodyBytes);
      }
      if (req.method === "POST" && url.pathname === "/v1/session") {
        return await handleSession(req, res, serverCtx, maxBodyBytes);
      }
      if (req.method === "POST" && url.pathname === "/v1/process") {
        return await handleProcess(req, res, serverCtx, maxBodyBytes);
      }
      throw new HttpError(404, "not found");
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      let status = 500;
      let extra = null;
      if (err instanceof HttpError) {
        status = err.status;
        extra = err.extra;
      } else if (err instanceof CliError) {
        status = err.exitCode === 2 ? 400 : 422;
      }
      const payload = { ok: false, error: err instanceof Error ? err.message : String(err) };
      if (extra && typeof extra === "object") Object.assign(payload, extra);
      sendJson(res, status, payload);
    }
  });
  return server;
}

export async function startScalptaServer(options = {}) {
  let host = "127.0.0.1";
  let port = options.port ?? 8080;
  if (options.bind) {
    const raw = String(options.bind);
    if (raw.startsWith("[") && raw.includes("]")) {
      const end = raw.indexOf("]");
      host = raw.slice(1, end);
      if (raw[end + 1] === ":" && options.port === undefined) port = Number(raw.slice(end + 2));
    } else if (raw.includes(":") && options.port === undefined) {
      const idx = raw.lastIndexOf(":");
      host = raw.slice(0, idx);
      port = Number(raw.slice(idx + 1));
    } else if (!raw.includes(":")) {
      host = raw;
    }
  }
  if (options.host !== undefined) host = options.host;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("invalid bind port");
  const server = createScalptaServer(options);
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const endpoint = `http://${host}:${actualPort}`;
  return {
    server,
    endpoint,
    host,
    port: actualPort,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--bind" || a === "-b" || a === "--host") {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      if (a === "--host") opts.host = v;
      else opts.bind = v;
    } else if (a === "--port" || a === "-p") {
      const v = argv[++i];
      if (v === undefined) throw new Error("missing value for --port");
      opts.port = Number(v);
      if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error("invalid --port");
    } else if (a === "--workers" || a === "-w") {
      const v = argv[++i];
      if (v === undefined) throw new Error("missing value for --workers");
      opts.workers = Number(v);
    } else if (a === "--bin") {
      const v = argv[++i];
      if (v === undefined) throw new Error("missing value for --bin");
      opts.bin = v;
    } else if (a === "--fs-root") {
      const v = argv[++i];
      if (v === undefined) throw new Error("missing value for --fs-root");
      opts.fsRoot = v;
    } else if (a === "-h" || a === "--help") {
      console.log("scalpta-server (js bridge) [--bind 127.0.0.1] [--port 8080] [--bin PATH] [--fs-root DIR]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument '${a}'`);
    }
  }
  return opts;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`scalpta-server: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  startScalptaServer(options)
    .then(({ endpoint }) => {
      console.log(`scalpta-server listening on ${endpoint}`);
    })
    .catch((err) => {
      console.error(`scalpta-server: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
