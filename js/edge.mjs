/**
 * scalpta-3d/edge — Zero-dependency browser/edge HTTP client for Scalpta.
 *
 * Uses only Web-standard fetch/URL/TextEncoder primitives (zero Node built-in imports).
 * Mirrors the Node API; network-backed methods return Promises.
 */

import {
  EXPORT_TARGET_CONFLICT,
  SessionState,
  bytesToBase64,
  canonicalUnit,
  indexedTrianglesFromGlb,
  mapLintReport,
  markGlbBooleanApproximate,
  normalizeFormat,
  normalizeInvariant,
  observationFromHttp,
  parseDialect,
  previewSize,
  selectPart,
  summaryLine,
  syntheticFeatures,
  toUint8Array,
} from "./shared.mjs";

const decoder = new TextDecoder("utf-8");
const defaults = { endpoint: undefined, headers: {}, fetchImpl: undefined };
const engineCache = new Map();
const fetchIds = new WeakMap();
let nextFetchId = 1;

function fetchKey(fn) {
  if (!fn) return "";
  let id = fetchIds.get(fn);
  if (!id) {
    id = nextFetchId++;
    fetchIds.set(fn, id);
  }
  return id;
}

/** Configure defaults for top-level edge helpers. */
export function configure(opts = {}) {
  if (opts.endpoint !== undefined || opts.baseUrl !== undefined || opts.url !== undefined) {
    defaults.endpoint = opts.endpoint ?? opts.baseUrl ?? opts.url;
  }
  if (opts.headers !== undefined) defaults.headers = { ...opts.headers };
  if (opts.fetch !== undefined) defaults.fetchImpl = opts.fetch;
  return { ...defaults };
}

function normalizeConfig(source, opts = {}) {
  let cfg = {};
  if (typeof source === "string") cfg = { endpoint: source };
  else if (source && typeof source === "object") cfg = { ...source };
  cfg = { ...cfg, ...(opts || {}) };
  const endpointRaw = cfg.endpoint ?? cfg.baseUrl ?? cfg.url ?? defaults.endpoint;
  if (endpointRaw === undefined || endpointRaw === null) {
    throw new Error("Scalpta HTTP endpoint not configured; pass { endpoint } or call configure({ endpoint })");
  }
  const fetchImpl = cfg.fetch ?? cfg.fetchImpl ?? defaults.fetchImpl
    ?? (typeof globalThis.fetch === "function" ? globalThis.fetch : null);
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is not available in this runtime; pass { fetch }");
  }
  return {
    endpoint: String(endpointRaw).replace(/\/+$/, ""),
    headers: { ...defaults.headers, ...(cfg.headers || {}) },
    fetchImpl,
    fresh: Boolean(cfg.fresh),
  };
}

function normalizeLintProfile(profile) {
  const norm = String(profile ?? "general").trim().toLowerCase();
  if (norm === "general" || norm === "default") return "general";
  if (norm === "mechanical" || norm === "mech") return "mechanical";
  if (norm === "print" || norm === "dfm") return "print";
  if (norm === "visual" || norm === "prop" || norm === "asset") return "visual";
  throw new Error(`unknown lint profile '${profile}' (expected general, mechanical, print, or visual)`);
}

