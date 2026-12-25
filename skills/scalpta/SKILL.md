---
name: scalpta
description: Use Scalpta to create or edit parametric 3D models, check solid geometry, render PNG previews, draw SVG blueprints, and inspect or convert meshes. Use for .scalpta files, Scalpta-Pipe, compact Scalpta-DSL, the Scalpta CLI or MCP server, and headless CAD tasks in a Scalpta project.
license: GPL-3.0-or-later
---

# Scalpta

Keep the editable `.scalpta` model alongside requested exports. Use the CLI for
reproducible builds and the MCP tools for incremental changes to a live scene.
Preserve existing files, dialect, dimensions, and units unless asked to change
them. Clarify missing fit-critical measurements before making a mating part.

## Locate the engine

Prefer the project's `./scalpta` when working in its checkout. Otherwise use
`scalpta` on PATH or an already connected Scalpta MCP server. In the shell
examples, set `S` to the executable's absolute path if it isn't on PATH.

```sh
S=scalpta
if [ -x ./scalpta ]; then S="$PWD/scalpta"; fi
"$S" --version
"$S" doctor
"$S" --help
```

If missing, follow the [installation guide](https://github.com/jhsu/scalpta#install).
Prefer the matching release and verify its SHA-256. If unavailable, build from the [Scalpta checkout](https://github.com/jhsu/scalpta)
with the [Blood compiler](https://github.com/anomalyco/blood). From the directory
containing `package.blood`, run `blood check && blood test && blood build scalpta.main -o ./scalpta`.
Set `S="$PWD/scalpta"` before returning to the modeling directory. The skill
directory itself is not a build root.

Consult `"$S" spec` for syntax. Use `"$S" spec --topic patterns` for assemblies;
other topics include `scene`, `curves`, `deform`, `uv`, `remesh`, and `stdlib`.
For compact scripts, read `"$S" spec --dialect compact` and pass
`--dialect compact` when evaluating. Run examples to check syntax against the
installed version.

## Model and verify

1. Choose the working unit explicitly: `mm`, `cm`, `m` (default), `um`, `in`,
   or `ft`. Coordinates are right-handed, Z up. Boxes and cylinders are centered
   by default. `cyl` takes **radius**, height, then segment count. Rotation
   angles are degrees. Use `| align_z0()` to put a part on the build plane.
2. Start with named solids and chain operations with `|`. Use `add`, `cut`,
   and `intersect` for solid booleans. For a constant profile, sketch with
   `rect2d` or `circle2d`, apply `cut2d`, then `extrude2d(z0,z1)`.
3. Place repeated cutters with `at=[(x,y,z), ...]`. Extend through-cut tools
   beyond both faces. Avoid tangencies, coincident caps and zero thickness.
   Keep separate assembly parts named; `--scene` exports them together.
   Without it, export targets the last modified part.
4. Add assertions for the design intent. Check dimensions, hole count, or
   clearance rather than relying on a plausible preview. Slice through the
   interior, away from coplanar faces.

Example `plate.scalpta`: a 60 × 30 × 4 mm plate with two Ø5 mm holes on
40 mm centers. The section should have one outer contour and two holes.

```text
units("mm")
plate = box(60, 30, 4)
  | cut(cyl(2.5, 6, segs=32), at=[(-20,0,0), (20,0,0)])
section(plate, 0)
assert section_loops(plate, 0) == 3, "expected two through holes"
```

Run in a fresh output directory containing the script. Use only the outputs
the user needs. Each CLI invocation starts a new scene.

```sh
"$S" eval --strict --json plate.scalpta
"$S" lint --profile print plate.scalpta
"$S" eval --strict --out plate.glb,plate.stl --render plate.png --draw plate.svg plate.scalpta
"$S" inspect --unit mm --json plate.glb
```

- Read `ok`, `boolean_approximate`, `warnings`, `parts`, and `sections`.
  For this model expect one component, `size` ≈ `[60,30,4]`, genus 2, three
  section loops, `watertight: true`, and zero boundary and non-manifold edges.
  Small round-trip differences are normal for floating-point formats.
- For assemblies, check part count and relative positions after export. Use
  `lint --profile mechanical` for contact and clearance feedback. Lint and
  watertightness alone cannot establish manufacturability.
- For a separate preview use `"$S" render --view iso --size 768 --aa --out preview.png plate.scalpta`.
  For a drawing use `"$S" draw --out blueprint.svg plate.scalpta`. Inspect the
  result for orientation, clipping, and missing parts when visual tools are available.
- Keep default durable writes for deliverables. `--fast-write` on `eval`,
  `render`, `draw`, or `convert` skips disk sync for disposable outputs.

## Inspect or convert existing files

Use `inspect` on meshes and `eval` on scripts. STL has no unit metadata:
confirm the source unit before converting. GLB stores coordinates in meters.
For an STL known to use millimeters:

```sh
"$S" inspect --unit mm --json plate.stl
"$S" convert plate.stl --from-unit mm --to-unit mm -o converted.glb
"$S" inspect --unit mm --json converted.glb
```

Compare sizes in the same units, check orientation and topology, and retain
the original. Only use `--repair` or `--merge` when intended. STEP is an export
target; do not assume STEP import or an editable CAD feature history.

## Recover from errors

Read stderr and check the exit status: 1 for script, I/O, or export errors;
2 for CLI usage; 3 for strict geometry or assertion failures. Isolate the first
failing operation by evaluating progressively longer prefixes. Check unit,
radius, placement, tool depth, and segment counts. For flat plates, try a 2D
profile with holes before extrusion. `--no-strict` is for diagnosis only:
report approximate or invalid results and rerun strict validation before
claiming success. Verify fresh files exist after each successful export.

## MCP workflow

When configuring a client, use the absolute executable path with arguments
`["mcp","--root","/absolute/project/path"]` over stdio. Restrict writes to
the intended project. Check the server's advertised schemas. In one session:

1. `inspect` with `{"topic":"patterns"}` for syntax, or `{"part":"plate"}` for an existing part.
2. `tx` with `{"action":"checkpoint","tag":"before-edit"}` before edits.
3. `eval` with `{"code":"units(\"mm\")\nplate = box(60,30,4)","strict":true}`.
   Substitute the actual model. Check `isError` and the returned geometry.
4. `inspect` with `{"lint":true,"profile":"print"}`. Use `tx` with
   `{"action":"rollback","tag":"before-edit"}` to revert an unwanted edit.
5. `export` with `{"part":"plate","path":"/absolute/project/path/plate.glb"}`.
   Replace the placeholder with the actual absolute path under `--root`.
   For all parts set `scene` to `true`, omit `part`, and use `paths` for
   multiple absolute output paths.
   Save the source separately so another session can reproduce the result.

Return the source and output paths, verified dimensions and units, and any
unresolved warnings. Distinguish measured results from assumptions.
