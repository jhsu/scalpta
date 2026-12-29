/**
 * scalpta-3d — Node.js API for Scalpta (native CLI local backend).
 *
 * Ports the Sculta JavaScript API surface (engine/session/one-shot helpers and
 * TypeScript types) onto the local native `scalpta` CLI. No WASM binary and
 * no third-party dependencies are bundled.
 */

import { join } from "node:path";
import {
  cleanupDir,
  lintCli,
  makeContext,
  runEval,
  runEvalWithOutput,
  specCli,
  tempDir,
  withAssetDir,
  withTempDir,
  writeAssetFiles,
} from "./cli.mjs";
import {
  EXPORT_TARGET_CONFLICT,
  SessionState,
  canonicalUnit,
  indexedTrianglesFromGlb,
  isolateCode,
  mapLintReport,
  markGlbBooleanApproximate,
  normalizeFormat,
  normalizeInvariant,
  observationFromCli,
  parseDialect,
  previewSize,
  selectPart,
  summaryLine,
  syntheticFeatures,
  toUint8Array,
} from "./shared.mjs";

const decoder = new TextDecoder("utf-8");
const engineCache = new Map();

function engineConfig(opts = {}) {
  const config = {};
  for (const key of ["bin", "cwd", "env", "fsRoot", "allowFs"]) {
    if (opts[key] !== undefined) config[key] = opts[key];
  }
  return config;
}

function engineKey(config) {
  return JSON.stringify({
    bin: config.bin ?? null,
    cwd: config.cwd ?? null,
    fsRoot: config.fsRoot ?? null,
    allowFs: config.allowFs === true,
    env: config.env ?? null,
  });
}

function normalizeLintProfile(profile) {
  const norm = String(profile ?? "general").trim().toLowerCase();
  if (norm === "general" || norm === "default") return "general";
  if (norm === "mechanical" || norm === "mech") return "mechanical";
  if (norm === "print" || norm === "dfm") return "print";
  if (norm === "visual" || norm === "prop" || norm === "asset") return "visual";
  throw new Error(`unknown lint profile '${profile}' (expected general, mechanical, print, or visual)`);
}

export class ScalptaEngine {
  constructor(options = {}) {
    if (typeof options === "string") options = { bin: options };
    this.options = { ...options };
    this._baseCtx = makeContext(this.options);
    this.bin = this._baseCtx.bin;
    this._trapped = false;
  }

  /** Return the compact language reference or formal GBNF grammar. */
  spec(opts = {}) {
    return specCli(this._baseCtx, opts);
  }

  /** Return an on-demand domain spec (`patterns|deform|curves|uv|remesh|scene|stdlib`). */
  specTopic(topic) {
    return specCli(this._baseCtx, { topic });
  }

  /** Create a stateful transactional modeling session. */
  createSession() {
    return new ScalptaSession(this);
  }
}

export class ScalptaSession {
  constructor(engine) {
    this._engine = engine;
    this._state = new SessionState();
    this._assets = new Set();
    this._assetDir = null;
    this._freed = false;
  }

  _checkOpen() {
    if (this._freed) throw new Error("ScalptaSession has been freed");
  }

  _clearAssets() {
    this._assets.clear();
    if (this._assetDir) {
      cleanupDir(this._assetDir);
      this._assetDir = null;
    }
  }

  _ctx() {
    if (this._assets.size > 0) {
      if (this._engine.options.fsRoot) {
        throw new Error("insertAsset cannot be combined with fsRoot in the native CLI backend");
      }
      if (!this._assetDir) this._assetDir = tempDir("scalpta-assets-");
      return withAssetDir(this._engine._baseCtx, this._assetDir);
    }
    return this._engine._baseCtx;
  }

  _observeCurrent(diff = "") {
    const dialect = this._state.currentDialect();
    const script = this._state.replayWith(this._state.ops, dialect);
    const { raw, elapsedMs } = runEval(this._ctx(), script, { strict: false, dialect });
    return observationFromCli(raw, { elapsedMs, diff });
  }

  /** Set the session model unit (`m`, `cm`, `mm`, `um`, `in`, `ft`). */
  setUnit(unit) {
    this._checkOpen();
    return this._state.setUnit(unit);
  }

