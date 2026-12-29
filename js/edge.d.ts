import type {
  EngineSpecOptions,
  HttpConfig,
  HttpEvalOptions,
  HttpExportOptions,
  HttpSpecOptions,
  HttpTopicOptions,
  IndexedTriangles,
  ScultaFeaturesResult,
  ScultaInvariants,
  ScultaLintReport,
  ScultaObservation,
  ScultaSyncStatus,
  SessionEvalOptions,
  SessionExportOptions,
  SessionLintOptions,
  SessionViewPngOptions,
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

export interface ScalptaHttpConfig extends HttpConfig {
  endpoint?: string;
}

/** Configure defaults for edge top-level helpers. */
export function configure(opts?: ScalptaHttpConfig): {
  endpoint?: string;
  headers: Record<string, string>;
  fetchImpl?: typeof globalThis.fetch;
};

/** Stateful transactional session over a Scalpta HTTP bridge. */
export class ScalptaSession {
  setUnit(unit: string): string;
  insertAsset(name: string, bytes: Uint8Array | ArrayBuffer | ArrayBufferView): string;
  eval(code: string, opts?: SessionEvalOptions): Promise<ScultaObservation>;
  inspect(): Promise<ScultaObservation>;
  inspectPart(part: string): Promise<string>;
  syncStatus(): ScultaSyncStatus;
  lint(opts?: SessionLintOptions): Promise<ScultaLintReport>;
  tx(action: "checkpoint" | "rollback" | "undo" | "reset", tag?: string): string;
  exportBytes(format: string, opts?: SessionExportOptions): Promise<Uint8Array>;
  exportSceneBytes(format?: string): Promise<Uint8Array>;
  exportScenePngBytes(size?: number, view?: string): Promise<Uint8Array>;
  exportViewPngBytes(opts?: SessionViewPngOptions): Promise<Uint8Array>;
  canMarkRendered(): boolean;
  markRendered(): void;
  exportSceneSvg(): Promise<string>;
  invariants(part?: string): Promise<ScultaInvariants>;
  features(part?: string): Promise<ScultaFeaturesResult>;
  exportIndexedTriangles(opts?: { part?: string; normalize?: boolean }): Promise<IndexedTriangles>;
  free(): void;
}

/** HTTP client engine for browsers, workers, and edge runtimes. */
export class ScalptaEngine {
  constructor(options?: string | ScalptaHttpConfig);
  spec(opts?: EngineSpecOptions): Promise<string>;
  specTopic(topic: string): Promise<string>;
  createSession(): ScalptaSession;
}

export function loadScalpta(source?: string | ScalptaHttpConfig, opts?: ScalptaHttpConfig): Promise<ScalptaEngine>;
export function evalPipe(code: string, opts?: HttpEvalOptions): Promise<ScultaObservation>;
export function exportMesh(code: string, format?: string, opts?: HttpExportOptions): Promise<Uint8Array>;
export function renderPng(code: string, size?: number, opts?: HttpExportOptions): Promise<Uint8Array>;
export function drawSvg(code: string, opts?: HttpExportOptions): Promise<string>;
export function getSpec(opts?: HttpSpecOptions): Promise<string>;
export function getSpecTopic(topic: string, opts?: HttpTopicOptions): Promise<string>;

// Sculta-compatible aliases.
export { ScalptaEngine as ScultaEngine, ScalptaSession as ScultaSession, loadScalpta as loadSculta };
