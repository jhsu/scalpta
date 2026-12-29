# Scalpta Python API

Zero-dependency typed Python CAD wrapper for Scalpta, mirroring the public API of
`sculta/python/sculta_api` at `7d8270e` and adding an HTTP transport for the
Scalpta HTTP server.

Requires Python 3.10+. No third-party Python packages are used.

## Setup

From this checkout:

```sh
PYTHONPATH=python python3 -c 'from scalpta_api import box; print(box(1, 1, 1).volume())'
# or install editable
python3 -m pip install -e python
```

Binary discovery order for CLI transport:

1. explicit `bin_path=`
2. `SCALPTA_BIN` (or legacy `SCULTA_BIN`)
3. checkout `./scalpta` next to the repository root
4. `scalpta` on `PATH`
5. `target/release/scalpta` or `target/debug/scalpta`

## Usage

```python
from scalpta_api import Assembly, box, cylinder

plate = box(40, 30, 6, unit="mm")
for i, x in enumerate((-12, 12)):
    plate = plate.cut(
        cylinder(radius=3, height=10).translated(x, 0, 0),
        label=f"bore_{i}",
    )

stats = plate.inspect()             # PartStats
assert stats.watertight and stats.genus == 2
assert len(plate.bores(axis="z")) == 2
plate.export_step("plate.step")     # also .glb / .stl via export_* or export()
plate.render_png("plate.png")

asm = Assembly(unit="mm").add("plate", plate).add(
    "pin", cylinder(2.5, 12, unit="mm")
)
asm.export("assembly.glb")
```

Public surface (same names and semantics as `sculta_api`):

- `ScalptaOperationError` (alias `ScultaOperationError`), `Bore`, `PartStats`
- `Shape`: `translated`, `rotated`, `scaled`, `cut`, `add`, `intersect`,
  `bevel`, `shell`, `box_uv`, `material`, `to_pipe`, `inspect`, `volume`,
  `bores`, `export`, `export_step`, `export_glb`, `export_stl`, `render_png`
- `Assembly`: `add`, `to_pipe`, `export`
- Primitives and combinators: `box`, `cylinder`, `sphere`, `hull`, `merge`
- `_run_scalpta` returns the CLI/server JSON payload with `parts` normalized from
  Scalpta's array into a name-keyed dict, matching the return shape of
  `_run_sculta` (for example `res["parts"]["plate"]["volume"]`).

### HTTP transport

Start the Bun wrapper server (see `server/main.ts`) or any compatible server
exposing `POST /v1/eval`:

```sh
bun server/main.ts --bin ./scalpta --bind 127.0.0.1:8080
```

Then pass `http_url=` to primitives/assemblies, or set `SCALPTA_HTTP_URL`
(legacy `SCULTA_HTTP_URL` is also accepted):

```python
from scalpta_api import box, cylinder

url = "http://127.0.0.1:8080"
plate = box(40, 30, 6, unit="mm", http_url=url)
plate = plate.cut(cylinder(radius=3, height=10, http_url=url).translated(-12, 0, 0))
print(plate.inspect().genus, plate.bores(axis="z"))
plate.export_step("plate.step")     # stats via format=json, bytes via format=step
```

Transport precedence: explicit `http_url` > explicit `bin_path` >
`SCALPTA_HTTP_URL` / `SCULTA_HTTP_URL` > CLI. Client-side limits and strict
errors are enforced by the server (16 MiB body, 1024 statements, no host
filesystem unless uploaded assets are used, 15 s default timeout; see
`server/main.ts`).

## Limitations and implementation notes

- `bores()` is implemented geometrically in Python from a temporary OBJ export
  of the evaluated mesh because Scalpta does not currently expose Sculta's
  `features(part)` cylinder facts. It detects smooth connected cylindrical
  sidewalls by circle fitting, classifies inward-facing surfaces as bores,
  sorts/filters like `sculta_api`, and returns at most 32 bores. Works over both
  CLI and HTTP. It does not provide Sculta's full geometry fact sheet
  (planar/symmetry/wall-thickness features).
- `box_uv()` lowers to Scalpta's `unwrap()` operator because the current
  Scalpta CLI has no `box_uv` pipe operator. The `scale` argument is accepted
  for API compatibility but not applied.
- `merge()` and `hull()` are evaluated eagerly by exporting input shapes to OBJ
  and emitting a `facets(...)` shape, because the current Scalpta CLI does not
  implement its `merge()` / `hull()` language functions. `merge()` concatenates
  geometry without a boolean union and drops materials/UVs; `hull()` triangulates
  a pure-Python 3D convex hull and may retain extra coplanar vertices. Both
  require a reachable CLI/server at call time. Inputs must be valid under strict
  evaluation when exported.
- CLI runtime operation errors often contain no source line number. The wrapper
  then locates the failing labeled step by replaying script prefixes with
  `--no-strict`; strict-only aggregate failures fall back to the last label.
- `Assembly.export()` requires CLI transport because the HTTP server's
  `/v1/eval` endpoint has no `--scene` / multi-part scene export option; it
  raises `ScalptaOperationError` when HTTP transport is selected. Individual
  shape export/render and `merge`/`hull`/bores work over HTTP.
- `no_fs` and `fs_root` flags are available on the low-level `_run_scalpta(...)`
  CLI path (`--no-fs`, `--fs-root`). They are rejected for HTTP, where the
  server controls filesystem access.

## Tests

```sh
PYTHONPATH=python python3 -m unittest discover -s python/tests -v
```

Tests use the existing `./scalpta` binary by default (override with
`SCALPTA_BIN`). HTTP tests start `server/main.ts` on an ephemeral port with
`bun` when available and are skipped otherwise.
