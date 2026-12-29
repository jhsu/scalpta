"""Typed, immutable Python CAD API for Scalpta.

Compiles composable Python shape trees into Scalpta-Pipe and evaluates them via
the native `scalpta` CLI or a Scalpta/Sculta-compatible HTTP server. Zero
external Python dependencies.

Example:
    from scalpta_api import box, cylinder

    plate = box(40, 30, 6, unit="mm")
    for i, x in enumerate((-12, 12)):
        plate = plate.cut(
            cylinder(radius=3, height=10).translated(x, 0, 0),
            label=f"bore_{i}",
        )
    bores = plate.bores(axis="z")
    assert len(bores) == 2
    plate.export_step("plate.step")

HTTP transport:
    plate = box(40, 30, 6, unit="mm", http_url="http://127.0.0.1:8080")
    # or set SCALPTA_HTTP_URL in the environment before evaluating.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence


class ScalptaOperationError(RuntimeError):
    """Raised when a Scalpta evaluation fails, identifying the failing operation label."""

    def __init__(self, message: str, *, operation: str | None = None, script: str = "") -> None:
        super().__init__(message)
        self.operation = operation
        self.script = script


# Compatibility alias for code migrating from sculta_api.
ScultaOperationError = ScalptaOperationError


@dataclass(frozen=True)
class Bore:
    """Cylindrical bore or boss detected on a Shape."""

    kind: str
    radius: float
    diameter: float
    axis: tuple[float, float, float]
    center: tuple[float, float, float]


@dataclass(frozen=True)
class PartStats:
    """Geometric invariants reported for an evaluated part."""

    volume: float
    watertight: bool
    non_manifold_edges: int
    boundary_edges: int
    genus: int
    verts: int
    faces: int
    bbox_min: tuple[float, float, float]
    bbox_max: tuple[float, float, float]
    size: tuple[float, float, float]


def _fmt(v: float) -> str:
    return f"{float(v):.12g}"


def _find_scalpta_bin(explicit: str | os.PathLike[str] | None = None) -> str:
    if explicit is not None:
        return str(explicit)
    for env_name in ("SCALPTA_BIN", "SCULTA_BIN"):
        if env := os.environ.get(env_name):
            return env
    # Prefer the checkout binary when running from a source tree.
    repo_root = Path(__file__).resolve().parents[2]
    for cand in (repo_root / "scalpta", repo_root / "scalpta.exe"):
        if cand.is_file():
            return str(cand)
    if found := shutil.which("scalpta"):
        return found
    repo_rels = ("target/release/scalpta", "target/debug/scalpta")
    for rel in repo_rels:
        cand = repo_root / rel
        if cand.is_file():
            return str(cand)
    raise FileNotFoundError(
        "Could not locate a `scalpta` binary. Build or install Scalpta, "
        "place ./scalpta in the repository root, or set SCALPTA_BIN."
    )


def _transport(
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> tuple[str, str]:
    if http_url:
        return "http", str(http_url).rstrip("/")
    if bin_path is not None:
        return "cli", _find_scalpta_bin(bin_path)
    for env_name in ("SCALPTA_HTTP_URL", "SCULTA_HTTP_URL"):
        if env := os.environ.get(env_name):
            if env.strip():
                return "http", env.strip().rstrip("/")
    return "cli", _find_scalpta_bin(None)


def _normalize_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Normalize Scalpta's parts list into the name-keyed map used by sculta_api."""
    parts = payload.get("parts")
    if isinstance(parts, list):
        payload["parts"] = {
            str(p.get("name")): p
            for p in parts
            if isinstance(p, dict) and "name" in p
        }
    return payload


def _http_post(url: str, body: dict[str, Any]) -> tuple[int, bytes]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return int(resp.status), resp.read()
    except urllib.error.HTTPError as exc:
        try:
            return int(exc.code), exc.read()
        finally:
            exc.close()
    except OSError as exc:
        return 0, str(exc).encode("utf-8")


def _http_error_message(status: int, body: bytes) -> str:
    text = body.decode("utf-8", errors="replace").strip()
    try:
        obj = json.loads(text)
        if isinstance(obj, dict) and obj.get("error"):
            return str(obj["error"])
    except (json.JSONDecodeError, ValueError):
        pass
    return text or f"HTTP {status}"


