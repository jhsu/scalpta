<h1 align="center">
  <img src="./scalpta-halftone.png" alt="Scalpta" width="320">
</h1>

**A pure-Blood rewrite of [Sculta](https://github.com/wrong-nebula/sculta) — zero-dependency headless 3D polyhedral modeling engine, CLI, studio software renderer, and 4-tool MCP server.**

Scalpta implements Sculta's declarative pipe language (`Scalpta-Pipe`), compact imperative dialect (`Scalpta-DSL`), double-precision polyhedral mesh kernel, semantic face/edge selectors, strict-by-default watertight CSG booleans, 2D parametric sketches, C¹ smooth SDF booleans, deterministic Layer A craftsmanship linting, multi-format 3D/2D I/O, zero-GPU PNG studio rendering, dimensioned 3-view SVG blueprints, and a stdio JSON-RPC 2.0 MCP server — compiled into a **~1.6 MB native binary** with zero external package dependencies.

## Quickstart

Build and test with [Blood](https://github.com/anomalyco/blood):

```bash
blood check
blood test
blood build scalpta.main -o ./scalpta
```

Evaluate a `Scalpta-Pipe` script and export `.glb`, `.step`, `.3mf`, a 4-view studio `.png`, and a 3-view `.svg` blueprint in one pass:

```bash
./scalpta eval --strict \
  --out flange.glb,flange.step,flange.3mf \
  --render flange.png \
  --draw flange.svg <<'EOF'
flange = box(4, 2, 0.4)
  | mat("brushed_steel", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)
  | cut(cyl(0.5, 1, segs=24))
  | cut(cyl(0.25, 1, segs=16), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])
section(flange, 0.0)
EOF
```

## CLI Subcommands

| Subcommand | Description |
| --- | --- |
| `scalpta eval [OPTIONS] [file\|-]` | Evaluate a `Scalpta-Pipe` or `Scalpta-DSL` script with strict manifold verification, optional `--out`, `--render`, `--draw`, `--critique`, `--scene`, `--json`. |
| `scalpta lint [OPTIONS] [file\|-]` | Run deterministic Layer A craftsmanship checks and pairwise assembly contact graph (`INTERSECTING`, `CONTACT`, `NEAR_GAP`, `DISJOINT`). |
| `scalpta render --out preview.png` | Render a zero-GPU studio PNG preview (`--view quad\|front\|back\|right\|left\|top\|iso`, `--mode shaded\|section\|wire\|scale`, `--size`, `--aa`, `--camera`). |
| `scalpta draw --out blueprint.svg` | Generate a dimensioned 1200×900 3-view + isometric SVG technical blueprint. |
| `scalpta inspect <file>` | Inspect topological invariants and geometric features of `.glb`, `.obj`, `.stl`, `.3mf`, `.ply`, `.off`, `.dxf`, `.svg`. |
| `scalpta convert <in> -o <out,...>` | Convert between 3D/2D formats and `.scalpta` scripts with unit scaling (`--from-unit`/`--to-unit`), axis conversion, `--merge`, `--repair`, `--ascii`, `--extrude`, `--section`. |
| `scalpta spec [--dialect\|--topic\|--gbnf]` | Print compiled language specs, progressive topic guides, or GBNF grammar. |
| `scalpta mcp [--root DIR]...` | Run the stdio JSON-RPC 2.0 MCP server (`eval`, `inspect`, `tx`, `export`, plus resources & prompts). |

## Architecture

| File | Role |
| --- | --- |
| `src/math.blood` | `Vec2`, `Vec3`, `Mat3`, `Aabb`, sRGB/linear conversion, deterministic SplitMix64 `rand`, float formatting |
| `src/units.blood` | Model length units (`um`, `mm`, `cm`, `m`, `in`, `ft`) and conversion factors |
| `src/mesh.blood` | Double-precision `PolyMesh`, `Face`, PBR `Material`, `Pivot`, ear-clipping triangulation, spatial-grid vertex welding |
| `src/invariants.blood` | Single-pass half-edge manifold/winding check, Union-Find component count, Euler genus, volume, surface area, compactness |
| `src/selector.blood` | Semantic face & edge selectors (`top`, `sides`, `vertical`, `top_rim`, `sharp:<deg>`, `seam`, `between(a,b)`, `slope(a,b)`, `tag:...`) |
| `src/spatial.blood` | Exact 3D triangle clearance, `grounded`, `connected`, `swing_clear`, `slide_clear`, Z-plane cross-sections, feature extraction, Layer A lint |
| `src/sketch2d.blood` | 2D sketches (`rect2d`, `circle2d`, `ellipse2d`, `slot2d`, `regpoly2d`), `fillet2d`, `chamfer2d`, `offset2d`, 2D booleans, Bezier/NURBS, hole-bridged `extrude2d` |
| `src/primitives.blood` | Watertight 3D primitives (`box`, `cyl`, `cone`, `sphere`, `icosphere`, `torus`, `pipe`, `revolve`, `loft`, `sweep`, `tube`, `arc_tube`, `gear`, `thread`, `facets`, `text3d`) |
| `src/boolean.blood` | Localized plane-splitting CSG booleans (`Union`, `Difference`, `Intersection`), T-junction repair, perturbation retry ladder, and Marching Tetrahedra smooth SDF booleans / voxel remeshing |
| `src/ops.blood` | Polyhedral modifiers (`bevel`, `shell`, `extrude`, `inset`, `subsurf` Catmull-Clark, `deform`, `bisect`, `repair`, `decimate`, `mirror`, `array`, `radial`, `align`, `on`, `unwrap`) |
| `src/scene.blood` | Transactional multi-part `Scene`, undo stack, named checkpoints/rollback, strict invariant gate, text & JSON `Observation` |
| `src/export.blood` | Pure-Blood writers for `.glb`, `.gltf`, `.stl` (bin/ASCII), `.obj`, `.3mf` (OPC ZIP+DEFLATE), `.ply` (bin/ASCII), `.off`, `.step` (AP214), `.usda`, `.dxf`, `.svg` section |
| `src/import.blood` | Pure-Blood readers for `.glb`, `.stl`, `.obj`, `.3mf`, `.ply`, `.off`, `.dxf` (2D extrude), `.svg` (2D extrude) |
| `src/render.blood` | Pure-Blood zero-GPU PNG studio rasterizer (`quad`/single views, `shaded`/`wire`/`section`/`scale`, 2× SSAA) & 1200×900 SVG blueprint drafter |
| `src/convert.blood` | Universal 3D & 2D↔3D format conversion pipeline |
| `src/lang_pipe.blood` | Lexer, flat-arena AST parser, and evaluator for `Scalpta-Pipe` (macros, comprehensions, ternary, math, `assert`) |
| `src/lang_compact.blood` | `Scalpta-DSL` line-oriented compact dialect evaluator |
| `src/spec.blood` | Compiled `Scalpta-Pipe` / `Scalpta-DSL` specs, progressive topics, and GBNF grammar |
| `src/mcp.blood` | Stdio JSON-RPC 2.0 MCP server (`eval`, `inspect`, `tx`, `export`, resources, prompts, `--root` confinement) |
| `main.blood` | Native CLI entrypoint (`scalpta.main`) with exact exit codes (`0`, `1`, `2`, `3`) |
