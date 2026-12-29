/**
 * scalpta-js shared pure helpers (no Node.js imports).
 *
 * Used by both the native-CLI Node API and the browser/edge HTTP client so
 * observation shapes, session bookkeeping, lint mapping, GLB helpers, and
 * base64/asset encoding stay identical across runtimes.
 */

export const VERSION = "0.2.0";
export const EXPORT_TARGET_CONFLICT = "Choose 'part' or 'scene=true' for export, not both";
export const LIMITS_TOPIC = `TOPIC: limits & safety
  - Model units: um | mm | cm | m (default) | in | ft
  - Host filesystem imports are disabled by default (--no-fs); fsRoot restricts imports (--fs-root)
  - Import limits: 200000 faces / 33554432 bytes per file by default
  - Render size: native CLI clamps PNG previews to 64..2048 px
  - Node/edge sessions replay their accumulated script transactionally; failures do not mutate state
  - PNG transparent/labels=false options are not exposed by the native CLI
`;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

const UNIT_ALIASES = new Map([
  ["m", "m"], ["meter", "m"], ["meters", "m"], ["metre", "m"], ["metres", "m"],
  ["mm", "mm"], ["millimeter", "mm"], ["millimeters", "mm"], ["millimetre", "mm"], ["millimetres", "mm"],
  ["cm", "cm"], ["centimeter", "cm"], ["centimeters", "cm"], ["centimetre", "cm"], ["centimetres", "cm"],
  ["um", "um"], ["micron", "um"], ["microns", "um"], ["micrometer", "um"], ["micrometers", "um"], ["micrometre", "um"], ["micrometres", "um"],
  ["in", "in"], ["inch", "in"], ["inches", "in"],
  ["ft", "ft"], ["foot", "ft"], ["feet", "ft"],
]);

export function canonicalUnit(raw) {
  const norm = String(raw ?? "").trim().toLowerCase();
  const unit = UNIT_ALIASES.get(norm);
  if (!unit) throw new Error(`unknown unit '${String(raw)}'`);
  return unit;
}

export function parseDialect(raw) {
  const norm = String(raw ?? "pipe").trim().toLowerCase();
  if (norm === "pipe" || norm === "sculta-pipe" || norm === "scalpta-pipe" || norm === "a" || norm === "default") return "pipe";
  if (norm === "compact" || norm === "dsl" || norm === "sculta-dsl" || norm === "scalpta-dsl" || norm === "b") return "compact";
  throw new Error(`unknown dialect '${String(raw)}' (use 'pipe' or 'compact')`);
}

export function previewSize(size) {
  if (Number.isInteger(size) && size >= 0 && size <= 0xffffffff) return size;
  throw new RangeError(`'size' must be a non-negative 32-bit integer, got ${size}`);
}

export function normalizeFormat(format, fallback = "glb") {
  const raw = format == null || format === "" ? fallback : format;
  return String(raw).replace(/^\./, "").trim().toLowerCase();
}

export function parseUnitFromText(text) {
  const m = /\bunit=([A-Za-zµ]+)\b/.exec(String(text ?? ""));
  if (!m) return null;
  const u = m[1].toLowerCase();
  return UNIT_ALIASES.get(u) ?? null;
}

export function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === "string") return encoder.encode(value);
  throw new TypeError("expected a Uint8Array, ArrayBuffer, or ArrayBufferView");
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function vec3(v) {
  return Array.isArray(v) && v.length >= 3
    ? [num(v[0]), num(v[1]), num(v[2])]
    : [0, 0, 0];
}

export function normalizeInvariant(inv = {}) {
  const verts = num(inv.verts);
  const edges = num(inv.edges);
  const faces = num(inv.faces);
  const volume = num(inv.volume, num(inv.signed_volume));
  const boundary = num(inv.boundary_edges);
  const nonManifold = num(inv.non_manifold_edges);
  const watertight = Boolean(inv.watertight);
  const consistent = inv.consistent_winding == null
    ? boundary === 0 && nonManifold === 0
    : Boolean(inv.consistent_winding);
  const tags = {};
  if (inv.tags && typeof inv.tags === "object") {
    for (const [k, v] of Object.entries(inv.tags)) tags[k] = num(v);
  }
  return {
    verts,
    edges,
    faces,
    tris: num(inv.tris, faces * 2),
    watertight,
    non_manifold_edges: nonManifold,
    non_manifold_verts: num(inv.non_manifold_verts),
    boundary_edges: boundary,
    euler: inv.euler == null ? verts - edges + faces : num(inv.euler),
    genus: num(inv.genus),
    consistent_winding: consistent,
    degenerate_faces: num(inv.degenerate_faces),
    nan_verts: num(inv.nan_verts),
    components: num(inv.components, 1),
    signed_volume: num(inv.signed_volume, volume),
    volume,
    surface_area: num(inv.surface_area),
    bbox_min: vec3(inv.bbox_min),
    bbox_max: vec3(inv.bbox_max),
    size: vec3(inv.size),
    tags,
  };
}