def _http_eval_json(
    base_url: str, script: str, *, strict: bool
) -> tuple[bool, dict[str, Any] | str]:
    status, body = _http_post(
        f"{base_url}/v1/eval",
        {"code": script, "strict": strict, "format": "json"},
    )
    if status != 200:
        return False, _http_error_message(status, body)
    try:
        payload = json.loads(body.decode("utf-8", errors="replace"))
    except (json.JSONDecodeError, ValueError):
        return False, body.decode("utf-8", errors="replace").strip() or "invalid JSON response"
    if not isinstance(payload, dict):
        return False, "invalid JSON response"
    if not payload.get("ok", False):
        return False, str(payload.get("error") or "evaluation failed")
    return True, _normalize_payload(payload)


def _http_binary(
    base_url: str, script: str, *, strict: bool, fmt: str
) -> tuple[bool, bytes | str]:
    status, body = _http_post(
        f"{base_url}/v1/eval",
        {"code": script, "strict": strict, "format": fmt},
    )
    if status != 200:
        return False, _http_error_message(status, body)
    return True, body


def _invoke(
    kind: str,
    target: str,
    script: str,
    *,
    strict: bool,
    scene: bool,
    out: str | os.PathLike[str] | None,
    render: str | os.PathLike[str] | None,
    no_fs: bool,
    fs_root: str | os.PathLike[str] | None,
) -> tuple[bool, Any]:
    if kind == "http":
        if scene:
            return (
                False,
                "scene export is not supported by the HTTP /v1/eval endpoint; use CLI transport",
            )
        if no_fs or fs_root is not None:
            return (
                False,
                "--no-fs/--fs-root apply to CLI scripts; use uploaded HTTP assets or CLI transport",
            )
        ok, payload = _http_eval_json(target, script, strict=strict)
        if not ok:
            return False, payload
        outputs: list[tuple[Path, str]] = []
        if out is not None:
            path = Path(out)
            fmt = path.suffix.lstrip(".").lower() or "glb"
            outputs.append((path, fmt))
        if render is not None:
            path = Path(render)
            fmt = path.suffix.lstrip(".").lower() or "png"
            outputs.append((path, fmt))
        for path, fmt in outputs:
            ok, data = _http_binary(target, script, strict=strict, fmt=fmt)
            if not ok:
                return False, data
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data if isinstance(data, bytes) else str(data).encode("utf-8"))
        return True, payload

    cmd = [target, "eval", "--json", "--strict" if strict else "--no-strict"]
    if scene:
        cmd.append("--scene")
    if out is not None:
        cmd.extend(["--out", str(out)])
    if render is not None:
        cmd.extend(["--render", str(render)])
    if no_fs:
        cmd.append("--no-fs")
    if fs_root is not None:
        cmd.extend(["--fs-root", str(fs_root)])
    cmd.append("-")
    proc = subprocess.run(
        cmd,
        input=script.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    stdout = proc.stdout.decode("utf-8", errors="replace").strip()
    stderr = proc.stderr.decode("utf-8", errors="replace").strip()
    payload: dict[str, Any] = {}
    if stdout:
        try:
            payload = json.loads(stdout)
        except json.JSONDecodeError:
            payload = {"ok": False, "error": stdout}
    if proc.returncode != 0 or not payload.get("ok", False):
        raw_err = str(payload.get("error") or stderr or stdout or f"exit {proc.returncode}")
        return False, raw_err
    return True, _normalize_payload(payload)


def _locate_op(
    kind: str,
    target: str,
    script: str,
    op_labels: Sequence[tuple[int, str]],
    *,
    no_fs: bool,
    fs_root: str | os.PathLike[str] | None,
) -> str:
    lines = script.splitlines()
    for ln, lbl in sorted(op_labels, key=lambda item: item[0]):
        prefix = "\n".join(lines[:ln]) + "\n"
        ok, _ = _invoke(
            kind,
            target,
            prefix,
            strict=False,
            scene=False,
            out=None,
            render=None,
            no_fs=no_fs,
            fs_root=fs_root,
        )
        if not ok:
            return lbl
    return op_labels[-1][1]


def _run_scalpta(
    script: str,
    *,
    strict: bool = True,
    scene: bool = False,
    out: str | os.PathLike[str] | None = None,
    render: str | os.PathLike[str] | None = None,
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
    op_labels: Sequence[tuple[int, str]] = (),
    no_fs: bool = False,
    fs_root: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    kind, target = _transport(bin_path, http_url)
    ok, res = _invoke(
        kind,
        target,
        script,
        strict=strict,
        scene=scene,
        out=out,
        render=render,
        no_fs=no_fs,
        fs_root=fs_root,
    )
    if not ok:
        raw_err = str(res)
        failing_op: str | None = None
        if op_labels:
            m = re.search(r"line\s+(\d+)", raw_err)
            if m:
                err_line = int(m.group(1))
                for ln, lbl in op_labels:
                    if ln <= err_line:
                        failing_op = lbl
            elif len(op_labels) > 1:
                failing_op = _locate_op(
                    kind, target, script, op_labels, no_fs=no_fs, fs_root=fs_root
                )
            else:
                failing_op = op_labels[-1][1]
        prefix = f"operation '{failing_op}' failed: " if failing_op else ""
        raise ScalptaOperationError(
            f"{prefix}{raw_err}", operation=failing_op, script=script
        )
    return res


def _parse_obj(text: str) -> tuple[list[tuple[float, float, float]], list[list[int]]]:
    verts: list[tuple[float, float, float]] = []
    faces: list[list[int]] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        tag = parts[0]
        if tag == "v" and len(parts) >= 4:
            verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
        elif tag == "f" and len(parts) >= 4:
            face: list[int] = []
            for tok in parts[1:]:
                idx_s = tok.split("/")[0]
                if not idx_s:
                    continue
                idx = int(idx_s)
                if idx < 0:
                    idx = len(verts) + idx
                else:
                    idx -= 1
                face.append(idx)
            if len(face) >= 3:
                faces.append(face)
    return verts, faces


def _obj_bytes(
    script: str,
    labels: Sequence[tuple[int, str]],
    *,
    strict: bool,
    bin_path: str | os.PathLike[str] | None,
    http_url: str | None,
) -> bytes:
    with tempfile.TemporaryDirectory(prefix="scalpta_") as tmp:
        path = Path(tmp) / "part.obj"
        _run_scalpta(
            script,
            strict=strict,
            out=path,
            bin_path=bin_path,
            http_url=http_url,
            op_labels=labels,
        )
        return path.read_bytes()


# --- small vector helpers for mesh feature detection / convex hull ---

Vec3 = tuple[float, float, float]


def _sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _scale(a: Vec3, s: float) -> Vec3:
    return (a[0] * s, a[1] * s, a[2] * s)


def _dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _length(a: Vec3) -> float:
    return math.sqrt(_dot(a, a))


def _normalize(a: Vec3) -> Vec3 | None:
    n = _length(a)
    if n <= 1e-15:
        return None
    return _scale(a, 1.0 / n)


def _parse_axis(tok: str) -> tuple[float, float, float]:
    named = {
        "+x": (1.0, 0.0, 0.0),
        "x": (1.0, 0.0, 0.0),
        "-x": (-1.0, 0.0, 0.0),
        "+y": (0.0, 1.0, 0.0),
        "y": (0.0, 1.0, 0.0),
        "-y": (0.0, -1.0, 0.0),
        "+z": (0.0, 0.0, 1.0),
        "z": (0.0, 0.0, 1.0),
        "-z": (0.0, 0.0, -1.0),
    }
    if tok.lower() in named:
        return named[tok.lower()]
    return _parse_vec3(tok.strip("[]()"))


def _parse_vec3(csv_str: str) -> tuple[float, float, float]:
    parts = [float(p.strip()) for p in csv_str.split(",")]
    return (parts[0], parts[1], parts[2])


def _axis_matches(axis_vec: tuple[float, float, float], axis: str | None) -> bool:
    if axis is None:
        return True
    target = {
        "x": (1.0, 0.0, 0.0),
        "y": (0.0, 1.0, 0.0),
        "z": (0.0, 0.0, 1.0),
    }.get(axis.lower().lstrip("+-"))
    if target is None:
        raise ValueError(f"unknown axis '{axis}' (expected 'x', 'y', or 'z')")
    return abs(_dot(axis_vec, target)) > 0.98


def _canonical_axis(axis: Vec3) -> Vec3:
    ax, ay, az = abs(axis[0]), abs(axis[1]), abs(axis[2])
    if az >= ay and az >= ax:
        sign = 1.0 if axis[2] >= 0.0 else -1.0
    elif ay >= ax:
        sign = 1.0 if axis[1] >= 0.0 else -1.0
    else:
        sign = 1.0 if axis[0] >= 0.0 else -1.0
    return _scale(axis, sign)


def _solve3(m: list[list[float]], b: list[float]) -> tuple[float, float, float] | None:
    a = [row[:] + [b[i]] for i, row in enumerate(m)]
    for col in range(3):
        pivot = max(range(col, 3), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-14:
            return None
        a[col], a[pivot] = a[pivot], a[col]
        div = a[col][col]
        for j in range(col, 4):
            a[col][j] /= div
        for r in range(3):
            if r == col:
                continue
            factor = a[r][col]
            for j in range(col, 4):
                a[r][j] -= factor * a[col][j]
    return (a[0][3], a[1][3], a[2][3])


def _circle_fit(points: list[tuple[float, float]]) -> tuple[float, float, float] | None:
    n = len(points)
    if n < 3:
        return None
    sx = sum(p[0] for p in points)
    sy = sum(p[1] for p in points)
    sxx = sum(p[0] * p[0] for p in points)
    sxy = sum(p[0] * p[1] for p in points)
    syy = sum(p[1] * p[1] for p in points)
    r2 = [p[0] * p[0] + p[1] * p[1] for p in points]
    sr2 = sum(r2)
    sx3 = sum(p[0] * v for p, v in zip(points, r2))
    sy3 = sum(p[1] * v for p, v in zip(points, r2))
    sol = _solve3([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, float(n)]], [sx3, sy3, sr2])
    if sol is None:
        return None
    a, b, c = sol
    cx, cy = a * 0.5, b * 0.5
    rad2 = c + cx * cx + cy * cy
    if rad2 < 0.0:
        return None
    return cx, cy, math.sqrt(rad2)


def _detect_cylinders(
    verts: list[Vec3], faces: list[list[int]], *, want_kind: str | None = "bore"
) -> list[Bore]:
    if not verts or not faces:
        return []
    xs = [p[0] for p in verts]
    ys = [p[1] for p in verts]
    zs = [p[2] for p in verts]
    diag = _length((max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)))
    if diag <= 0.0:
        return []

    records: list[dict[str, Any]] = []
    for face in faces:
        pts = [verts[i] for i in face if 0 <= i < len(verts)]
        if len(pts) < 3:
            continue
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        cz = sum(p[2] for p in pts) / len(pts)
        nx = ny = nz = 0.0
        for i, a in enumerate(pts):
            b = pts[(i + 1) % len(pts)]
            nx += (a[1] - b[1]) * (a[2] + b[2])
            ny += (a[2] - b[2]) * (a[0] + b[0])
            nz += (a[0] - b[0]) * (a[1] + b[1])
        n = _normalize((nx, ny, nz))
        if n is None:
            continue
        records.append(
            {
                "ids": face,
                "pts": pts,
                "centroid": (cx, cy, cz),
                "normal": n,
                "area": 0.5 * _length((nx, ny, nz)),
            }
        )
    nf = len(records)
    if nf < 3:
        return []

    parent = list(range(nf))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    edge_map: dict[tuple[int, int], int] = {}
    for fi, rec in enumerate(records):
        ids = rec["ids"]
        for i in range(len(ids)):
            e = (min(ids[i], ids[(i + 1) % len(ids)]), max(ids[i], ids[(i + 1) % len(ids)]))
            other = edge_map.get(e)
            if other is None:
                edge_map[e] = fi
            elif _dot(records[other]["normal"], rec["normal"]) > 0.3:
                union(fi, other)

    groups: dict[int, list[int]] = {}
    for fi in range(nf):
        groups.setdefault(find(fi), []).append(fi)

    found: list[tuple[Bore, tuple[float, float, float]]] = []
    for members in groups.values():
        if len(members) < 3:
            continue
        normals = [records[i]["normal"] for i in members]
        n0 = normals[0]
        n1 = min(normals[1:], key=lambda n: abs(_dot(n0, n)))
        if abs(_dot(n0, n1)) > 0.8:
            continue
        axis_raw = _normalize(_cross(n0, n1))
        if axis_raw is None:
            continue
        if any(abs(_dot(n, axis_raw)) > 0.08 for n in normals):
            continue
        axis = _canonical_axis(axis_raw)

        ref = (0.0, 0.0, 1.0) if abs(axis[2]) < 0.9 else (1.0, 0.0, 0.0)
        u = _normalize(_cross(ref, axis))
        if u is None:
            continue
        v = _cross(axis, u)
        ids = {vid for i in members for vid in records[i]["ids"] if 0 <= vid < len(verts)}
        if len(ids) < 6:
            continue
        pts = [verts[i] for i in ids]
        pts2 = [(_dot(p, u), _dot(p, v)) for p in pts]
        ts = [_dot(p, axis) for p in pts]
        height = max(ts) - min(ts)
        if height <= 1e-5 * diag:
            continue
        fit = _circle_fit(pts2)
        if fit is None:
            continue
        cx2, cy2, radius = fit
        if not math.isfinite(radius) or radius <= 1e-5 * diag or radius > 100.0 * diag:
            continue
        max_tol = max(0.04 * radius, 1e-4 * diag)
        if any(abs(math.hypot(x - cx2, y - cy2) - radius) > max_tol for x, y in pts2):
            continue

        t_mid = 0.5 * (max(ts) + min(ts))
        center = _add(_add(_scale(u, cx2), _scale(v, cy2)), _scale(axis, t_mid))
        radial_sign = 0.0
        for i in members:
            rec = records[i]
            radial = _sub(rec["centroid"], center)
            radial = _sub(radial, _scale(axis, _dot(radial, axis)))
            radial_sign += rec["area"] * _dot(radial, rec["normal"])
        kind = "bore" if radial_sign < 0.0 else "boss"
        if want_kind is not None and kind != want_kind:
            continue
        bore = Bore(
            kind=kind,
            radius=radius,
            diameter=2.0 * radius,
            axis=axis,
            center=center,
        )
        dup = False
        for other, _ in found:
            if (
                other.kind == bore.kind
                and abs(other.radius - bore.radius) <= 1e-4 * max(1.0, radius)
                and _length(_sub(other.center, bore.center)) <= 1e-3 * max(diag, 1.0)
                and abs(abs(_dot(other.axis, bore.axis)) - 1.0) <= 1e-4
            ):
                dup = True
                break
        if not dup:
            found.append((bore, center))

    found.sort(
        key=lambda item: (
            0 if item[0].kind == "bore" else 1,
            -item[0].radius,
            item[0].center[0],
            item[0].center[1],
            item[0].center[2],
        )
    )
    return [bore for bore, _ in found[:32]]


def _convex_hull_facets(
    points_in: list[Vec3],
) -> tuple[list[Vec3], list[list[int]]]:
    scale = max(
        max((abs(v) for p in points_in for v in p), default=1.0),
        1.0,
    )
    cell = scale * 1e-9
    seen: set[tuple[int, int, int]] = set()
    pts: list[Vec3] = []
    for p in points_in:
        key = (round(p[0] / cell), round(p[1] / cell), round(p[2] / cell))
        if key not in seen:
            seen.add(key)
            pts.append(p)
    if len(pts) < 4:
        raise ValueError("hull() requires non-coplanar 3D geometry")

    p0i = 0
    p1i = max(range(len(pts)), key=lambda i: _dot(_sub(pts[i], pts[p0i]), _sub(pts[i], pts[p0i])))
    line = _sub(pts[p1i], pts[p0i])
    p2i, best_area = -1, 0.0
    for i, p in enumerate(pts):
        area = _length(_cross(line, _sub(p, pts[p0i])))
        if area > best_area:
            best_area, p2i = area, i
    if best_area <= 1e-12 * scale * scale:
        raise ValueError("hull() requires non-coplanar 3D geometry")
    plane_n = _cross(line, _sub(pts[p2i], pts[p0i]))
    p3i, best_vol = -1, 0.0
    for i, p in enumerate(pts):
        vol = abs(_dot(plane_n, _sub(p, pts[p0i])))
        if vol > best_vol:
            best_vol, p3i = vol, i
    if best_vol <= 1e-12 * scale * scale * scale:
        raise ValueError("hull() requires non-coplanar 3D geometry")

    seed = [p0i, p1i, p2i, p3i]
    interior = _scale(
        (
            sum(pts[i][0] for i in seed),
            sum(pts[i][1] for i in seed),
            sum(pts[i][2] for i in seed),
        ),
        0.25,
    )
    eps = max(scale * scale * 1e-10, 1e-14)

    def oriented_face(tri: tuple[int, int, int]) -> tuple[int, int, int]:
        a, b, c = tri
        n = _cross(_sub(pts[b], pts[a]), _sub(pts[c], pts[a]))
        if _dot(n, _sub(interior, pts[a])) > 0.0:
            return (a, c, b)
        return tri

    faces: list[tuple[int, int, int]] = []
    seed_set = set(seed)
    for i in range(4):
        tri = tuple(seed[j] for j in range(4) if j != i)
        faces.append(oriented_face(tri))  # type: ignore[arg-type]

    for pi, p in enumerate(pts):
        if pi in seed_set:
            continue
        visible: list[tuple[int, int, int]] = []
        for face in faces:
            a, b, c = face
            n = _cross(_sub(pts[b], pts[a]), _sub(pts[c], pts[a]))
            if _dot(n, _sub(p, pts[a])) > eps:
                visible.append(face)
        if not visible:
            continue
        edge_count: dict[tuple[int, int], int] = {}
        for a, b, c in visible:
            for u, v in ((a, b), (b, c), (c, a)):
                e = (min(u, v), max(u, v))
                edge_count[e] = edge_count.get(e, 0) + 1
        visible_set = set(visible)
        new_faces: list[tuple[int, int, int]] = []
        for a, b, c in visible:
            for u, v in ((a, b), (b, c), (c, a)):
                if edge_count[(min(u, v), max(u, v))] != 1:
                    continue
                n = _cross(_sub(pts[v], pts[u]), _sub(p, pts[u]))
                if _length(n) <= eps:
                    continue
                new_faces.append(oriented_face((u, v, pi)))
        faces = [f for f in faces if f not in visible_set] + new_faces

    used = sorted({i for face in faces for i in face})
    remap = {old: new for new, old in enumerate(used)}
    out_pts = [pts[i] for i in used]
    out_faces = [[remap[i] for i in face] for face in faces]
    return out_pts, out_faces


def _facets_expr(pts: list[Vec3], faces: list[list[int]]) -> str:
    point_text = ", ".join(f"({_fmt(p[0])}, {_fmt(p[1])}, {_fmt(p[2])})" for p in pts)
    face_text = ", ".join("[" + ", ".join(str(i) for i in face) + "]" for face in faces)
    return f"facets([{point_text}], [{face_text}])"


def _shape_obj(shape: "Shape", *, strict: bool = True) -> tuple[list[Vec3], list[list[int]]]:
    script, labels = shape.to_pipe("shape")
    text = _obj_bytes(
        script,
        labels,
        strict=strict,
        bin_path=shape._bin_path,
        http_url=shape._http_url,
    ).decode("utf-8", errors="replace")
    return _parse_obj(text)


@dataclass(frozen=True)
class _Step:
    op: str
    expr: str
    label: str | None = None


class Shape:
    """Immutable composable 3D solid expression compiled to Scalpta-Pipe."""

    def __init__(
        self,
        expr: str,
        *,
        unit: str = "m",
        steps: tuple[_Step, ...] = (),
        bin_path: str | os.PathLike[str] | None = None,
        http_url: str | None = None,
    ) -> None:
        self._expr = expr
        self._unit = unit
        self._steps = steps
        self._bin_path = bin_path
        self._http_url = http_url

    @property
    def unit(self) -> str:
        return self._unit

    def _pipe(self, op_expr: str, op_name: str, label: str | None = None) -> "Shape":
        return Shape(
            f"({self._expr}) | {op_expr}",
            unit=self._unit,
            steps=self._steps + (_Step(op=op_name, expr=op_expr, label=label),),
            bin_path=self._bin_path,
            http_url=self._http_url,
        )

    def translated(self, x: float, y: float, z: float, *, label: str | None = None) -> "Shape":
        return self._pipe(f"move({_fmt(x)}, {_fmt(y)}, {_fmt(z)})", "move", label)

    def rotated(self, rx: float, ry: float, rz: float, *, label: str | None = None) -> "Shape":
        return self._pipe(f"rot({_fmt(rx)}, {_fmt(ry)}, {_fmt(rz)})", "rot", label)

    def scaled(
        self,
        sx: float,
        sy: float | None = None,
        sz: float | None = None,
        *,
        label: str | None = None,
    ) -> "Shape":
        sy_v = sx if sy is None else sy
        sz_v = sy_v if sz is None else sz
        return self._pipe(f"scale({_fmt(sx)}, {_fmt(sy_v)}, {_fmt(sz_v)})", "scale", label)

    def cut(self, other: "Shape", *, label: str | None = None) -> "Shape":
        return self._pipe(f"cut({other._expr})", "cut", label or f"cut#{len(self._steps)}")

    def add(self, other: "Shape", *, label: str | None = None) -> "Shape":
        return self._pipe(f"add({other._expr})", "add", label or f"add#{len(self._steps)}")

    def intersect(self, other: "Shape", *, label: str | None = None) -> "Shape":
        return self._pipe(
            f"intersect({other._expr})",
            "intersect",
            label or f"intersect#{len(self._steps)}",
        )

    def bevel(
        self, edges: str, width: float, segs: int = 1, *, label: str | None = None
    ) -> "Shape":
        return self._pipe(
            f'bevel("{edges}", {_fmt(width)}, segs={int(segs)})', "bevel", label
        )

    def shell(self, thickness: float, *, open_top: bool = True, label: str | None = None) -> "Shape":
        ot = "true" if open_top else "false"
        return self._pipe(f"shell({_fmt(thickness)}, open_top={ot})", "shell", label)

    def box_uv(self, scale: float = 1.0, *, label: str | None = None) -> "Shape":
        # Current Scalpta CLI exposes unwrap(); box_uv is not implemented there yet.
        return self._pipe("unwrap()", "box_uv", label)

    def material(
        self,
        name: str,
        *,
        color: tuple[float, float, float] | None = None,
        metallic: float = 0.0,
        roughness: float = 0.5,
        label: str | None = None,
    ) -> "Shape":
        args = [f'"{name}"']
        if color is not None:
            args.append(f"color=({_fmt(color[0])}, {_fmt(color[1])}, {_fmt(color[2])})")
        args.append(f"metallic={_fmt(metallic)}")
        args.append(f"roughness={_fmt(roughness)}")
        return self._pipe(f"mat({', '.join(args)})", "mat", label)

    def to_pipe(
        self, name: str = "part", *, include_units: bool = True
    ) -> tuple[str, list[tuple[int, str]]]:
        """Compile into step-by-step Pipe statements so failing ops identify their exact step."""
        lines: list[str] = []
        labels: list[tuple[int, str]] = []
        if include_units:
            lines.append(f'units("{self._unit}")')
        if not self._steps:
            lines.append(f"{name} = {self._expr}")
            labels.append((len(lines), name))
            return "\n".join(lines) + "\n", labels

        base_expr = self._expr
        for step in reversed(self._steps):
            suffix = f") | {step.expr}"
            if base_expr.startswith("(") and base_expr.endswith(suffix):
                base_expr = base_expr[1 : -len(suffix)]
        lines.append(f"{name} = {base_expr}")
        labels.append((len(lines), f"{name}:base"))
        for idx, step in enumerate(self._steps):
            lines.append(f"{name} = {name} | {step.expr}")
            labels.append((len(lines), step.label or f"{step.op}#{idx}"))
        return "\n".join(lines) + "\n", labels

    def inspect(self, *, strict: bool = True) -> PartStats:
        script, labels = self.to_pipe("part")
        res = _run_scalpta(
            script,
            strict=strict,
            bin_path=self._bin_path,
            http_url=self._http_url,
            op_labels=labels,
        )
        return _stats_from(res, "part")

    def volume(self, *, strict: bool = True) -> float:
        return self.inspect(strict=strict).volume

    def bores(self, *, axis: str | None = None, strict: bool = True) -> list[Bore]:
        script, labels = self.to_pipe("part")
        text = _obj_bytes(
            script,
            labels,
            strict=strict,
            bin_path=self._bin_path,
            http_url=self._http_url,
        ).decode("utf-8", errors="replace")
        verts, faces = _parse_obj(text)
        found = _detect_cylinders(verts, faces, want_kind="bore")
        if axis is None:
            return found
        # Validate axis even when there are no bores.
        _axis_matches((1.0, 0.0, 0.0), axis)
        return [b for b in found if _axis_matches(b.axis, axis)]

    def export(self, path: str | os.PathLike[str], *, strict: bool = True) -> PartStats:
        script, labels = self.to_pipe("part")
        res = _run_scalpta(
            script,
            strict=strict,
            out=path,
            bin_path=self._bin_path,
            http_url=self._http_url,
            op_labels=labels,
        )
        return _stats_from(res, "part")

    def export_step(self, path: str | os.PathLike[str], *, strict: bool = True) -> PartStats:
        return self.export(path, strict=strict)

    def export_glb(self, path: str | os.PathLike[str], *, strict: bool = True) -> PartStats:
        return self.export(path, strict=strict)

    def export_stl(self, path: str | os.PathLike[str], *, strict: bool = True) -> PartStats:
        return self.export(path, strict=strict)

    def render_png(self, path: str | os.PathLike[str], *, strict: bool = True) -> PartStats:
        script, labels = self.to_pipe("part")
        res = _run_scalpta(
            script,
            strict=strict,
            render=path,
            bin_path=self._bin_path,
            http_url=self._http_url,
            op_labels=labels,
        )
        return _stats_from(res, "part")


def _stats_from(payload: dict[str, Any], name: str) -> PartStats:
    parts = payload.get("parts")
    if isinstance(parts, list):
        payload = _normalize_payload(payload)
        parts = payload.get("parts")
    p = parts.get(name) if isinstance(parts, dict) else None
    if p is None:
        raise ScalptaOperationError(f"part '{name}' was not present in the evaluation result")
    return PartStats(
        volume=float(p["volume"]),
        watertight=bool(p["watertight"]),
        non_manifold_edges=int(p["non_manifold_edges"]),
        boundary_edges=int(p["boundary_edges"]),
        genus=int(p["genus"]),
        verts=int(p["verts"]),
        faces=int(p["faces"]),
        bbox_min=tuple(float(v) for v in p["bbox_min"]),  # type: ignore[arg-type]
        bbox_max=tuple(float(v) for v in p["bbox_max"]),  # type: ignore[arg-type]
        size=tuple(float(v) for v in p["size"]),  # type: ignore[arg-type]
    )


class Assembly:
    """Named multi-part assembly exported cleanly with `--scene` (CLI transport)."""

    def __init__(
        self,
        *,
        unit: str = "m",
        bin_path: str | os.PathLike[str] | None = None,
        http_url: str | None = None,
    ) -> None:
        self._unit = unit
        self._bin_path = bin_path
        self._http_url = http_url
        self._parts: list[tuple[str, Shape]] = []

    def add(self, name: str, shape: Shape) -> "Assembly":
        self._parts.append((name, shape))
        return self

    def to_pipe(self) -> tuple[str, list[tuple[int, str]]]:
        lines = [f'units("{self._unit}")']
        labels: list[tuple[int, str]] = []
        for name, shape in self._parts:
            sub_script, sub_labels = shape.to_pipe(name, include_units=False)
            base_ln = len(lines)
            for ln in sub_script.strip().splitlines():
                lines.append(ln)
            for sln, slbl in sub_labels:
                labels.append((base_ln + sln, f"{name}.{slbl}"))
        return "\n".join(lines) + "\n", labels

    def export(self, path: str | os.PathLike[str], *, strict: bool = True) -> dict[str, Any]:
        script, labels = self.to_pipe()
        if _transport(self._bin_path, self._http_url)[0] == "http":
            raise ScalptaOperationError(
                "operation 'assembly.export' failed: scene export is not supported by the "
                "Scalpta HTTP /v1/eval endpoint; use CLI transport",
                operation="assembly.export",
                script=script,
            )
        return _run_scalpta(
            script,
            strict=strict,
            scene=True,
            out=path,
            bin_path=self._bin_path,
            http_url=self._http_url,
            op_labels=labels,
        )


def box(
    sx: float,
    sy: float,
    sz: float,
    *,
    unit: str = "m",
    z0: float | None = None,
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> Shape:
    extra = f", z0={_fmt(z0)}" if z0 is not None else ""
    return Shape(
        f"box({_fmt(sx)}, {_fmt(sy)}, {_fmt(sz)}{extra})",
        unit=unit,
        bin_path=bin_path,
        http_url=http_url,
    )


def cylinder(
    radius: float,
    height: float,
    *,
    segs: int = 32,
    axis: str = "z",
    unit: str = "m",
    z0: float | None = None,
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> Shape:
    extra = f", z0={_fmt(z0)}" if z0 is not None else ""
    return Shape(
        f"cyl({_fmt(radius)}, {_fmt(height)}, segs={int(segs)}, axis={axis}{extra})",
        unit=unit,
        bin_path=bin_path,
        http_url=http_url,
    )


def sphere(
    radius: float,
    *,
    segs: int = 32,
    unit: str = "m",
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> Shape:
    return Shape(
        f"sphere({_fmt(radius)}, segs={int(segs)})",
        unit=unit,
        bin_path=bin_path,
        http_url=http_url,
    )


def merge(
    *shapes: Shape,
    unit: str | None = None,
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> Shape:
    if not shapes:
        raise ValueError("merge() requires at least one Shape")
    u = unit or shapes[0].unit
    bp = bin_path if bin_path is not None else shapes[0]._bin_path
    hu = http_url if http_url is not None else shapes[0]._http_url
    if len(shapes) == 1 and unit is None and bin_path is None and http_url is None:
        return shapes[0]
    pts: list[Vec3] = []
    faces: list[list[int]] = []
    for shape in shapes:
        v, f = _shape_obj(shape)
        base = len(pts)
        pts.extend(v)
        faces.extend([[base + idx for idx in face] for face in f])
    return Shape(_facets_expr(pts, faces), unit=u, bin_path=bp, http_url=hu)


def hull(
    *shapes: Shape,
    unit: str | None = None,
    bin_path: str | os.PathLike[str] | None = None,
    http_url: str | None = None,
) -> Shape:
    if not shapes:
        raise ValueError("hull() requires at least one Shape")
    u = unit or shapes[0].unit
    bp = bin_path if bin_path is not None else shapes[0]._bin_path
    hu = http_url if http_url is not None else shapes[0]._http_url
    pts: list[Vec3] = []
    for shape in shapes:
        v, _ = _shape_obj(shape)
        pts.extend(v)
    hull_pts, hull_faces = _convex_hull_facets(pts)
    return Shape(_facets_expr(hull_pts, hull_faces), unit=u, bin_path=bp, http_url=hu)
