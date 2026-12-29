export type ScultaDialect =
  | "pipe" | "sculta-pipe" | "scalpta-pipe" | "a" | "default"
  | "compact" | "dsl" | "sculta-dsl" | "scalpta-dsl" | "b";

export type ScultaUnit = "m" | "cm" | "mm" | "um" | "in" | "ft";
export type ScultaExportFormat =
  | "glb" | "gltf" | "step" | "stp" | "3mf" | "stl" | "obj" | "ply" | "off"
  | "usda" | "dxf" | "svg" | "png";
export type ScultaView = "quad" | "front" | "back" | "right" | "left" | "top" | "iso";
export type ScultaRenderView = ScultaView;
export type ScultaLintProfile = "general" | "mechanical" | "print" | "visual" | string;

export interface ScultaSyncStatus {
  rev: number;
  stale_render: boolean;
  stale_export: boolean;
  parts: number;
  instances?: number;
  last_part: string | null;
  omitted_parts?: string[];
  omitted_count?: number;
  text: string;
  consumed_helpers?: string[];
}

export interface ScultaLintFinding {
  severity: "warn" | "info";
  code: string;
  part: string;
  message: string;
}

export interface ScultaPartContact {
  a: string;
  b: string;
  kind: "Intersecting" | "FlushContact" | "NearGap" | "Disjoint";
  min_distance: number;
}

export interface ScultaLintReport {
  clean: boolean;
  findings: ScultaLintFinding[];
  contacts: ScultaPartContact[];
  text: string;
  critique: string | null;
}

export interface ScultaInvariants {
  verts: number;
  edges: number;
  faces: number;
  tris: number;
  watertight: boolean;
  non_manifold_edges: number;
  non_manifold_verts?: number;
  boundary_edges: number;
  euler: number;
  genus: number;
  consistent_winding: boolean;
  degenerate_faces: number;
  nan_verts: number;
  components: number;
  signed_volume: number;
  volume: number;
  surface_area: number;
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  size: [number, number, number];
  tags: Record<string, number>;
}

export interface ScultaPlanarRegion {
  orientation: string;
  normal: [number, number, number];
  offset: number;
  area: number;
  centroid: [number, number, number];
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  span: [number, number, number];
  face_count: number;
}

export interface ScultaCylindricalFeature {
  kind: "bore" | "boss" | string;
  axis_label: string;
  axis: [number, number, number];
  center: [number, number, number];
  radius: number;
  diameter: number;
  height: number;
  arc_deg: number;
  face_count: number;
}

export interface ScultaWallThickness {
  min: number;
  median: number;
  samples: number;
}

export interface ScultaMeshFeatures {
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  size: [number, number, number];
  center: [number, number, number];
  surface_area: number;
  symmetry: [boolean, boolean, boolean];
  wall_thickness: ScultaWallThickness | null;
  planes: ScultaPlanarRegion[];
  cylinders: ScultaCylindricalFeature[];
}

export interface ScultaFeaturesResult {
  part: string;
  unit: ScultaUnit | string;
  text: string;
  features: ScultaMeshFeatures;
}

export interface ScultaObservation {
  ok: boolean;
  boolean_approximate: boolean;
  elapsed_ms: number;
  parts: Record<string, ScultaInvariants>;
  diff: string;
  warnings: string[];
  text: string;
}

export interface SessionEvalOptions {
  /** Modeling notation: "pipe" (default) or "compact". */
  dialect?: ScultaDialect;
  /** Refuse invalid solids and results that needed a shifted Boolean tool (default true). */
  strict?: boolean;
  /** Model unit (m|cm|mm|um|in|ft). */
  unit?: ScultaUnit | string;
}

export interface EngineSpecOptions {
  dialect?: ScultaDialect;
  gbnf?: boolean;
}

export interface SessionLintOptions {
  includeRawBox?: boolean;
  reportDisjoint?: boolean;
  profile?: ScultaLintProfile;
}

export interface SessionExportOptions {
  part?: string;
  scene?: boolean;
  size?: number;
  view?: ScultaRenderView | string;
  mode?: "shaded" | "section" | "wire" | "scale" | string;
  transparent?: boolean;
  labels?: boolean;
  markRendered?: boolean;
}

export interface SessionViewPngOptions extends SessionExportOptions {
  scene?: boolean;
  markRendered?: boolean;
  transparent?: boolean;
  labels?: boolean;
}

export interface IndexedTriangles {
  vertexCount: number;
  indexCount: number;
  positions: Float32Array;
  indices: Uint32Array;
}

export interface LoadScalptaOptions {
  /** Native scalpta binary path or PATH command name. */
  bin?: string;
  /** Working directory for relative filesystem imports (when allowed). */
  cwd?: string;
  /** Extra environment variables for child CLI processes. */
  env?: Record<string, string | undefined>;
  /** Restrict script file imports to this directory (passes --fs-root). */
  fsRoot?: string;
  /** Allow host filesystem imports without a root (default false: passes --no-fs). */
  allowFs?: boolean;
  /** Create a fresh engine instead of reusing the cache. */
  fresh?: boolean;
}

export interface EvalOptions extends SessionEvalOptions, LoadScalptaOptions {
  /** Optional base64 asset map forwarded to a Scalpta HTTP bridge. */
  assets?: Record<string, string>;
}

export interface ExportOptions extends EvalOptions {
  /** Named part to export. Cannot be combined with scene: true. */
  part?: string;
  /** Export all named scene parts. */
  scene?: boolean;
  /** PNG resolution in pixels (default 512). */
  size?: number;
  /** Camera view for PNG renders. */
  view?: ScultaRenderView | string;
  /** Diagnostic render mode for PNG renders. */
  mode?: "shaded" | "section" | "wire" | "scale" | string;
  transparent?: boolean;
  labels?: boolean;
  /** Throw instead of warning when exporting only the last part of a multi-part scene. */
  completeScene?: boolean;
}

export interface SpecOptions extends EngineSpecOptions, LoadScalptaOptions {}
export interface TopicOptions extends LoadScalptaOptions {}

export interface HttpConfig {
  /** Base URL of a scalpta-server-compatible HTTP service. */
  endpoint?: string;
  baseUrl?: string;
  url?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  fresh?: boolean;
}

export interface HttpEvalOptions extends SessionEvalOptions, HttpConfig {
  assets?: Record<string, string>;
}

export interface HttpExportOptions extends HttpEvalOptions {
  part?: string;
  scene?: boolean;
  size?: number;
  view?: ScultaRenderView | string;
  mode?: "shaded" | "section" | "wire" | "scale" | string;
  transparent?: boolean;
  labels?: boolean;
  completeScene?: boolean;
}

export interface HttpSpecOptions extends EngineSpecOptions, HttpConfig {}
export interface HttpTopicOptions extends HttpConfig {}
