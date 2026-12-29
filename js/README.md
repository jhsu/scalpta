# scalpta-3d (JavaScript / TypeScript)

Zero-dependency JavaScript/TypeScript API for Scalpta, porting the Sculta API
surface from `sculta` `lib/index.mjs` + `lib/index.d.ts`, plus a
browser/edge HTTP client and a small Node HTTP bridge.

- **Node.js / Bun / Deno (Node API):** `js/index.mjs` — drives the local native
  `scalpta` CLI (`--no-fs` / `--fs-root` for sandboxing). No WASM or native
  binary is bundled.
- **Browser / workers / edge (HTTP client):** `js/edge.mjs` (and
  `js/workerd.mjs` alias) — pure Web-standard `fetch` client, zero `node:*`
  imports. Ships TypeScript declarations in `js/edge.d.ts`.
- **HTTP bridge:** `js/server.mjs` — optional zero-dependency Node server
  implementing the Sculta `sculta-server` routes (`/health`, `/spec`,
  `/v1/eval`, `/v1/process`) on top of the local CLI, plus a small
  `/v1/session` lint extension used by the edge client.

Types: `js/index.d.ts`, `js/edge.d.ts`, `js/types.d.ts`.
Sculta-style `js/lib/{index,edge,workerd}.mjs` re-export shims are also included.

## Requirements and binary resolution