  /** Attach an in-memory binary asset (`.glb`, `.obj`, `.stl`) for `load("name")` calls. */
  insertAsset(name, bytes) {
    this._checkOpen();
    if (this._engine.options.fsRoot) {
      throw new Error("insertAsset cannot be combined with fsRoot in the native CLI backend");
    }
    const key = String(name);
    if (!key || key.includes("\0") || key.startsWith("/") || key.startsWith("\\")
      || key.split(/[\\/]/).some((seg) => seg === ".." || seg === "")) {
      throw new Error(`invalid asset name '${key}'`);
    }
    if (!this._assetDir) this._assetDir = tempDir("scalpta-assets-");
    writeAssetFiles(this._assetDir, [[key, toUint8Array(bytes)]]);
    this._assets.add(key);
    return "OK";
  }

  /** Evaluate a modeling script transactionally and return invariants + diff. */
  eval(code, opts = {}) {
    this._checkOpen();
    const dialect = parseDialect(opts.dialect ?? this._state.currentDialect());
    if (this._state.dialect && this._state.dialect !== dialect) {
      throw new Error("cannot mix dialects within one session (native CLI backend); start a new session");
    }
    const strict = opts.strict !== false;
    const unit = opts.unit != null ? canonicalUnit(opts.unit) : null;
    const op = { type: "eval", code: String(code ?? ""), dialect, unit };
    const script = this._state.replayWith([...this._state.ops, op], dialect);
    const { raw, elapsedMs } = runEval(this._ctx(), script, { strict, dialect });
    const built = observationFromCli(raw, {
      elapsedMs,
      previousParts: this._state.parts,
      previousOrder: this._state.order,
    });
    this._state.commitEval(op, raw, built);
    return built.observation;
  }

  /** Inspect current scene state without mutating it. */
  inspect() {
    this._checkOpen();
    const built = this._observeCurrent("");
    const obs = built.observation;
    const syncText = this._state.syncStatus().text;
    if (!obs.text.includes("sync: rev=")) {
      obs.text = `${obs.text.replace(/\n$/, "")}\n${syncText}\n`;
    }
    return obs;
  }

  /** Inspect a single named part's invariants, tags, and sync status. */
  inspectPart(part) {
    this._checkOpen();
    const name = String(part ?? "");
    if (!name) throw new Error("part name required");
    const built = this._observeCurrent("");
    const inv = built.observation.parts[name];
    if (!inv) throw new Error(`unknown part '${name}'`);
    const lines = [summaryLine(name, inv, "- ")];
    if (built.unit && built.unit !== "m") lines.push(`unit=${built.unit}`);
    lines.push(this._state.syncStatus().text);
    return lines.join("\n");
  }

  /** Return `{ rev, stale_render, stale_export, text }` sync freshness status. */
  syncStatus() {
    this._checkOpen();
    return this._state.syncStatus();
  }

  /** Run deterministic Layer A craftsmanship lint & pairwise assembly contact graph. */
  lint(opts = {}) {
    this._checkOpen();
    const profile = normalizeLintProfile(opts.profile);
    const raw = lintCli(this._ctx(), this._state.replayWith(), {
      dialect: this._state.currentDialect(),
      profile,
      rawBox: Boolean(opts.includeRawBox),
      reportDisjoint: Boolean(opts.reportDisjoint),
    });
    return mapLintReport(raw);
  }

  /** Copy-on-write state control: checkpoint | rollback | undo | reset. */
  tx(action, tag = "") {
    this._checkOpen();
    const act = String(action ?? "").toLowerCase();
    if (act === "checkpoint") return this._state.checkpoint(tag).message;
    if (act === "rollback") {
      const res = this._state.rollback(tag);
      const built = this._observeCurrent("");
      return `${res.message}\n${built.observation.text}`;
    }
    if (act === "undo") {
      const msg = this._state.undo();
      const built = this._observeCurrent("");
      return `${msg}\n${built.observation.text}`;
    }
    if (act === "reset") {
      this._state.reset();
      this._clearAssets();
      return "OK scene reset";
    }
    throw new Error(`unknown tx action '${action}' (valid: checkpoint, rollback, undo, reset)`);
  }

  _export(format, { part = "", scene = false, size = 512, view = "quad", mode = "shaded" } = {}) {
    const fmt = normalizeFormat(format);
    const p = String(part || "");
    if (scene && p) throw new Error(EXPORT_TARGET_CONFLICT);
    if (fmt === "png") previewSize(size);
    if (p && !this._state.parts[p]) throw new Error(`unknown part '${p}'`);
    let code = this._state.replayWith();
    if (p) code = isolateCode(code, this._state.order, p);
    const outDir = tempDir("scalpta-out-");
    try {
      const outPath = join(outDir, `out.${fmt === "png" ? "png" : fmt}`);
      const res = runEvalWithOutput(this._ctx(), code, {
        format: fmt,
        outPath,
        scene: scene && !p,
        size,
        view,
        mode,
        strict: false,
        dialect: this._state.currentDialect(),
      });
      let bytes = res.bytes;
      if (fmt === "glb" && this._state.booleanApproximate) bytes = markGlbBooleanApproximate(bytes);
      return bytes;
    } finally {
      cleanupDir(outDir);
    }
  }

