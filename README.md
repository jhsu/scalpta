<h1 align="center">
  <img src="./scalpta-halftone.png" alt="Scalpta" width="320">
</h1>

**A pure-Blood rewrite of [Sculta](https://github.com/wrong-nebula/sculta) — zero-dependency headless 3D polyhedral modeling engine, CLI, studio software renderer, and 4-tool MCP server.**

Scalpta implements Sculta's declarative pipe language (`Scalpta-Pipe`), compact imperative dialect (`Scalpta-DSL`), double-precision polyhedral mesh kernel, semantic face/edge selectors, strict-by-default watertight CSG booleans, 2D parametric sketches, C¹ smooth SDF booleans, deterministic Layer A craftsmanship linting, multi-format 3D/2D I/O, zero-GPU PNG studio rendering, dimensioned 3-view SVG blueprints, and a stdio JSON-RPC 2.0 MCP server — compiled into a **~1.6 MiB native binary** with zero external package dependencies.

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
  such as `v0.1.0` to pin a release, or `SCALPTA_INSTALL_DIR` to an absolute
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

Like [Sculta](https://github.com/wrong-nebula/sculta/blob/v0.5.1/README.md#license),
Scalpta is free software. You may redistribute and modify it under the
[GNU General Public License](LICENSE) as published by the Free Software
Foundation, either version 3 or (at your option) any later version
(`GPL-3.0-or-later`). Scalpta comes without warranty, including any implied
warranty of merchantability or fitness for a particular purpose.

## Scalpta vs. Sculta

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