function cloneInvariant(inv) {
  return {
    ...inv,
    bbox_min: [...inv.bbox_min],
    bbox_max: [...inv.bbox_max],
    size: [...inv.size],
    tags: { ...inv.tags },
  };
}

export function cloneParts(parts) {
  const out = {};
  for (const [k, v] of Object.entries(parts)) out[k] = cloneInvariant(v);
  return out;
}

export function partsToMap(rawParts) {
  const parts = {};
  const order = [];
  if (Array.isArray(rawParts)) {
    for (const p of rawParts) {
      if (!p) continue;
      const name = String(p.name ?? "");
      if (!name) continue;
      order.push(name);
      parts[name] = normalizeInvariant(p);
    }
  } else if (rawParts && typeof rawParts === "object") {
    for (const [name, inv] of Object.entries(rawParts)) {
      order.push(name);
      parts[name] = normalizeInvariant(inv);
    }
  }
  return { parts, order };
}

function fmtTrim(n, digits = 6) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  const fixed = v.toFixed(digits);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") || "0" : fixed;
}

function fmtVol(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0.000";
  return (Math.abs(v) < 5e-10 ? 0 : v).toFixed(3);
}

function fmtVolSigned(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0.000";
  const s = (Math.abs(v) < 5e-10 ? 0 : v).toFixed(3);
  return v > 0 ? `+${s}` : s;
}

function bboxDiffers(a, b, tol = 1e-9) {
  for (let i = 0; i < 3; i++) {
    if (Math.abs(num(a.bbox_min[i]) - num(b.bbox_min[i])) > tol) return true;
    if (Math.abs(num(a.bbox_max[i]) - num(b.bbox_max[i])) > tol) return true;
  }
  return false;
}

export function incrementalDiff(prevParts, prevOrder, nextParts, nextOrder) {
  const prevKeys = Object.keys(prevParts || {});
  const changes = [];
  if (prevKeys.length === 0) {
    if (nextOrder.length > 6) return `+${nextOrder.length} parts`;
    for (const name of nextOrder) changes.push(`+${name} (vol=${fmtVol(nextParts[name].volume)})`);
    return changes.join("; ");
  }
  for (const name of nextOrder) {
    const old = prevParts[name];
    const cur = nextParts[name];
    if (!old) {
      changes.push(`+${name} (vol=${fmtVol(cur.volume)})`);
      continue;
    }
    const dv = cur.volume - old.volume;
    const df = cur.faces - old.faces;
    if (Math.abs(dv) > 1e-12 || df !== 0) {
      const sign = df >= 0 ? "+" : "";
      changes.push(`${name}: vol ${fmtVolSigned(dv)} -> ${fmtVol(cur.volume)} | F ${sign}${df}`);
    } else if (bboxDiffers(old, cur)) {
      const lo = cur.bbox_min.map((v) => fmtTrim(v, 2)).join(",");
      const hi = cur.bbox_max.map((v) => fmtTrim(v, 2)).join(",");
      changes.push(`${name}: bbox=[${lo}]..[${hi}]`);
    }
  }
  for (const name of prevOrder || []) {
    if (!nextParts[name]) changes.push(`-${name}`);
  }
  return changes.join("; ");
}