  _checkPngOptions(opts = {}) {
    if (opts.transparent) {
      throw new Error("PNG transparent background is not supported by the native CLI backend");
    }
    if (opts.labels === false) {
      throw new Error("PNG labels=false is not supported by the native CLI backend");
    }
  }

  /** Export bytes for .glb, .step, .3mf, .stl, .obj, .svg, or .png. */
  exportBytes(format, opts = {}) {
    this._checkOpen();
    const fmt = normalizeFormat(format);
    const part = String(opts.part ?? "");
    const scene = Boolean(opts.scene);
    if (part && scene) throw new Error(EXPORT_TARGET_CONFLICT);
    if (fmt === "png") {
      return this.exportViewPngBytes({
        part,
        scene,
        size: opts.size ?? 512,
        view: opts.view ?? "quad",
        mode: opts.mode ?? "shaded",
        transparent: Boolean(opts.transparent),
        labels: opts.labels !== false,
        markRendered: opts.markRendered !== false,
      });
    }
    const bytes = this._export(fmt, {
      part,
      scene,
      size: opts.size ?? 512,
      view: opts.view ?? "quad",
      mode: opts.mode ?? "shaded",
    });
    this._state.markExported();
    return bytes;
  }

  /** Export all named scene parts as bytes (multi-node .glb by default). */
  exportSceneBytes(format = "glb") {
    this._checkOpen();
    const fmt = normalizeFormat(format ?? "glb");
    if (fmt === "png") return this.exportScenePngBytes();
    const bytes = this._export(fmt, { scene: true });
    this._state.markExported();
    return bytes;
  }

  /** Render a studio PNG preview of all named scene parts combined. */
  exportScenePngBytes(size = 512, view = "quad") {
    this._checkOpen();
    previewSize(size);
    return this.exportViewPngBytes({ scene: true, size, view, markRendered: true });
  }

  /** Render a named view PNG for a part or the full scene. */
  exportViewPngBytes(opts = {}) {
    this._checkOpen();
    const part = String(opts.part ?? "");
    const scene = Boolean(opts.scene);
    if (scene && part) throw new Error(EXPORT_TARGET_CONFLICT);
    const size = previewSize(opts.size ?? 512);
    this._checkPngOptions(opts);
    const view = String(opts.view ?? "quad").trim() || "quad";
    const mode = String(opts.mode ?? "shaded").trim() || "shaded";
    const bytes = this._export("png", { part, scene, size, view, mode });
    if (opts.markRendered !== false) this._state.markRendered();
    return bytes;
  }

  /** Whether the loaded engine supports deferred render-freshness tracking. */
  canMarkRendered() {
    return true;
  }

  /** Record that the current scene revision has been visually rendered. */
  markRendered() {
    this._checkOpen();
    this._state.markRendered();
  }

  /** Render a 1200x900 dimensioned SVG blueprint of all named scene parts combined. */
  exportSceneSvg() {
    this._checkOpen();
    const bytes = this._export("svg", { scene: true });
    this._state.markExported();
    return decoder.decode(bytes);
  }

  /** Compute MeshInvariants for the current or named part. */
  invariants(part = "") {
    this._checkOpen();
    const name = selectPart(this._state.parts, this._state.order, part ? String(part) : "");
    return normalizeInvariant(this._state.parts[name]);
  }

  /** Compile geometric facts (planes, bores/bosses, symmetry, wall thickness) for a part. */
  features(part = "") {
    this._checkOpen();
    const name = selectPart(this._state.parts, this._state.order, part ? String(part) : "");
    return syntheticFeatures(name, normalizeInvariant(this._state.parts[name]), this._state.unit);
  }

  /** Export compact indexed triangles for WebGL/WebGPU upload. */
  exportIndexedTriangles({ part = "", normalize = false } = {}) {
    this._checkOpen();
    const bytes = this.exportBytes("glb", { part: part ? String(part) : "" });
    return indexedTrianglesFromGlb(bytes, Boolean(normalize));
  }

  /** Release session state and any temporary staged assets. */
  free() {
    if (!this._freed) {
      this._freed = true;
      this._clearAssets();
    }
  }
}

/**
 * Load a Scalpta engine backed by the local native CLI.
 * Accepts an optional binary path or `{ bin, cwd, env, fsRoot, allowFs }` options.
 */
