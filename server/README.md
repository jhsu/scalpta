# Scalpta HTTP server

Optional zero-dependency Bun TypeScript server exposing the Sculta HTTP API
(`sculta-server`) on top of the local Scalpta CLI.

It is self-contained in `server/`; nothing in the core CLI or package depends
on it. Each request runs `scalpta` as a fresh, isolated subprocess. No state is
kept between requests, and no persistent service is started by the code or
tests.

## Requirements

- Bun 1.x (tested with Bun 1.5)
- A local `scalpta` binary built from this checkout that supports
  `--no-fs` and `--fs-root` (implemented in `main.blood`).

## Run

```sh
# From the repository root; uses ./scalpta by default.
bun server/main.ts --bind 127.0.0.1:8080 --workers 4

# Or from server/
cd server && bun run start
```

The default bind is loopback (`127.0.0.1:8080`). Binding a non-loopback
address is an explicit opt-in via `--bind` (put a TLS-terminating reverse
proxy in front if exposing it beyond loopback).

### Options and environment

| Flag | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `--bind`, `-b` | `SCULTA_BIND`, `SCALPTA_BIND` | `127.0.0.1:8080` | TCP `host:port`; port `0` picks a free port. |
| `--workers`, `-w` | `SCULTA_WORKERS`, `SCALPTA_WORKERS` | `min(8, CPUs)` | Concurrent CLI job slots, clamped `1..64`. |
| `--bin` | `SCALPTA_BIN` | `../scalpta` (relative to `server/`) | Scalpta CLI executable. |
| `--timeout-ms` | `SCULTA_TIMEOUT_MS`, `SCALPTA_TIMEOUT_MS` | `15000` | Per-request subprocess deadline in milliseconds. |
| `-h`, `--help` | | | Print usage. |

The server logs its actual listening URL to stderr.

## API

Compatible with Sculta's opt-in HTTP server routes, request fields, response
headers, and status codes:

| Route | Request | Response |
| --- | --- | --- |
| `GET /health` | — | `200` JSON `{"status":"ok","version":"0.2.0","workers":N}` |
| `GET /spec` | optional `dialect=compact`, `gbnf=1`, or `topic=NAME` | `200` `text/plain` Scalpta spec/topic/grammar; `400` JSON for an unknown topic |
| `POST /v1/eval` | JSON `{ code, strict?, dialect?, format?, size?, part?, unit?, assets? }` | `json` (default), `text`, or binary `glb/gltf/obj/stl/3mf/ply/off/step/stp/usda/dxf/svg/png` |
| `POST /v1/process` | JSON `{ asset_base64, input_format?, output_format?, size?, yup?, scale?, center_z0?, decimate?, target_faces?, unit? }` | Binary mesh/render plus `X-Sculta-*` headers |

`format=json` returns `ok`, `boolean_approximate`, `elapsed_ms`, `text`,
`parts`, `diff`, and `warnings`. Binary responses include:

- `X-Sculta-Exec-Ms`, `X-Sculta-Watertight`, `X-Sculta-NonManifold`,
  `X-Sculta-Verts`, and `X-Sculta-Faces`.
- Sculta error status conventions: `400` bad request/unsupported export
  format, `422` script/import/strict-invariant/shifted-boolean failure,
  `413` oversized body, `501` chunked body, `503` saturated queue,
  `504` execution timeout.

Example:

```sh
curl -sS http://127.0.0.1:8080/v1/eval \
  -H 'Content-Type: application/json' \
  -d '{"code":"p = box(1, 2, 3) | decimate(ratio=0.5)","format":"glb"}' \
  -o part.glb
```

## Untrusted-script isolation

- Scripts never get a caller-controlled host path.
- Without `assets`, the CLI runs with `--no-fs`, so `load()`, `include()`,
  and all filesystem imports are rejected.
- With `assets`, each request gets a fresh private `0700` temporary
  directory. Base64 assets are decoded and written there under validated
  relative keys (no absolute paths, drive letters, backslashes, `..`, or
  NUL), and the CLI runs with `--fs-root <that-directory>`. The directory is
  deleted after the request.
- `/v1/process` stages the single uploaded asset and generated script in the
  same private directory and runs with `--fs-root`, never with a host root.
- Each subprocess receives a minimal environment, a private working directory,
  and explicit import limits (`--max-faces 200000`,
  `--max-import-bytes 33554432`).
- Subprocesses are killed on timeout; partial temp files are cleaned up.

## Limits

| Limit | Value | Behavior |
| --- | --- | --- |
| Request body | 16 MiB | `413`; `Content-Length` is required |
| Chunked request body | rejected | `501` |
| Headers | 64 unique headers; Bun parses line/request-header limits (20 KiB test line gets 431) | `431 Request Header Fields Too Large` |
| Script statements | 1024 approximate line-based guard | `422` (Scalpta already caps ranges/comprehensions) |
| Execution timeout | 15 s default | kills subprocess, `504` |
| Concurrency | `workers` active CLI jobs | extra requests queue; queue capacity `workers * 8`, then `503` + `Retry-After: 1` |
| Subprocess stdout/stderr | 64 MiB / 1 MiB | oversized output killed, `502` |
| Uploaded assets | 128 per request, 32 MiB/import | `400` / import failure |
| Render size | capped at 2048 | CLI also clamps to 64..2048 |

## Tests

```sh
# Uses ./scalpta by default; override with SCALPTA_BIN=/path/to/scalpta.
cd server && bun test
# or from the repository root:
bun test server/main.test.ts
```

Tests start an ephemeral loopback server on port `0`, exercise the API,
isolation, and limits, and stop it in `finally` blocks.

## Limitations and differences from Sculta's Rust server

- Scalpta has no `in-process` engine API exposed to TypeScript; every eval or
  process request spawns the local CLI. This is isolated and simple, but has
  process-startup cost per request.
- `/v1/process` is implemented by generating a small Scalpta script
  (`load`, optional `scale`, torso `align`, optional `decimate`) and running
  `scalpta eval`. `target_faces` is converted to a decimation ratio after an
  import probe; Scalpta's decimator clamps ratios to `0.05..1`, so very small
  absolute targets may stop above the requested face count.
- `text` in JSON eval responses is reconstructed from Scalpta's JSON
  observation rather than returned by a second CLI run; values match Scalpta's
  text layout for normal geometry.
- `/spec?topic=limits` is served by the Bun wrapper because the current Scalpta
  CLI does not expose a `limits` spec topic. Other specs/topics are proxied to
  `scalpta spec`.
- The statement guard is an approximate line count (non-empty, non-comment,
  non-continuation lines), not a parser-level statement count.
- No TLS termination, HTTP/2, authentication, or persistent scene/journal
  support is implemented; use a reverse proxy and rate limiting if exposed
  beyond loopback.
