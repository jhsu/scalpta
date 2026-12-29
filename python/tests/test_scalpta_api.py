"""Parity, transport, and error-reporting tests for the Scalpta Python CAD API."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scalpta_api import (  # noqa: E402
    Assembly,
    ScalptaOperationError,
    _find_scalpta_bin,
    _run_scalpta,
    box,
    cylinder,
    hull,
    merge,
    sphere,
)


def _plate(**kwargs):
    plate = box(40, 30, 6, unit="mm", **kwargs)
    for idx, x in enumerate((-12, 12)):
        plate = plate.cut(
            cylinder(radius=3, height=10, **kwargs).translated(x, 0, 0),
            label=f"bore_{idx}",
        )
    return plate


class TestScalptaPythonApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.bin = _find_scalpta_bin()
        if not Path(cls.bin).is_file():
            raise unittest.SkipTest(f"scalpta binary not found at {cls.bin}")

    def test_plate_parity_bores_step_and_immutability(self) -> None:
        plate = box(40, 30, 6, unit="mm")
        for idx, x in enumerate((-12, 12)):
            plate = plate.cut(
                cylinder(radius=3, height=10).translated(x, 0, 0),
                label=f"cut_iter_{idx}",
            )

        stats = plate.inspect()
        self.assertTrue(stats.watertight)
        self.assertEqual(stats.non_manifold_edges, 0)
        self.assertEqual(stats.genus, 2)

        bores = plate.bores(axis="z")
        self.assertEqual(len(bores), 2)
        for b in bores:
            self.assertEqual(b.kind, "bore")
            self.assertAlmostEqual(b.diameter, 6.0, delta=0.05)
            self.assertAlmostEqual(b.axis[2], 1.0, delta=0.05)
        xs = sorted(b.center[0] for b in bores)
        self.assertAlmostEqual(xs[0], -12.0, delta=0.05)
        self.assertAlmostEqual(xs[1], 12.0, delta=0.05)
        self.assertEqual(plate.bores(axis="x"), [])

        raw_pipe = (
            'units("mm")\n'
            "plate = box(40, 30, 6)\n"
            "  | cut(cyl(3, 10, at=(-12, 0, 0)))\n"
            "  | cut(cyl(3, 10, at=(12, 0, 0)))\n"
        )
        raw_res = _run_scalpta(raw_pipe, strict=True, bin_path=self.bin)
        raw_vol = float(raw_res["parts"]["plate"]["volume"])
        self.assertAlmostEqual(stats.volume, raw_vol, delta=1e-3)

        with tempfile.TemporaryDirectory() as tmp:
            step_path = Path(tmp) / "plate.step"
            plate.export_step(step_path)
            step_text = step_path.read_text(encoding="utf-8")
            self.assertIn("MANIFOLD_SOLID_BREP", step_text)
            self.assertIn("MILLI", step_text)

            asm = Assembly(unit="mm", bin_path=self.bin).add("plate", plate).add(
                "pin", cylinder(2.5, 12, unit="mm")
            )
            glb_path = Path(tmp) / "asm.glb"
            asm_res = asm.export(glb_path)
            self.assertTrue(asm_res["ok"])
            self.assertIn("plate", asm_res["parts"])
            self.assertIn("pin", asm_res["parts"])
            self.assertGreater(glb_path.stat().st_size, 200)

        bad = plate.cut(box(100, 100, 100, unit="mm"), label="wipeout_iter_3")
        with self.assertRaises(ScalptaOperationError) as ctx:
            bad.inspect()
        self.assertEqual(ctx.exception.operation, "wipeout_iter_3")
        self.assertIn("wipeout_iter_3", str(ctx.exception))
        self.assertAlmostEqual(plate.volume(), raw_vol, delta=1e-3)

    def test_shape_ops_and_exports(self) -> None:
        base = box(20, 20, 5, unit="mm")
        base_stats = base.inspect()
        moved = base.translated(1, 2, 3)
        moved_stats = moved.inspect()
        self.assertAlmostEqual(moved_stats.bbox_min[0], base_stats.bbox_min[0] + 1)
        self.assertAlmostEqual(moved_stats.bbox_min[2], base_stats.bbox_min[2] + 3)
        self.assertEqual(base.inspect().bbox_min, base_stats.bbox_min)  # immutable

        scaled = base.scaled(2, 1, 1)
        self.assertAlmostEqual(scaled.volume(), base_stats.volume * 2)
        rotated = base.rotated(0, 0, 90)
        self.assertAlmostEqual(rotated.inspect().size[0], 20)
        self.assertAlmostEqual(rotated.inspect().size[1], 20)

        added = box(10, 10, 10, unit="mm").add(
            box(10, 10, 10, unit="mm").translated(5, 0, 0)
        )
        self.assertAlmostEqual(added.volume(), 1500)
        clipped = box(10, 10, 10, unit="mm").intersect(
            box(10, 10, 10, unit="mm").translated(5, 0, 0)
        )
        self.assertAlmostEqual(clipped.volume(), 500)
        self.assertTrue(base.bevel("vertical", 1).inspect().watertight)
        self.assertTrue(base.shell(0.5).inspect().watertight)
        self.assertEqual(base.box_uv(scale=2).material(
            "steel", color=(0.5, 0.5, 0.5), metallic=0.8, roughness=0.2
        ).volume(), base_stats.volume)
        self.assertTrue(sphere(5, segs=16, unit="mm").inspect().watertight)

        with tempfile.TemporaryDirectory() as tmp:
            glb = Path(tmp) / "base.glb"
            stl = Path(tmp) / "base.stl"
            png = Path(tmp) / "base.png"
            self.assertEqual(base.export_glb(glb).volume, base_stats.volume)
            self.assertEqual(base.export_stl(stl).volume, base_stats.volume)
            self.assertEqual(base.render_png(png).volume, base_stats.volume)
            self.assertGreater(glb.stat().st_size, 100)
            self.assertGreater(stl.stat().st_size, 100)
            self.assertTrue(png.read_bytes().startswith(b"\x89PNG"))

    def test_merge_and_hull_fallbacks(self) -> None:
        a = box(10, 10, 10, unit="mm")
        b = box(10, 10, 10, unit="mm").translated(20, 0, 0)
        merged = merge(a, b)
        merged_stats = merged.inspect()
        self.assertTrue(merged_stats.watertight)
        self.assertAlmostEqual(merged_stats.volume, 2000)
        self.assertEqual(merged_stats.verts, 16)
        self.assertEqual(merged_stats.faces, 12)

        hull_stats = hull(a, b).inspect()
        self.assertTrue(hull_stats.watertight)
        self.assertAlmostEqual(hull_stats.volume, 3000)
        self.assertAlmostEqual(hull_stats.size[0], 30)

    def test_middle_failing_operation_label(self) -> None:
        bad = (
            box(1, 1, 1)
            .bevel("nope", 1, label="wipeout_middle")
            .add(box(1, 1, 1), label="after_op")
        )
        with self.assertRaises(ScalptaOperationError) as ctx:
            bad.inspect()
        self.assertEqual(ctx.exception.operation, "wipeout_middle")
        self.assertIn("wipeout_middle", str(ctx.exception))

    def test_cli_fs_flags(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = _run_scalpta(
                'units("mm")\nx = box(1, 1, 1)\n',
                bin_path=self.bin,
                no_fs=True,
                fs_root=tmp,
            )
            self.assertTrue(res["ok"])
            self.assertAlmostEqual(res["parts"]["x"]["volume"], 1.0)


@unittest.skipUnless(shutil.which("bun"), "bun is required for HTTP transport tests")
class TestScalptaHttpTransport(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        repo = Path(__file__).resolve().parents[2]
        server = repo / "server" / "main.ts"
        if not server.is_file():
            raise unittest.SkipTest("server/main.ts not present")
        cls.bin = _find_scalpta_bin()
        cls.proc = subprocess.Popen(
            [
                "bun",
                str(server),
                "--bind",
                "127.0.0.1:0",
                "--bin",
                str(Path(cls.bin).resolve()),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        line = cls.proc.stderr.readline() if cls.proc.stderr else ""
        match = re.search(r"(http://[^\s]+)", line)
        if not match:
            cls.proc.kill()
            raise unittest.SkipTest(f"could not start scalpta-server: {line!r}")
        cls.url = match.group(1)

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
        for stream in (cls.proc.stdout, cls.proc.stderr):
            if stream is not None:
                stream.close()

    def test_http_eval_bores_export_and_errors(self) -> None:
        plate = _plate(http_url=self.url)
        cli_plate = _plate(bin_path=self.bin)
        self.assertAlmostEqual(plate.volume(), cli_plate.volume(), delta=1e-6)
        bores = plate.bores(axis="z")
        self.assertEqual(len(bores), 2)
        self.assertAlmostEqual(sorted(b.center[0] for b in bores)[0], -12, delta=0.05)

        with tempfile.TemporaryDirectory() as tmp:
            step_path = Path(tmp) / "plate.step"
            stats = plate.export_step(step_path)
            self.assertTrue(stats.watertight)
            self.assertIn("MANIFOLD_SOLID_BREP", step_path.read_text(encoding="utf-8"))
            png_path = Path(tmp) / "plate.png"
            plate.render_png(png_path)
            self.assertTrue(png_path.read_bytes().startswith(b"\x89PNG"))

        bad = plate.cut(box(100, 100, 100, unit="mm", http_url=self.url), label="wipeout_http")
        with self.assertRaises(ScalptaOperationError) as ctx:
            bad.inspect()
        self.assertEqual(ctx.exception.operation, "wipeout_http")

        merged = merge(
            box(10, 10, 10, unit="mm", http_url=self.url),
            box(10, 10, 10, unit="mm", http_url=self.url).translated(20, 0, 0),
        )
        self.assertAlmostEqual(merged.volume(), 2000)

        asm = Assembly(unit="mm", http_url=self.url).add(
            "part", box(1, 1, 1, unit="mm", http_url=self.url)
        )
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ScalptaOperationError):
                asm.export(Path(tmp) / "asm.glb")

    def test_http_url_environment_variable(self) -> None:
        with mock.patch.dict(os.environ, {"SCALPTA_HTTP_URL": self.url}):
            shape = box(4, 4, 4, unit="mm")
            self.assertAlmostEqual(shape.volume(), 64.0)


if __name__ == "__main__":
    unittest.main()
