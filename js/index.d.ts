import type {
  EngineSpecOptions,
  EvalOptions,
  ExportOptions,
  IndexedTriangles,
  LoadScalptaOptions,
  ScultaFeaturesResult,
  ScultaInvariants,
  ScultaLintReport,
  ScultaObservation,
  ScultaSyncStatus,
  SessionEvalOptions,
  SessionExportOptions,
  SessionLintOptions,
  SessionViewPngOptions,
  SpecOptions,
  TopicOptions,
} from "./types.js";

export type {
  ScultaDialect,
  ScultaUnit,
  ScultaExportFormat,
  ScultaView,
  ScultaRenderView,
  ScultaLintProfile,
  ScultaSyncStatus,
  ScultaLintFinding,
  ScultaPartContact,
  ScultaLintReport,
  ScultaInvariants,
  ScultaPlanarRegion,
  ScultaCylindricalFeature,
  ScultaWallThickness,
  ScultaMeshFeatures,
  ScultaFeaturesResult,
  ScultaObservation,
  SessionEvalOptions,
  EngineSpecOptions,
  SessionLintOptions,
  SessionExportOptions,
  SessionViewPngOptions,
  IndexedTriangles,
  LoadScalptaOptions,
  EvalOptions,
  ExportOptions,
  SpecOptions,
  TopicOptions,
  HttpConfig,
  HttpEvalOptions,
  HttpExportOptions,
  HttpSpecOptions,
  HttpTopicOptions,
} from "./types.js";

/** Stateful transactional modeling session backed by the native CLI replay. */
export class ScalptaSession {
  /** Set the session model unit (m, cm, mm, um, in, ft). */
  setUnit(unit: string): string;
  /** Attach an in-memory binary asset (.glb, .obj, .stl) for load("name") calls. */
  insertAsset(name: string, bytes: Uint8Array | ArrayBuffer | ArrayBufferView): string;
  /** Evaluate a modeling script transactionally and return invariants + diff. */
  eval(code: string, opts?: SessionEvalOptions): ScultaObservation;
  /** Inspect current scene state without mutating it. */
  inspect(): ScultaObservation;
  /** Inspect a single named part's invariants, tags, and sync status. */
  inspectPart(part: string): string;
  /** Return revision and render/export staleness status. */
  syncStatus(): ScultaSyncStatus;
  /** Run deterministic Layer A geometric lint and assembly contact graph. */
  lint(opts?: SessionLintOptions): ScultaLintReport;
  /** Snapshot control: checkpoint, rollback, undo, or reset. */
  tx(action: "checkpoint" | "rollback" | "undo" | "reset", tag?: string): string;
  /** Export a part to .glb, .step, .3mf, .stl, .obj, .svg, or .png bytes. */
  exportBytes(format: string, opts?: SessionExportOptions): Uint8Array;
  /** Export all named scene parts as bytes (multi-node .glb by default). */
  exportSceneBytes(format?: string): Uint8Array;
  /** Render a studio PNG preview of all named scene parts combined. */
  exportScenePngBytes(size?: number, view?: string): Uint8Array;
  /** Render a named view PNG for a part or the full scene. */
  exportViewPngBytes(opts?: SessionViewPngOptions): Uint8Array;
  /** Whether deferred render-freshness tracking is supported. */
  canMarkRendered(): boolean;
  /** Record that the current scene revision has been visually rendered. */
  markRendered(): void;
  /** Render a 1200x900 dimensioned SVG blueprint of all named scene parts combined. */
  exportSceneSvg(): string;
  /** Compute topological and spatial invariants for the current or named part. */
  invariants(part?: string): ScultaInvariants;
  /** Compile geometric features for the current or named part. */
  features(part?: string): ScultaFeaturesResult;
  /** Export compact indexed triangles for direct WebGL/WebGPU upload. */
  exportIndexedTriangles(opts?: { part?: string; normalize?: boolean }): IndexedTriangles;
  /** Release session state and temporary staged assets. */
  free(): void;
}

/** Loaded Scalpta engine backed by the local native CLI. */
export class ScalptaEngine {
  constructor(options?: string | LoadScalptaOptions);
  /** Return the compact language reference or formal GBNF grammar. */
  spec(opts?: EngineSpecOptions): string;
  /** Return an on-demand domain spec. */
  specTopic(topic: string): string;
  /** Create a new stateful modeling session. */
  createSession(): ScalptaSession;
}

/** Load and instantiate the Scalpta engine (cached by config by default). */
export function loadScalpta(source?: string | LoadScalptaOptions, opts?: LoadScalptaOptions): Promise<ScalptaEngine>;
/** One-shot helper: evaluate a script and return the parsed Observation. */
export function evalPipe(code: string, opts?: EvalOptions): Promise<ScultaObservation>;
/** Export bytes only if no known Boolean shift occurred. */
export function exportMesh(code: string, format?: string, opts?: ExportOptions): Promise<Uint8Array>;
/** One-shot helper: evaluate a script and render a PNG preview. */
export function renderPng(code: string, size?: number, opts?: ExportOptions): Promise<Uint8Array>;
/** One-shot helper: evaluate a script and render a 1200x900 SVG blueprint string. */
export function drawSvg(code: string, opts?: ExportOptions): Promise<string>;
/** Return the compact language reference or formal GBNF grammar. */
export function getSpec(opts?: SpecOptions): Promise<string>;
/** Return an on-demand domain spec. */
export function getSpecTopic(topic: string, opts?: TopicOptions): Promise<string>;

// Sculta-compatible aliases.
export { ScalptaEngine as ScultaEngine, ScalptaSession as ScultaSession, loadScalpta as loadSculta };