- Node.js `>=18` (uses global `fetch` for the edge client and tests).
- A local native `scalpta` executable. Resolution order for the Node API:
  1. `options.bin` or the `SCALPTA_BIN` environment variable
  2. `../scalpta` next to `js/` (this checkout's `./scalpta`)
  3. `scalpta` on `PATH`

```sh
cd js
npm test   # runs node --test against ../scalpta when present
```

## Node API

```js
import {
  loadScalpta,
  evalPipe,
  exportMesh,
  renderPng,
  drawSvg,
  getSpec,
  getSpecTopic,
} from "scalpta-3d"; // or "./js/index.mjs" in this checkout

const code = `
units("mm")
flange = box(80, 40, 8)
  | cut(cyl(10, 20))
  | bevel(vertical, 2.5)
`;

const obs = await evalPipe(code, { strict: true });
console.log(obs.text);                 // Sculta-style Observation
console.log(obs.parts.flange.volume);  // invariants keyed by part name

const glb = await exportMesh(code, "glb", { strict: true });
const png = await renderPng(code, 512, { strict: true });
const svg = await drawSvg(code, { strict: true });
const spec = await getSpec({ dialect: "pipe" });
const gbnf = await getSpec({ gbnf: true });
const deform = await getSpecTopic("deform");
```

Node engine and session methods are synchronous (matching Sculta's WASM API);
only top-level helpers return Promises.

```js
const engine = await loadScalpta(); // cached; pass { fresh: true } for a new engine
const session = engine.createSession();
try {
  session.eval('base = box(4, 4, 0.4) | mat("base", color=(0.25, 0.28, 0.34))');
  session.tx("checkpoint", "after_base");
  session.eval('post = cyl(0.4, 2.0, z0=0.4) | mat("steel", color=(0.7, 0.72, 0.76))');

  const inv = session.invariants("post");
  const report = session.lint({ profile: "general" });
  const sceneGlb = session.exportSceneBytes(); // multi-node GLB
  const preview = session.exportScenePngBytes(512, "quad");
  const blueprint = session.exportSceneSvg();
  const view = session.exportViewPngBytes({ part: "post", size: 256, view: "iso" });
  session.tx("rollback", "after_base");
} finally {
  session.free();
}
```

Implemented surface (same names/semantics as Sculta's JS API where the native
CLI allows it):

- `loadScalpta(source?, opts?)`, `evalPipe`, `exportMesh`, `renderPng`,
  `drawSvg`, `getSpec`, `getSpecTopic`
- `ScalptaEngine`: `spec()`, `specTopic()`, `createSession()`
- `ScalptaSession`: `setUnit`, `insertAsset`, `eval`, `inspect`,
  `inspectPart`, `syncStatus`, `lint`, `tx`, `exportBytes`,
  `exportSceneBytes`, `exportScenePngBytes`, `exportViewPngBytes`,
  `canMarkRendered`, `markRendered`, `exportSceneSvg`, `invariants`,
  `features`, `exportIndexedTriangles`, `free`
- `ScultaEngine`, `ScultaSession`, `loadSculta` aliases are exported for
  porting callers.

### Sandboxing / imports

Node API calls pass `--no-fs` by default, matching Sculta's WASM/HTTP
isolation. To allow script imports, pass a root directory:

```js
await evalPipe('p = load("input.glb")', { fsRoot: "/safe/dir" });
// or { allowFs: true } to intentionally enable unrestricted host imports
```

`session.insertAsset(name, bytes)` stages in-memory files in a temporary
directory and runs the CLI with `--fs-root` for that directory. Assets are
cleaned up on `free()` / `reset()`.

### Options accepted by Node helpers

`{ bin, cwd, env, fsRoot, allowFs, fresh }` plus `strict`, `dialect`,
`unit`, and export options `{ part, scene, size, view, mode, completeScene }`.

## Edge / browser HTTP client

`js/edge.mjs` has zero `node:*` imports and uses global `fetch`,
`URLSearchParams`, `TextEncoder`/`TextDecoder`, and typed arrays only.

```js
import { configure, loadScalpta, evalPipe, exportMesh } from "scalpta-3d/edge";

configure({ endpoint: "https://your-scalpta-server.example" });

const obs = await evalPipe("p = box(1, 2, 3)");
const glb = await exportMesh("p = box(1, 2, 3)", "glb");

// Or pass the endpoint per call / to loadScalpta:
const engine = await loadScalpta({ endpoint: "http://127.0.0.1:8080" });
const session = engine.createSession();
try {
  await session.eval("a = box(1, 1, 1)");
  await session.eval("b = box(1, 1, 1, at=(3, 0, 0))");
  console.log(await session.lint());
  const scene = await session.exportSceneBytes();
  console.log(await session.invariants("a"));
} finally {
  session.free();
}
```

Network-backed edge session methods return Promises (`eval`, `inspect`,
`inspectPart`, `lint`, `exportBytes`, `exportSceneBytes`,
`exportScenePngBytes`, `exportViewPngBytes`, `exportSceneSvg`,
`invariants`, `features`, `exportIndexedTriangles`). Local state methods
are synchronous (`setUnit`, `insertAsset`, `syncStatus`, `tx`,
`markRendered`, `canMarkRendered`, `free`).

`package.json` export conditions select `edge.mjs` for `browser`,
`edge-light`, `fastly`, and `workerd`, and `index.mjs` for `node`/`default`.
Top-level edge helpers accept `{ endpoint, baseUrl, url, headers, fetch }` or
use `configure({ endpoint })`.

### HTTP compatibility

The edge client speaks the Sculta HTTP API routes:

| Route | Purpose |
| --- | --- |
| `GET /health` | Health check (`status`, `version`, `workers`) |
| `GET /spec[?dialect=compact|gbnf=1|topic=NAME]` | Spec, topics, GBNF |
| `POST /v1/eval` | JSON observation (`format: "json"`), text, or binary exports |
| `POST /v1/process` | Uploaded asset processing |
| `POST /v1/session` | Scalpta bridge extension: `{ action: "lint", code, profile?, raw_box?, report_disjoint?, assets? }` |

It works with the Bun server in `server/main.ts` for Sculta-compatible routes
(eval, export, process, spec, health, and core session state/export/tx). Full
session `lint()` and scene/view PNG extensions need `js/server.mjs` or a
server exposing the same extensions. `/v1/session` is not part of the original
Sculta server.

## Optional Node HTTP bridge (`js/server.mjs`)

```sh
node js/server.mjs --bind 127.0.0.1 --port 8080 --bin ./scalpta
```

Programmatic use:

```js
import { startScalptaServer } from "./js/server.mjs";

const srv = await startScalptaServer({ port: 0, bin: "./scalpta" });
console.log(srv.endpoint);
// ...
await srv.close();
```

Routes are the Sculta-compatible `/health`, `/spec`, `/v1/eval`,
`/v1/process` plus `/v1/session` (`lint`). Scalpta extensions accepted by
`/v1/eval`: `scene`, `view`, `mode`, `transparent`, `labels`,
`allow_approximate: true`, and `assets` base64 maps. Binary responses include
`X-Sculta-Exec-Ms`, `X-Sculta-Watertight`, `X-Sculta-NonManifold`,
`X-Sculta-Verts`, `X-Sculta-Faces`, and `X-Scalpta-Warning` when an
implicit single-part export omits other parts. Errors follow Sculta conventions
(`400` bad request, `413` oversized body, `422` script/strict/approximate
failure, `404` unknown route). Host filesystem imports are disabled unless
`--fs-root` is explicitly passed. CORS headers allow browser use.

## Limitations / differences from Sculta Wasm API

- **No bundled engine/WASM:** Node calls the local native CLI per operation.
  Sessions replay their accumulated script/operations through the CLI on each
  call; deterministic modeling semantics match, but each call pays CLI startup
  and sessions are not suitable for heavy tight loops. `free()` releases
  session state and staged assets, not a WASM instance.
- **One dialect per session:** a session cannot mix Pipe and Compact evals;
  start a new session instead.
- **PNG options:** `transparent: true` and `labels: false` are rejected with a
  clear error because the native CLI does not expose those renderer flags.
  `view` and `mode` are supported.
- **`features()`:** provides the Sculta result shape using facts derivable from
  invariants (bbox, center, surface area, wall-thickness estimate); full plane
  and bore/boss extraction is not available from the native CLI JSON, so
  `planes`/`cylinders` are empty and `symmetry` is `[false, false, false]`.
- **`exportIndexedTriangles()`:** parses the exported GLB, so vertex counts
  may reflect GLB normal/material vertex splitting; `normalize: true` centers
  and fits into the unit box.
- **Boolean approximation:** `eval(..., { strict: false })` reports
  `boolean_approximate` and one-shot `exportMesh` refuses to export shifted
  booleans. Session GLB exports patch `asset.extras.boolean_approximate = true`;
  other formats cannot carry that metadata.
- **`insertAsset` + `fsRoot`:** cannot be combined; staged asset directories
  are private temporary roots.
- **Export formats:** whatever the native CLI supports (`glb`, `gltf`, `stl`,
  `obj`, `3mf`, `ply`, `off`, `step`/`stp`, `usda`, `dxf`, `svg`, `png`).
  `.blend` (and Sculta's non-native formats) are not available without Blender
  or extra writers; error messages come from the native CLI.
- **`getSpecTopic("limits")`:** synthesized because the current native CLI spec
  command does not define a `limits` topic.
- **Edge vs Node sync/async:** edge network methods are Promise-based; Node
  methods mirror Sculta's synchronous session methods. Edge session
  `invariants()`/`features()` use the last evaluated/cached scene state.
- **`/v1/process`:** uses a generated Scalpta script; `target_faces` is
  converted to a decimation ratio. No TLS/auth/HTTP2; put behind a reverse
  proxy if exposed.
- **No third-party dependencies** are used by the JS package, bridge, or tests.