export function summaryLine(name, inv, prefix = "- ") {
  const ok = inv.watertight && inv.consistent_winding;
  const lo = inv.bbox_min.map((v) => fmtTrim(v, 2)).join(",");
  const hi = inv.bbox_max.map((v) => fmtTrim(v, 2)).join(",");
  const size = inv.size.map((v) => fmtTrim(v, 2)).join(",");
  let s = `${prefix}${name}: V=${inv.verts} F=${inv.faces} T=${inv.tris} WT=${ok ? "ok" : "BAD"} NM=${inv.non_manifold_edges} B=${inv.boundary_edges}`;
  if (!ok) {
    if (inv.non_manifold_verts > 0) s += ` NMV=${inv.non_manifold_verts}`;
    if (!inv.consistent_winding) s += " CW=BAD";
    if (inv.nan_verts > 0) s += ` NaN=${inv.nan_verts}`;
  }
  s += ` g=${inv.genus} vol=${fmtVol(inv.volume)} bbox=[${lo}]..[${hi}] size=[${size}]`;
  const tagKeys = Object.keys(inv.tags || {});
  if (tagKeys.length > 0) {
    s += ` tags=${tagKeys.slice(0, 8).map((k) => `${k}(${inv.tags[k]})`).join(",")}`;
  }
  return s;
}

export function formatObservationText({
  ok, partNames, parts, unit = "m", op = 0, booleanApproximate = false,
  diff = "", sections = [], warnings = [], notes = [],
}) {
  const lines = [`${ok ? "OK" : "WARN"} parts=${partNames.length} unit=${unit} op=${op}${booleanApproximate ? " boolean_approximate=true" : ""}`];
  for (const name of partNames) {
    if (parts[name]) lines.push(summaryLine(name, parts[name], "  "));
  }
  if (diff) lines.push(`diff: ${diff}`);
  for (const s of sections || []) {
    lines.push(`  section(${s.part}, z=${fmtTrim(s.z, 3)}): loops=${s.loops} area=${fmtTrim(s.area, 4)} perim=${fmtTrim(s.perimeter, 4)}`);
  }
  const allWarnings = [...(warnings || [])];
  if (booleanApproximate && !allWarnings.some((w) => String(w).includes("SCULTA_BOOLEAN_APPROXIMATE"))) {
    allWarnings.push("SCULTA_BOOLEAN_APPROXIMATE: boolean shifted tool");
  }
  for (const w of allWarnings) lines.push(`  WARN: ${w}`);
  for (const n of notes || []) lines.push(`  NOTE: ${n}`);
  return lines.join("\n") + "\n";
}

export function round2(ms) {
  return Math.round(Number(ms || 0) * 100) / 100;
}

/** Build a Sculta-shaped Observation from native CLI `eval --json` output. */
export function observationFromCli(raw, { elapsedMs = 0, previousParts = null, previousOrder = null, diff = null } = {}) {
  const { parts, order } = partsToMap(raw?.parts ?? []);
  const booleanApproximate = Boolean(raw?.boolean_approximate);
  const warnings = Array.isArray(raw?.warnings) ? [...raw.warnings] : [];
  if (booleanApproximate && !warnings.some((w) => String(w).includes("SCULTA_BOOLEAN_APPROXIMATE"))) {
    warnings.push("SCULTA_BOOLEAN_APPROXIMATE: boolean shifted tool");
  }
  const unit = raw?.unit != null ? (UNIT_ALIASES.get(String(raw.unit).toLowerCase()) ?? String(raw.unit)) : "m";
  let computedDiff;
  if (diff != null) computedDiff = String(diff);
  else if (previousParts != null) computedDiff = incrementalDiff(previousParts, previousOrder ?? Object.keys(previousParts), parts, order);
  else computedDiff = String(raw?.diff ?? "");
  const ok = Boolean(raw?.ok);
  const text = formatObservationText({
    ok,
    partNames: order,
    parts,
    unit,
    op: raw?.op ?? 0,
    booleanApproximate,
    diff: computedDiff,
    sections: raw?.sections ?? [],
    warnings,
    notes: raw?.notes ?? [],
  });
  return {
    observation: {
      ok,
      boolean_approximate: booleanApproximate,
      elapsed_ms: round2(elapsedMs),
      parts,
      diff: computedDiff,
      warnings,
      text,
    },
    unit,
    order,
    op: num(raw?.op),
    sections: raw?.sections ?? [],
  };
}

