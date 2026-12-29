<h1 align="center">
  <img src="./scalpta-halftone.png" alt="Scalpta" width="320">
</h1>

**Scalpta is a headless 3D modeling engine written in [Blood](https://github.com/anomalyco/blood).** Describe a part in a script, check that the mesh is watertight, then export a model, render a PNG, or draw a dimensioned SVG. The native CLI and MCP servers ship in one standalone executable.

Scalpta is an independent rewrite of [Sculta](https://github.com/wrong-nebula/sculta). It supports both the declarative `Scalpta-Pipe` language and the compact `Scalpta-DSL` dialect.

[Install](#install) · [Quickstart](#quickstart) · [CLI reference](#cli-subcommands) · [Python, JavaScript and WASM](#optional-integrations)

## What's new in 0.2.0

- **Model and inspect assemblies.** Create repeated parts with `inst()`, organize them into nested groups, and [export a GLB](#assemblies-and-glb) with named nodes or GPU instances.
- **Build curved parts.** Loft smooth or hollow profiles, map geometry onto a surface, and use `scatter()` to place details on selected faces.
- **Review designs.** Check assembly contacts, render a turntable, and annotate bores, bolt circles, and fits on technical drawings.
- **Prepare for manufacturing.** Use [CAD, sheet metal, printing and FEM commands](#manufacturing-and-analysis) to inspect STEP files, unfold brackets, check print orientation, and estimate elastic deflection.
- **Automate workflows.** Use the Python or JavaScript API, run the Bun HTTP server, or build the offline WASM module. MCP sessions can record a journal for `scalpta ledger`.

## Install

Use a [GitHub release](https://github.com/jhsu/scalpta/releases) for a standalone
CLI and MCP server. No compiler or administrator access is needed. If there
is no release for your platform yet, [build from source](#build-from-source).

**macOS and Linux** (Apple Silicon or Intel on macOS 15+, x86-64 or ARM64 on
Linux with glibc; Linux builds are tested on Ubuntu 24.04):

```sh
curl -fsSL https://raw.githubusercontent.com/jhsu/scalpta/main/install.sh | sh
```

The installer checks the archive's SHA-256 and installs `~/.local/bin/scalpta`.
If needed, run `export PATH="$HOME/.local/bin:$PATH"` and add that line to
your shell profile. It leaves your profile unchanged.

**Windows 10/11 x64** (experimental, PowerShell):

```powershell
irm https://raw.githubusercontent.com/jhsu/scalpta/main/install.ps1 | iex
```

The PowerShell installer checks SHA-256, installs `scalpta.exe` in
`%LOCALAPPDATA%\Scalpta\bin`, and adds that folder to your user PATH.
Restart other terminals and editors to pick up the change.

**Verify** in either shell:

```sh
scalpta --version
scalpta doctor
echo "cube = box(1,1,1)" | scalpta eval --strict
```

Expect `WT=ok` and `vol=1.000`. See the [Quickstart](#quickstart) for a
complete model or [copy a setup prompt](#install-with-an-ai-agent) for your agent.

<details>
<summary>Manual installation, upgrades, and removal</summary>

- Review [install.sh](install.sh) or [install.ps1](install.ps1) before running.
  Alternatively, download the archive matching your OS and CPU, compare its
  SHA-256 with `SHA256SUMS`, extract it, and place `scalpta` or `scalpta.exe`
  on PATH. On Unix use `chmod +x scalpta` if needed.
- Rerun the installer to upgrade. Set `SCALPTA_VERSION` to a published tag
  such as `v0.2.0` to pin a release, or `SCALPTA_INSTALL_DIR` to an absolute
  directory to change the destination. Run a saved PowerShell installer with
  `-NoPath` to skip PATH edits.
- To uninstall, remove the executable and any PATH entry dedicated to Scalpta.
  Keep shared directories such as `~/.local/bin`.

</details>

## Build from source

Install [Blood 0.0.23](https://github.com/anomalyco/blood/releases/tag/v0.0.23)
and its native build prerequisites. Use Xcode Command Line Tools on Apple
Silicon, Clang 16+ on Linux, or the [Windows toolchain](https://github.com/anomalyco/blood/blob/v0.0.23/docs/windows-bootstrap.md).
From a Scalpta checkout, build and install for your account:

```sh
sh install.sh --source
```

On Windows use `.\install.ps1 -Source`. Intel Mac binaries are cross-built on
Apple Silicon. For a development build without installing, run `blood check`,
`blood test`, and `blood build scalpta.main -o ./scalpta`, then use `./scalpta`
in place of `scalpta`.

### Optional integrations

The [Python API](python/README.md), [JavaScript API](js/README.md), and
[Bun HTTP server](server/README.md) use the native executable or an HTTP endpoint.
For offline use in a browser or Node, build the WASI module:

```sh
mkdir -p dist
blood build scalpta.wasm.main --dev --target wasm32-wasip1 -o dist/scalpta.wasm
node wasm/test.mjs dist/scalpta.wasm
```

```js
import { compileScalpta, Session } from "./wasm/index.mjs";
const run = await compileScalpta(await (await fetch("./dist/scalpta.wasm")).arrayBuffer());
const session = new Session(run);
session.eval('units("mm")\nplate = box(40, 20, 2)');
const glb = session.export("glb");
```

Each WASI batch uses an in-memory filesystem. Use `session.insertAsset(path, bytes)`
before loading a file. The JS session replays successful edits on each call.
For long sequences, send a single batch such as
`run([{op: "eval", code: "p = box(1,2,3)"}, {op: "lint"}])`. The module
accepts up to 64 MiB of JSON input per batch. It exposes a WASI command and
uses a different ABI from Sculta's Rust WebAssembly library.

## Install with an AI agent

```text
Install Scalpta from https://github.com/jhsu/scalpta for my user account.
Check for an existing installation, then follow the README's Install section
for my OS and CPU. Prefer an official release and verify the SHA-256 before
running it. If no compatible release exists, use the source build instructions.
Preserve existing PATH entries. Verify scalpta --version, scalpta doctor,
and a strict evaluation of "cube = box(1,1,1)" outside the checkout.

If my agent supports MCP, register a project-local stdio server with the
installed executable's absolute path and arguments ["mcp", "--root",
"<absolute project directory>"]. Substitute the actual directory, preserve
other server entries, and check the tools list. Point me to the bundled
skills/scalpta/SKILL.md and report the install path and verification results.
```

## Credits and license

[wrong-nebula](https://github.com/wrong-nebula) and the
[Sculta contributors](https://github.com/wrong-nebula/sculta/graphs/contributors)
created [Sculta](https://github.com/wrong-nebula/sculta), the original Rust
modeling engine. Scalpta builds on their work, including the modeling
languages, CLI conventions, and MCP tools.

**Changes by the Scalpta contributors (2026-12-25):** We rewrote the engine
in Blood, added a specialized path for through-holes, indexed triangles for
3D booleans, and added the optional `--fast-write` flag. Scalpta is an
independently maintained project.

Scalpta incorporates changes adapted from [Sculta at 7d8270e](https://github.com/wrong-nebula/sculta/tree/7d8270e).
See [Sculta's MIT notice](SCULTA-LICENSE) for those contributions. You may
redistribute and modify Scalpta under the
[GNU General Public License](LICENSE) as published by the Free Software
Foundation, either version 3 or (at your option) any later version
(`GPL-3.0-or-later`). Scalpta comes without warranty, including any implied
warranty of merchantability or fitness for a particular purpose.

## Scalpta vs. Sculta

These benchmarks describe the original 0.1.0 build, before the newer modeling and conversion features.

On an Apple M4 Pro running macOS 26.5.1 (arm64), Scalpta's CLI was **69% smaller**.
Scalpta evaluated the five-hole [Quickstart](#quickstart) flange in **3.17 ms**.
Its default export waits for a disk sync, which dominated the GLB timing.

| Metric | [Sculta 0.5.1](https://github.com/wrong-nebula/sculta/releases/tag/v0.5.1) (Rust) | Scalpta 0.1.0 (Blood) |
| --- | ---: | ---: |
| Uncompressed CLI executable | 5.29 MiB | 1.65 MiB |
| Evaluate a unit cube | 2.95 ms | 2.64 ms |
| Evaluate the flange | 3.70 ms | 3.17 ms |
| Evaluate the flange and export GLB | 4.27 ms | 15.07 ms |
| Evaluate and export with Scalpta’s `--fast-write` | — | 3.97 ms |
| Flange GLB size | 14.51 KiB | 35.59 KiB |
| Faces in the exported flange | 384 | 384 |

Both tools reported a watertight flange with the same dimensions (4 × 2 × 0.4)
and volume (2.583 to three decimals). Scalpta triangulates the caps of upright
extrusions directly for fully enclosed, separated through-holes. Blind,
overlapping, or unsupported cuts use the general 3D boolean algorithm.

**Method:** We compared the official Sculta macOS arm64 release with Scalpta
built using Blood 0.0.23 and the development build command. Each
time is the median wall time of 31 fresh CLI processes after 5 warm-ups per
tool and workload, alternating launch order. Times include startup. Both
tools read `cube = box(1, 1, 1)` or the Quickstart flange definition
(omit `section`) from stdin via `eval --strict`. Only the export test added
`--out out.glb`. The last timing also enabled `--fast-write`.

### General 3D boolean performance

These timings compare Scalpta before and after indexing triangles for 3D
booleans on the same M4 Pro. Each cell is the median wall time of 11 fresh
`scalpta eval --strict` processes after 3 warm-ups per binary, alternating
launch order. The runs include startup and exclude file export.

| Model | Operation | Before | After | Speedup |
| --- | --- | ---: | ---: | ---: |
| Two spheres | Union | 240.16 ms | 10.61 ms | 22.6× |
| Two spheres | Difference | 230.48 ms | 9.21 ms | 25.0× |
| Two spheres | Intersection | 228.38 ms | 7.95 ms | 28.7× |
| Torus and sphere | Difference | 83.91 ms | 7.78 ms | 10.8× |
| Torus and sphere | Intersection | 79.97 ms | 5.76 ms | 13.9× |
| Off-axis spheres | Intersection | 117.32 ms | 6.43 ms | 18.2× |

Run each line separately, replacing `intersect` with `add` or `cut` for the
other measured operations:

```text
part = sphere(1,64,32) | intersect(sphere(0.85,64,32) | move(0,0,0.65))
part = torus(1,0.32,64,24) | intersect(sphere(0.6,48,24) | move(1,0,0))
part = sphere(1,48,24) | intersect(sphere(0.85,48,24) | move(0.61,0.17,0.23))
```

All six produced byte-identical GLBs before and after optimization. Both
versions rejected the torus union and the off-axis union and difference
in strict mode, so those cases have no timings. Speedups vary with mesh
density and overlap; ambiguous ray hits still use solid-angle classification.

## Quickstart

Evaluate a `Scalpta-Pipe` script and export `.glb`, `.step`, `.3mf`, a 4-view studio `.png`, and a 3-view `.svg` blueprint in one pass:

```bash
scalpta eval --strict \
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

For regenerable previews and exports, add `--fast-write` to `eval`, `render`,
`draw`, or `convert`. This atomically replaces each output with a private file
(POSIX mode 0600 before umask) and skips disk sync. A power loss can lose the
latest output. Omit the flag for durable writes.

### Script files and diagnostics

Use `include("library.scalpta")` to share definitions. Nested includes resolve
relative to the including file. Mesh and data paths resolve relative to the main
script. Use `--no-fs` to disable imports or `--fs-root DIR` to restrict them.
Each imported file defaults to a 32 MiB limit, and imported meshes default to
200,000 faces. Override these with `--max-import-bytes` and `--max-faces`.

```text
rows = load_csv("sizes.csv", header=true)
height = load_json("dimensions.json", key="plate.height")
plate = box(rows[0][0], rows[0][1], height)
```

`eval --profile visual --json` includes a lint report alongside the scene.
Use `--contact-tolerance` to set the near-gap threshold in model units.
The observation's `diff` lists changed parts. A fresh scene with more than
six parts uses a short count such as `+7 parts`.

### Assemblies and GLB

Use `scalpta eval --scene -o assembly.glb model.scalpta` for individual
named nodes. For a viewer that supports `EXT_mesh_gpu_instancing`, use
`--gpu-instancing -o assembly.glb` instead. This includes the entire scene
and writes one batch per nonempty `inst()` set. It does not apply Sculta's
automatic spatial partitioning policy. Import accepts float transform
accessors with up to 100,000 placements per batch, subject to the face limit.
Use `load_scene("assembly.glb", frames=true)` to retain rigid group frames
through edits. Scaled or mirrored parent frames require the default baked mode.

### Manufacturing and analysis

The companion commands share the native executable. This example exports a
beam in millimetres and applies a 100 N axial load to its right face:

```sh
printf 'units("mm")\nbeam = box(40,10,10)\n' | scalpta eval -o beam.stl
scalpta print check beam.stl --unit mm --json
scalpta fem check beam.stl alu6061 left right 100 0 0
scalpta cad fit 20 H7 g6 --json
```

Sheet-metal fold reports count connected planar patches and matched
cylinders on the final mesh. These counts can differ from Sculta's analytic
surface records. Folded STEP files use straight chord edges on bends and
bores, so check tolerances before using them for manufacturing.

FEM uses voxelized linear elastic elements. Check `converged` and
`relative_residual` before interpreting stress or displacement. Thin features
can disappear on the grid, and peak stress near a fixed edge depends on grid
resolution. Use the estimates for preliminary comparisons. For safety-critical
decisions, verify the model, loads and material properties independently.

Run `scalpta cad mcp`, `scalpta sheet mcp`, `scalpta print mcp` or
`scalpta fem mcp` to expose a companion's tools over stdio. Use
`--root DIR` to restrict model files and `--log FILE` to record calls.
The journal can contain sensitive inputs and results. Use absolute paths
for file arguments when the process starts outside the model directory.

### Regression checks

After building the native CLI, run `python3 scripts/test-cli.py ./scalpta`.
With a local Sculta checkout, `python3 scripts/test-upstream.py ../sculta`
extracts literal raw-string `eval_strict` examples and evaluates them with
filesystem access disabled. It checks successful execution; the surrounding
Rust assertions and generated cases are outside this test.

## CLI Subcommands

| Subcommand | Description |
| --- | --- |
| `scalpta eval [OPTIONS] [file\|-]` | Evaluate a `Scalpta-Pipe` or `Scalpta-DSL` script with strict manifold verification, optional `--out`, `--render`, `--draw`, `--critique`, `--scene`, `--json`. |
| `scalpta lint [OPTIONS] [file\|-]` | Run deterministic Layer A craftsmanship checks and pairwise assembly contact graph (`INTERSECTING`, `CONTACT`, `NEAR_GAP`, `DISJOINT`). |
| `scalpta render --out preview.png` | Render a zero-GPU studio PNG preview (`--view quad\|front\|back\|right\|left\|top\|iso`, `--mode shaded\|section\|wire\|scale`, `--size`, `--aa`, `--camera`). |
| `scalpta render --turntable 36 --out frames model.scalpta` | Orbit the part and write numbered PNG frames. Use `--scene` for an assembly. |
| `scalpta draw --out blueprint.svg` | Generate a dimensioned 1200×900 3-view + isometric SVG technical blueprint. Add `--callouts` for bores and bolt circles or repeat `--fit 20=H7` for diameter-specific labels. |
| `scalpta inspect <file>` | Inspect topological invariants and geometric features of `.glb`, `.obj`, `.stl`, `.3mf`, `.ply`, `.off`, `.dxf`, `.svg`. |
| `scalpta convert <in> -o <out,...>` | Convert between 3D/2D formats and `.scalpta` scripts with unit scaling (`--from-unit`/`--to-unit`), axis conversion, `--merge`, `--repair`, `--ascii`, `--extrude`, `--section`. |
| `scalpta spec [--dialect\|--topic\|--gbnf]` | Print compiled language specs, progressive topic guides, or GBNF grammar. |
| `scalpta mcp [--root DIR]... [--log FILE]` | Run the stdio JSON-RPC 2.0 MCP server. The optional journal includes tool arguments, script source and response text. Keep it private. |
| `scalpta ledger --json session.jsonl` | Summarize a session journal and estimate token use. |
| `scalpta sheet bend 2 2 90 0.4` | Calculate bend allowance and deduction for thickness, inside radius, angle and K-factor. |
| `scalpta cad --help` | STEP inspection and import, CNC checks, probes, parameters, ISO fits and fasteners. |
| `scalpta print --help` | Check printability, choose an orientation, calculate clearance or export a print file. |
| `scalpta fem materials` | List material IDs and elastic properties for static analysis. |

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