export async function loadScalpta(source, opts = {}) {
  let config;
  if (typeof source === "string") config = { ...opts, bin: source };
  else if (source && typeof source === "object") config = { ...source, ...opts };
  else config = { ...(opts ?? {}) };
  const fresh = Boolean(config.fresh);
  const options = engineConfig(config);
  const key = engineKey(options);
  if (!fresh && engineCache.has(key)) return engineCache.get(key);
  const engine = new ScalptaEngine(options);
  if (!fresh) engineCache.set(key, engine);
  return engine;
}

async function engineFor(opts = {}) {
  return loadScalpta(engineConfig(opts));
}

/** One-shot helper: evaluate a script and return Observation. */
export async function evalPipe(code, opts = {}) {
  const engine = await engineFor(opts);
  const { raw, elapsedMs } = runEval(engine._baseCtx, code, {
    strict: opts.strict !== false,
    dialect: opts.dialect ?? "pipe",
    unit: opts.unit ?? null,
  });
  return observationFromCli(raw, { elapsedMs }).observation;
}

/** One-shot helper: evaluate script and export bytes (.glb/.step/.3mf/.stl/.obj/.svg/.png). */
export async function exportMesh(code, format = "glb", opts = {}) {
  if (opts.part && opts.scene) throw new Error(EXPORT_TARGET_CONFLICT);
  const fmt = normalizeFormat(format ?? "glb");
  const engine = await engineFor(opts);
  const ctx = engine._baseCtx;
  const strict = opts.strict !== false;
  const dialect = opts.dialect ?? "pipe";
  const unit = opts.unit ?? null;
  if (fmt === "png") {
    previewSize(opts.size ?? 512);
    if (opts.transparent) throw new Error("PNG transparent background is not supported by the native CLI backend");
    if (opts.labels === false) throw new Error("PNG labels=false is not supported by the native CLI backend");
  }
  const evalRes = runEval(ctx, code, { strict, dialect, unit });
  const built = observationFromCli(evalRes.raw, { elapsedMs: evalRes.elapsedMs });
  const obs = built.observation;
  if (obs.boolean_approximate !== false) {
    throw new Error("SCULTA_BOOLEAN_APPROXIMATE: use a session to review the shifted Boolean before exporting bytes");
  }
  const part = opts.part ? String(opts.part) : "";
  const scene = Boolean(opts.scene);
  if (part && !obs.parts[part]) throw new Error(`unknown part '${part}'`);
  let exportCode = String(code ?? "");
  if (part) exportCode = isolateCode(exportCode, built.order, part);
  if (!part && !scene && built.order.length > 1) {
    const names = built.order;
    const last = names[names.length - 1];
    const omitted = names.slice(0, -1);
    const msg = `Scalpta exportMesh exported only the last part '${last}' and omitted ${omitted.join(", ")}. Pass { scene: true } to export all objects or { part: "${last}" } to silence this warning.`;
    if (opts.completeScene) throw new Error(msg);
    if (typeof console !== "undefined" && typeof console.warn === "function") console.warn(`NOTE: ${msg}`);
  }
  return withTempDir((dir) => {
    const outPath = join(dir, `out.${fmt === "png" ? "png" : fmt}`);
    const res = runEvalWithOutput(ctx, exportCode, {
      format: fmt,
      outPath,
      scene: scene && !part,
      size: opts.size ?? 512,
      view: opts.view ?? "quad",
      mode: opts.mode ?? "shaded",
      strict,
      dialect,
      unit,
    });
    return res.bytes;
  });
}

/** One-shot helper: evaluate script and render a PNG. */
export async function renderPng(code, size = 512, opts = {}) {
  previewSize(size);
  return exportMesh(code, "png", { ...opts, size });
}

/** One-shot helper: evaluate script and render a 1200x900 SVG blueprint string. */
export async function drawSvg(code, opts = {}) {
  const bytes = await exportMesh(code, "svg", opts);
  return decoder.decode(bytes);
}

/** Return the compact language reference or formal GBNF grammar. */
export async function getSpec(opts = {}) {
  const engine = await engineFor(opts);
  return engine.spec({ dialect: opts.dialect, gbnf: opts.gbnf });
}

/** Return an on-demand domain spec. */
export async function getSpecTopic(topic, opts = {}) {
  const engine = await engineFor(opts);
  return engine.specTopic(topic);
}

// Sculta-compatible aliases for callers porting from the original package.
export {
  ScalptaEngine as ScultaEngine,
  ScalptaSession as ScultaSession,
  loadScalpta as loadSculta,
};