/** Normalize a JSON Observation returned by a Sculta-compatible HTTP server. */
export function observationFromHttp(body, {
  elapsedMs = 0, previousParts = null, previousOrder = null, computeDiff = false, unitHint = null,
} = {}) {
  if (!body || typeof body !== "object") throw new Error("invalid observation response");
  const { parts, order } = partsToMap(body.parts ?? {});
  const booleanApproximate = Boolean(body.boolean_approximate);
  const warnings = Array.isArray(body.warnings) ? [...body.warnings] : [];
  if (booleanApproximate && !warnings.some((w) => String(w).includes("SCULTA_BOOLEAN_APPROXIMATE"))) {
    warnings.push("SCULTA_BOOLEAN_APPROXIMATE: boolean shifted tool");
  }
  const unit = unitHint
    ?? (body.unit != null ? (UNIT_ALIASES.get(String(body.unit).toLowerCase()) ?? String(body.unit)) : null)
    ?? parseUnitFromText(body.text)
    ?? "m";
  const ok = Boolean(body.ok);
  let diff = body.diff == null ? "" : String(body.diff);
  if (computeDiff && previousParts != null) {
    diff = incrementalDiff(previousParts, previousOrder ?? Object.keys(previousParts), parts, order);
  }
  let text = typeof body.text === "string" && body.text.length > 0 ? body.text : "";
  if (!text || (computeDiff && previousParts != null)) {
    text = formatObservationText({
      ok, partNames: order, parts, unit, op: body.op ?? 0,
      booleanApproximate, diff, sections: body.sections ?? [], warnings, notes: body.notes ?? [],
    });
  }
  return {
    observation: {
      ok,
      boolean_approximate: booleanApproximate,
      elapsed_ms: round2(Number.isFinite(body.elapsed_ms) ? body.elapsed_ms : elapsedMs),
      parts,
      diff,
      warnings,
      text,
    },
    unit,
    order,
    op: num(body.op),
    sections: body.sections ?? [],
  };
}

const CONTACT_KIND = {
  INTERSECTING: "Intersecting",
  CONTACT: "FlushContact",
  NEAR_GAP: "NearGap",
  DISJOINT: "Disjoint",
  Intersecting: "Intersecting",
  FlushContact: "FlushContact",
  NearGap: "NearGap",
  Disjoint: "Disjoint",
};

export function mapLintReport(raw = {}) {
  const findings = (Array.isArray(raw.findings) ? raw.findings : []).map((f) => ({
    severity: f.severity === "Warn" || f.severity === "warn" ? "warn" : "info",
    code: String(f.code ?? ""),
    part: String(f.part ?? ""),
    message: String(f.message ?? ""),
  }));
  const contacts = (Array.isArray(raw.contacts) ? raw.contacts : []).map((c) => ({
    a: String(c.a ?? c.part_a ?? ""),
    b: String(c.b ?? c.part_b ?? ""),
    kind: CONTACT_KIND[c.kind] ?? String(c.kind ?? ""),
    min_distance: Number(c.min_distance ?? c.distance ?? 0) || 0,
  }));
  const clean = typeof raw.clean === "boolean" ? raw.clean : !findings.some((f) => f.severity === "warn");
  const lines = [];
  if (findings.length === 0) {
    lines.push("OK lint: 0 findings");
  } else {
    lines.push(`LINT: ${findings.length} finding(s)`);
    for (const f of findings) {
      lines.push(`- [${f.severity.toUpperCase()}|${f.code}] ${f.part}: ${f.message}`);
    }
  }
  if (contacts.length > 0) {
    const summary = contacts.map((c) => {
      return c.min_distance > 0
        ? `${c.a}<->${c.b}=${c.kind}(${c.min_distance.toFixed(4)})`
        : `${c.a}<->${c.b}=${c.kind}`;
    });
    lines.push(`contacts: ${summary.join(", ")}`);
  }
  const critiqueLines = findings
    .filter((f) => f.code !== "EMPTY_SCENE")
    .map((f) => `lint[${f.severity.toUpperCase()}|${f.code}]: ${f.part}: ${f.message}`);
  return {
    clean,
    findings,
    contacts,
    text: lines.join("\n"),
    critique: critiqueLines.length > 0 ? critiqueLines.join("\n") : null,
  };
}