function checkPngOptions(opts = {}) {
  if (opts.transparent) throw new Error("PNG transparent background is not supported by the native CLI backend");
  if (opts.labels === false) throw new Error("PNG labels=false is not supported by the native CLI backend");
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export class ScalptaEngine {
  constructor(options = {}) {
    const cfg = normalizeConfig(options);
    this.endpoint = cfg.endpoint;
    this.headers = cfg.headers;
    this._fetch = cfg.fetchImpl;
  }

  async _request(path, { method = "GET", body, parse = "json", headers: extraHeaders } = {}) {
    const headers = { ...this.headers, ...(extraHeaders || {}) };
    let payload;
    if (body !== undefined) {
      if (typeof body === "string" || body instanceof Uint8Array) {
        payload = body;
      } else {
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
          headers["content-type"] = "application/json";
        }
        payload = JSON.stringify(body);
      }
    }
    let res;
    try {
      res = await this._fetch(`${this.endpoint}${path}`, { method, headers, body: payload });
    } catch (err) {
      throw new Error(`Scalpta HTTP request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      let text = "";
      try {
        text = await res.text();
      } catch {
        text = "";
      }
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      let message = data && typeof data === "object"
        ? (data.error || data.message)
        : null;
      if (!message) message = text.trim() || `HTTP ${res.status} ${res.statusText || ""}`.trim();
      const err = new Error(String(message).replace(/^ERR:\s*/, ""));
      err.status = res.status;
      err.body = data ?? text;
      throw err;
    }
    if (parse === "text") return { text: await res.text(), headers: res.headers, status: res.status };
    if (parse === "bytes") return { bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers, status: res.status };
    return { data: await res.json(), headers: res.headers, status: res.status };
  }

  /** Return the compact language reference or formal GBNF grammar. */
  async spec({ dialect = "pipe", gbnf = false } = {}) {
    const params = new URLSearchParams();
    if (gbnf) params.set("gbnf", "1");
    else params.set("dialect", parseDialect(dialect) === "compact" ? "compact" : "pipe");
    const qs = params.toString();
    const { text } = await this._request(`/spec${qs ? `?${qs}` : ""}`, { parse: "text" });
    return text.replace(/\n$/, "");
  }

  /** Return an on-demand domain spec. */
  async specTopic(topic) {
    const { text } = await this._request(`/spec?topic=${encodeURIComponent(String(topic))}`, { parse: "text" });
    return text.replace(/\n$/, "");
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
    this._assets = new Map();
    this._freed = false;
  }

  _checkOpen() {
    if (this._freed) throw new Error("ScalptaSession has been freed");
  }

  _assetsPayload() {
    if (this._assets.size === 0) return undefined;
    return Object.fromEntries(this._assets);
  }

  _evalBody(code, { strict = false, dialect = null } = {}) {
    const body = {
      code,
      strict,
      dialect: dialect ?? this._state.currentDialect(),
      format: "json",
    };
    const assets = this._assetsPayload();
    if (assets) body.assets = assets;
    return body;
  }

  _buildObservation(body, elapsedMs, { previousParts = null, previousOrder = null, computeDiff = false, diff = null } = {}) {
    const built = observationFromHttp(body, {
      elapsedMs,
      previousParts,
      previousOrder,
      computeDiff,
      unitHint: null,
    });
    if (diff != null) {
      built.observation.diff = String(diff);
    }
    return built;
  }

  async _observeCurrent(diff = "") {
    const dialect = this._state.currentDialect();
    const script = this._state.replayWith(this._state.ops, dialect);
    const t0 = nowMs();
    const { data } = await this._engine._request("/v1/eval", {
      method: "POST",
      body: this._evalBody(script, { strict: false, dialect }),
    });
    const built = this._buildObservation(data, nowMs() - t0, { diff });
    return built;
  }

  /** Set the session model unit (`m`, `cm`, `mm`, `um`, `in`, `ft`). */
  setUnit(unit) {
    this._checkOpen();
    return this._state.setUnit(unit);
  }

  /** Attach an in-memory binary asset (`.glb`, `.obj`, `.stl`) for `load("name")` calls. */
  insertAsset(name, bytes) {
    this._checkOpen();
    const key = String(name);
    if (!key || key.includes("\0") || key.startsWith("/") || key.startsWith("\\")
      || key.split(/[\\/]/).some((seg) => seg === ".." || seg === "")) {
      throw new Error(`invalid asset name '${key}'`);
    }
    this._assets.set(key, bytesToBase64(toUint8Array(bytes)));
    return "OK";
  }

  /** Evaluate a modeling script transactionally and return invariants + diff. */
  async eval(code, opts = {}) {
    this._checkOpen();
    const dialect = parseDialect(opts.dialect ?? this._state.currentDialect());
    if (this._state.dialect && this._state.dialect !== dialect) {
      throw new Error("cannot mix dialects within one session (native CLI backend); start a new session");
    }
    const strict = opts.strict !== false;
    const unit = opts.unit != null ? canonicalUnit(opts.unit) : null;
    const op = { type: "eval", code: String(code ?? ""), dialect, unit };
    const script = this._state.replayWith([...this._state.ops, op], dialect);
    const t0 = nowMs();
    const { data } = await this._engine._request("/v1/eval", {
      method: "POST",
      body: this._evalBody(script, { strict, dialect }),
    });
    const built = this._buildObservation(data, nowMs() - t0, {
      previousParts: this._state.parts,
      previousOrder: this._state.order,
      computeDiff: true,
    });
    this._state.commitEval(op, data, built);
    return built.observation;
  }

  /** Inspect current scene state without mutating it. */
  async inspect() {
    this._checkOpen();
    const built = await this._observeCurrent("");
    const obs = built.observation;
    const syncText = this._state.syncStatus().text;
    if (!obs.text.includes("sync: rev=")) {
      obs.text = `${obs.text.replace(/\n$/, "")}\n${syncText}\n`;
    }
    return obs;
  }

  /** Inspect a single named part's invariants, tags, and sync status. */
  async inspectPart(part) {
    this._checkOpen();
    const name = String(part ?? "");
    if (!name) throw new Error("part name required");
    const built = await this._observeCurrent("");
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
  async lint(opts = {}) {
    this._checkOpen();
    const profile = normalizeLintProfile(opts.profile);
    const body = {
      action: "lint",
      code: this._state.replayWith(),
      dialect: this._state.currentDialect(),
      profile,
      raw_box: Boolean(opts.includeRawBox),
      report_disjoint: Boolean(opts.reportDisjoint),
    };
    const assets = this._assetsPayload();
    if (assets) body.assets = assets;
    const { data } = await this._engine._request("/v1/session", { method: "POST", body });
    return mapLintReport(data);
  }

  /** Copy-on-write state control: checkpoint | rollback | undo | reset. */
  tx(action, tag = "") {
    this._checkOpen();
    const act = String(action ?? "").toLowerCase();
    if (act === "checkpoint") return this._state.checkpoint(tag).message;
    if (act === "rollback") {
      const res = this._state.rollback(tag);
      return `${res.message}\n${this._state.observeText()}`;
    }
    if (act === "undo") {
      const msg = this._state.undo();
      return `${msg}\n${this._state.observeText()}`;
    }
    if (act === "reset") {
      this._state.reset();
      this._assets.clear();
      return "OK scene reset";
    }
    throw new Error(`unknown tx action '${action}' (valid: checkpoint, rollback, undo, reset)`);
  }

  async _exportRequest(format, opts = {}) {
    const fmt = normalizeFormat(format);
    const part = String(opts.part ?? "");
    const scene = Boolean(opts.scene);
    if (scene && part) throw new Error(EXPORT_TARGET_CONFLICT);
    if (fmt === "png") previewSize(opts.size ?? 512);
    if (part && !this._state.parts[part]) throw new Error(`unknown part '${part}'`);
    const body = {
      code: this._state.replayWith(),
      strict: false,
      dialect: this._state.currentDialect(),
      format: fmt,
      allow_approximate: true,
      scene,
    };
    if (part) body.part = part;
    if (fmt === "png") {
      body.size = opts.size ?? 512;
      body.view = String(opts.view ?? "quad").trim() || "quad";
      body.mode = String(opts.mode ?? "shaded").trim() || "shaded";
    }
    const assets = this._assetsPayload();
    if (assets) body.assets = assets;
    const t0 = nowMs();
    const { bytes } = await this._engine._request("/v1/eval", {
      method: "POST",
      body,
      parse: "bytes",
    });
    void t0;
    if (fmt === "glb" && this._state.booleanApproximate) {
      return markGlbBooleanApproximate(bytes);
    }
    return bytes;
  }

  /** Export bytes for .glb, .step, .3mf, .stl, .obj, .svg, or .png. */
  async exportBytes(format, opts = {}) {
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
    const bytes = await this._exportRequest(fmt, { part, scene });
    this._state.markExported();
    return bytes;
  }

  /** Export all named scene parts as bytes (multi-node .glb by default). */
  async exportSceneBytes(format = "glb") {
    this._checkOpen();
    const fmt = normalizeFormat(format ?? "glb");
    if (fmt === "png") return this.exportScenePngBytes();
    const bytes = await this._exportRequest(fmt, { scene: true });
    this._state.markExported();
    return bytes;
  }

  /** Render a studio PNG preview of all named scene parts combined. */
  async exportScenePngBytes(size = 512, view = "quad") {
    this._checkOpen();
    previewSize(size);
    return this.exportViewPngBytes({ scene: true, size, view, markRendered: true });
  }

  /** Render a named view PNG for a part or the full scene. */
  async exportViewPngBytes(opts = {}) {
    this._checkOpen();
    const part = String(opts.part ?? "");
    const scene = Boolean(opts.scene);
    if (scene && part) throw new Error(EXPORT_TARGET_CONFLICT);
    const size = previewSize(opts.size ?? 512);
    checkPngOptions(opts);
    const bytes = await this._exportRequest("png", {
      part,
      scene,
      size,
      view: opts.view ?? "quad",
      mode: opts.mode ?? "shaded",
    });
    if (opts.markRendered !== false) this._state.markRendered();
    return bytes;
  }

  /** Whether the engine supports deferred render-freshness tracking. */
  canMarkRendered() {
    return true;
  }

  /** Record that the current scene revision has been visually rendered. */
  markRendered() {
    this._checkOpen();
    this._state.markRendered();
  }

  /** Render a 1200x900 dimensioned SVG blueprint of all named scene parts combined. */
  async exportSceneSvg() {
    this._checkOpen();
    const bytes = await this._exportRequest("svg", { scene: true });
    this._state.markExported();
    return decoder.decode(bytes);
  }

  /** Compute MeshInvariants for the current or named part. */
  async invariants(part = "") {
    this._checkOpen();
    const name = selectPart(this._state.parts, this._state.order, part ? String(part) : "");
    return normalizeInvariant(this._state.parts[name]);
  }

  /** Compile geometric facts for a part. */
  async features(part = "") {
    this._checkOpen();
    const name = selectPart(this._state.parts, this._state.order, part ? String(part) : "");
    return syntheticFeatures(name, normalizeInvariant(this._state.parts[name]), this._state.unit);
  }

  /** Export compact indexed triangles for WebGL/WebGPU upload. */
  async exportIndexedTriangles({ part = "", normalize = false } = {}) {
    this._checkOpen();
    const bytes = await this.exportBytes("glb", { part: part ? String(part) : "" });
    return indexedTrianglesFromGlb(bytes, Boolean(normalize));
  }

  /** Release session state and staged assets. */
  free() {
    if (!this._freed) {
      this._freed = true;
      this._assets.clear();
    }
  }
}

/** Load a Scalpta HTTP engine (cached by endpoint unless `fresh: true`). */
export async function loadScalpta(source, opts = {}) {
  const cfg = normalizeConfig(source, opts);
  const key = `${cfg.endpoint}|${JSON.stringify(cfg.headers)}|${fetchKey(cfg.fetchImpl)}`;
  if (!cfg.fresh && engineCache.has(key)) return engineCache.get(key);
  const engine = new ScalptaEngine({
    endpoint: cfg.endpoint,
    headers: cfg.headers,
    fetch: cfg.fetchImpl,
  });
  if (!cfg.fresh) engineCache.set(key, engine);
  return engine;
}

function configFromOpts(opts = {}) {
  const cfg = {};
  for (const key of ["endpoint", "baseUrl", "url", "headers", "fetch", "fetchImpl", "fresh"]) {
    if (opts[key] !== undefined) cfg[key] = opts[key];
  }
  return cfg;
}

/** One-shot helper: evaluate a script and return Observation. */
export async function evalPipe(code, opts = {}) {
  const engine = await loadScalpta(configFromOpts(opts));
  const body = {
    code,
    strict: opts.strict !== false,
    dialect: parseDialect(opts.dialect ?? "pipe"),
    format: "json",
  };
  if (opts.unit != null) body.unit = canonicalUnit(opts.unit);
  if (opts.assets) body.assets = opts.assets;
  const t0 = nowMs();
  const { data } = await engine._request("/v1/eval", { method: "POST", body });
  const elapsed = nowMs() - t0;
  return observationFromHttp(data, { elapsedMs: elapsed }).observation;
}

/** One-shot helper: evaluate script and export bytes (.glb/.step/.3mf/.stl/.obj/.svg/.png). */
export async function exportMesh(code, format = "glb", opts = {}) {
  if (opts.part && opts.scene) throw new Error(EXPORT_TARGET_CONFLICT);
  const fmt = normalizeFormat(format ?? "glb");
  if (fmt === "png") {
    previewSize(opts.size ?? 512);
    checkPngOptions(opts);
  }
  const engine = await loadScalpta(configFromOpts(opts));
  const body = {
    code,
    strict: opts.strict !== false,
    dialect: parseDialect(opts.dialect ?? "pipe"),
    format: fmt,
  };
  if (opts.unit != null) body.unit = canonicalUnit(opts.unit);
  if (opts.part) body.part = String(opts.part);
  if (opts.scene) body.scene = true;
  if (opts.size != null) body.size = opts.size;
  if (opts.view != null) body.view = opts.view;
  if (opts.mode != null) body.mode = opts.mode;
  if (opts.transparent != null) body.transparent = Boolean(opts.transparent);
  if (opts.labels != null) body.labels = opts.labels !== false;
  if (opts.assets) body.assets = opts.assets;
  const { bytes, headers } = await engine._request("/v1/eval", { method: "POST", body, parse: "bytes" });
  const warn = headers && typeof headers.get === "function" ? headers.get("x-scalpta-warning") : null;
  if (warn) {
    const msg = decodeURIComponent(warn);
    if (opts.completeScene) throw new Error(msg);
    if (typeof console !== "undefined" && typeof console.warn === "function") console.warn(`NOTE: ${msg}`);
  }
  return bytes;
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
  const engine = await loadScalpta(configFromOpts(opts));
  return engine.spec({ dialect: opts.dialect, gbnf: opts.gbnf });
}

/** Return an on-demand domain spec. */
export async function getSpecTopic(topic, opts = {}) {
  const engine = await loadScalpta(configFromOpts(opts));
  return engine.specTopic(topic);
}

// Sculta-compatible aliases for callers porting from the original package.
export {
  ScalptaEngine as ScultaEngine,
  ScalptaSession as ScultaSession,
  loadScalpta as loadSculta,
};