export function syntheticFeatures(partName, inv, unit = "m") {
  const center = [0, 1, 2].map((i) => (inv.bbox_min[i] + inv.bbox_max[i]) / 2);
  const est = inv.surface_area > 1e-15 ? (2 * inv.volume) / inv.surface_area : 0;
  const wall = Number.isFinite(est) && est > 0
    ? { min: est, median: est, samples: 1 }
    : null;
  const sym = "none";
  const wallSuffix = wall
    ? ` wall_min=${fmtTrim(wall.min, 3)} wall_p01=${fmtTrim(wall.min, 3)} wall_med=${fmtTrim(wall.median, 3)}`
    : "";
  const unitSuffix = unit && unit !== "m" ? ` unit=${unit}` : "";
  const size = inv.size.map((v) => fmtTrim(v, 3)).join(",");
  const c = center.map((v) => fmtTrim(v, 3)).join(",");
  const text = `features(${partName}): size=[${size}] center=[${c}] sym=${sym}${wallSuffix}${unitSuffix}`;
  return {
    part: partName,
    unit,
    text,
    features: {
      bbox_min: [...inv.bbox_min],
      bbox_max: [...inv.bbox_max],
      size: [...inv.size],
      center,
      surface_area: inv.surface_area,
      symmetry: [false, false, false],
      wall_thickness: wall,
      planes: [],
      cylinders: [],
    },
  };
}

export function isolateCode(code, partNames, part) {
  const others = (partNames || []).filter((n) => n !== part);
  if (others.length === 0) return String(code ?? "");
  let out = String(code ?? "");
  if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  for (const name of others) out += `del(${JSON.stringify(name)})\n`;
  return out;
}

export function selectPart(parts, order, part, fallbackLast = true) {
  if (part) {
    if (!parts[part]) throw new Error(`unknown part '${part}'`);
    return part;
  }
  const names = order ?? Object.keys(parts);
  if (names.length === 0) throw new Error("scene has no parts");
  return fallbackLast ? names[names.length - 1] : names[0];
}

/** Port of the Sculta JS stateful session bookkeeping (script replay snapshots). */
export class SessionState {
  constructor() {
    this.ops = [];
    this.dialect = null;
    this.unit = "m";
    this.parts = {};
    this.order = [];
    this.lastPart = null;
    this.rev = 0;
    this.renderRev = null;
    this.exportRev = null;
    this.booleanApproximate = false;
    this.opCount = 0;
    this.sections = [];
    this.warnings = [];
    this.ok = true;
    this.undoStack = [];
    this.checkpoints = new Map();
  }

  snapshot() {
    return {
      ops: this.ops.map((op) => ({ ...op })),
      dialect: this.dialect,
      unit: this.unit,
      parts: cloneParts(this.parts),
      order: [...this.order],
      lastPart: this.lastPart,
      booleanApproximate: this.booleanApproximate,
      opCount: this.opCount,
      sections: JSON.parse(JSON.stringify(this.sections ?? [])),
      warnings: [...this.warnings],
      ok: this.ok,
    };
  }

  restore(snap) {
    this.ops = snap.ops.map((op) => ({ ...op }));
    this.dialect = snap.dialect;
    this.unit = snap.unit;
    this.parts = cloneParts(snap.parts);
    this.order = [...snap.order];
    this.lastPart = snap.lastPart;
    this.booleanApproximate = snap.booleanApproximate;
    this.opCount = snap.opCount;
    this.sections = JSON.parse(JSON.stringify(snap.sections ?? []));
    this.warnings = [...snap.warnings];
    this.ok = snap.ok;
  }

  reset() {
    this.ops = [];
    this.dialect = null;
    this.unit = "m";
    this.parts = {};
    this.order = [];
    this.lastPart = null;
    this.rev = 0;
    this.renderRev = null;
    this.exportRev = null;
    this.booleanApproximate = false;
    this.opCount = 0;
    this.sections = [];
    this.warnings = [];
    this.ok = true;
    this.undoStack = [];
    this.checkpoints = new Map();
  }

  replayWith(ops = this.ops, dialectOverride = null) {
    const dialect = dialectOverride ?? this.dialect ?? "pipe";
    const lines = [];
    for (const op of ops) {
      if (op.type === "setUnit") {
        lines.push(dialect === "compact" ? `units ${op.unit}` : `units("${op.unit}")`);
        continue;
      }
      if (op.dialect && op.dialect !== dialect) {
        throw new Error("cannot mix dialects within one session (native CLI backend); start a new session");
      }
      if (op.unit) lines.push(dialect === "compact" ? `units ${op.unit}` : `units("${op.unit}")`);
      lines.push(String(op.code ?? ""));
    }
    return lines.join("\n") + (lines.length > 0 ? "\n" : "");
  }

  replay(dialectOverride = null) {
    return this.replayWith(this.ops, dialectOverride);
  }

  currentDialect() {
    return this.dialect ?? "pipe";
  }

  setUnit(unit) {
    const u = canonicalUnit(unit);
    if (this.unit === u) return u;
    this.undoStack.push(this.snapshot());
    this.ops.push({ type: "setUnit", unit: u });
    this.unit = u;
    this.rev += 1;
    return u;
  }

  commitEval(op, raw, built) {
    const snap = this.snapshot();
    this.undoStack.push(snap);
    this.ops.push(op);
    if (!this.dialect && op.dialect) this.dialect = op.dialect;
    if (!op.dialect && !this.dialect) this.dialect = "pipe";
    const obs = built.observation;
    this.parts = cloneParts(obs.parts);
    this.dialect = this.dialect ?? op.dialect ?? "pipe";
    this.order = built.order ? [...built.order] : Object.keys(obs.parts);
    this.lastPart = this.order.length > 0 ? this.order[this.order.length - 1] : null;
    this.booleanApproximate = Boolean(obs.boolean_approximate);
    this.warnings = [...(obs.warnings ?? [])];
    this.ok = Boolean(obs.ok);
    this.sections = Array.isArray(raw?.sections) ? JSON.parse(JSON.stringify(raw.sections)) : [];
    this.opCount = Number.isFinite(built.op) ? built.op : (Number.isFinite(raw?.op) ? raw.op : this.opCount);
    if (built.unit) this.unit = built.unit;
    else if (op.unit) this.unit = op.unit;
    this.rev += 1;
  }

  syncStatus() {
    const staleRender = this.renderRev !== null && this.renderRev < this.rev;
    const staleExport = this.exportRev !== null && this.exportRev < this.rev;
    const slot = (label, rev) => rev === null ? `${label}=none` : rev === this.rev ? `${label}=r${rev}(ok)` : `${label}=r${rev}(stale)`;
    const text = `sync: rev=r${this.rev} ${slot("render", this.renderRev)} ${slot("export", this.exportRev)}`;
    const omitted = this.order.slice(0, -1);
    return {
      rev: this.rev,
      stale_render: staleRender,
      stale_export: staleExport,
      parts: this.order.length,
      instances: 0,
      last_part: this.lastPart,
      omitted_parts: omitted,
      omitted_count: omitted.length,
      text,
      consumed_helpers: [],
    };
  }

  observeText(diff = "") {
    return formatObservationText({
      ok: this.ok,
      partNames: this.order,
      parts: this.parts,
      unit: this.unit,
      op: this.opCount,
      booleanApproximate: this.booleanApproximate,
      diff,
      sections: this.sections,
      warnings: this.warnings,
      notes: [],
    });
  }

  markRendered() { this.renderRev = this.rev; }
  markExported() { this.exportRev = this.rev; }

  checkpoint(tag = "") {
    const t = String(tag || "default");
    this.checkpoints.set(t, this.snapshot());
    return { tag: t, message: `OK checkpoint '${t}' saved (parts=${this.order.length}, rev=r${this.rev})` };
  }

  rollback(tag = "") {
    let t = String(tag || "");
    if (!t) {
      const keys = [...this.checkpoints.keys()];
      if (keys.length === 0) throw new Error("no checkpoint to roll back to");
      t = keys[keys.length - 1];
    }
    const snap = this.checkpoints.get(t);
    if (!snap) throw new Error(`unknown checkpoint '${t}'`);
    this.restore(snap);
    this.rev += 1;
    return { tag: t, message: `OK rolled back to '${t}'` };
  }

  undo() {
    if (this.undoStack.length === 0) throw new Error("nothing to undo");
    const snap = this.undoStack.pop();
    this.restore(snap);
    this.rev += 1;
    return "OK undo";
  }
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(data) {
  const bytes = toUint8Array(data);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (has1 ? B64[(n >> 6) & 63] : "=") + (has2 ? B64[n & 63] : "=");
  }
  return out;
}

function glbChunks(bytes) {
  const src = toUint8Array(bytes);
  if (src.byteLength < 20) throw new Error("invalid GLB: too short");
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("invalid GLB: bad magic");
  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new Error("invalid GLB: missing JSON chunk");
  if (20 + jsonLen > src.byteLength) throw new Error("invalid GLB: truncated JSON chunk");
  const json = JSON.parse(decoder.decode(src.subarray(20, 20 + jsonLen)));
  let bin = new Uint8Array(0);
  let binOffset = 20 + jsonLen;
  if (binOffset + 8 <= src.byteLength) {
    const binLen = view.getUint32(binOffset, true);
    const binType = view.getUint32(binOffset + 4, true);
    if (binType === 0x004e4942) {
      if (binOffset + 8 + binLen > src.byteLength) throw new Error("invalid GLB: truncated BIN chunk");
      bin = src.subarray(binOffset + 8, binOffset + 8 + binLen);
      binOffset += 8 + binLen;
    }
  }
  return { src, json, bin, jsonLen, restOffset: 20 + jsonLen };
}

export function markGlbBooleanApproximate(bytes) {
  try {
    const { src, json, jsonLen, restOffset } = glbChunks(bytes);
    json.asset = json.asset && typeof json.asset === "object" ? json.asset : {};
    json.asset.extras = json.asset.extras && typeof json.asset.extras === "object" ? json.asset.extras : {};
    json.asset.extras.boolean_approximate = true;
    const jsonBytes = encoder.encode(JSON.stringify(json));
    const pad = (4 - (jsonBytes.length % 4)) % 4;
    const newJsonLen = jsonBytes.length + pad;
    const rest = src.subarray(restOffset);
    const out = new Uint8Array(12 + 8 + newJsonLen + rest.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, out.byteLength, true);
    dv.setUint32(12, newJsonLen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    out.fill(0x20, 20 + jsonBytes.length, 20 + newJsonLen);
    out.set(rest, 20 + newJsonLen);
    // Keep the original rest offset alignment: if JSON length changed, BIN shifts, already copied.
    void jsonLen;
    return out;
  } catch {
    return toUint8Array(bytes);
  }
}

function accessorValues(json, bin, index) {
  const acc = json.accessors?.[index];
  if (!acc) throw new Error(`invalid GLB: missing accessor ${index}`);
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`invalid GLB: missing bufferView for accessor ${index}`);
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }[acc.type] ?? 1;
  const compSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[acc.componentType];
  if (!compSize) throw new Error(`invalid GLB: unsupported componentType ${acc.componentType}`);
  const stride = bv.byteStride ?? comps * compSize;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const values = new Float64Array((acc.count ?? 0) * comps);
  for (let i = 0; i < (acc.count ?? 0); i++) {
    const off = base + i * stride;
    for (let c = 0; c < comps; c++) {
      const p = off + c * compSize;
      let v;
      switch (acc.componentType) {
        case 5120: v = dv.getInt8(p); break;
        case 5121: v = dv.getUint8(p); break;
        case 5122: v = dv.getInt16(p, true); break;
        case 5123: v = dv.getUint16(p, true); break;
        case 5125: v = dv.getUint32(p, true); break;
        case 5126: v = dv.getFloat32(p, true); break;
        default: v = 0;
      }
      values[i * comps + c] = v;
    }
  }
  return { values, comps, count: acc.count ?? 0 };
}

export function indexedTrianglesFromGlb(bytes, normalize = false) {
  const { json, bin } = glbChunks(bytes);
  const prim = json.meshes?.[0]?.primitives?.[0];
  if (!prim) throw new Error("GLB contains no mesh primitive");
  const posIndex = prim.attributes?.POSITION;
  if (posIndex == null) throw new Error("GLB primitive is missing POSITION");
  const pos = accessorValues(json, bin, posIndex);
  const positions = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    positions[i * 3] = pos.values[i * 3] ?? 0;
    positions[i * 3 + 1] = pos.values[i * 3 + 1] ?? 0;
    positions[i * 3 + 2] = pos.values[i * 3 + 2] ?? 0;
  }
  let indices;
  if (prim.indices != null) {
    const idx = accessorValues(json, bin, prim.indices);
    indices = new Uint32Array(idx.count);
    for (let i = 0; i < idx.count; i++) indices[i] = idx.values[i] >>> 0;
  } else {
    indices = new Uint32Array(pos.count);
    for (let i = 0; i < pos.count; i++) indices[i] = i;
  }
  if (normalize) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        const v = positions[i + c];
        if (v < min[c]) min[c] = v;
        if (v > max[c]) max[c] = v;
      }
    }
    const ext = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const center = [0, 1, 2].map((c) => (min[c] + max[c]) / 2);
    const scale = Number.isFinite(ext) && ext > 0 ? 1 / ext : 1;
    for (let i = 0; i < positions.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        positions[i + c] = (positions[i + c] - center[c]) * scale;
      }
    }
  }
  return { vertexCount: positions.length / 3, indexCount: indices.length, positions, indices };
}
