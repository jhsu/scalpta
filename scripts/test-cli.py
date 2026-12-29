#!/usr/bin/env python3
"""Cross-command regression checks against a built Scalpta CLI."""
import json
import os
import struct
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

BIN = Path(sys.argv[1] if len(sys.argv) > 1 else "./scalpta").resolve()


def run(*args, script="", status=0):
    command = [str(BIN), *map(str, args)]
    proc = subprocess.run(command, input=script, capture_output=True, text=True, timeout=30)
    if proc.returncode != status:
        raise AssertionError((command, proc.returncode, proc.stdout, proc.stderr))
    return proc.stdout


def check_cli(tmp):
    root = tmp / "models"
    root.mkdir()
    (root / "base.scalpta").write_text("def part(a,b,c) = box(a,b,c)\n")
    (root / "config.json").write_text('{"shape":{"height":3}}')
    (root / "dims.csv").write_text("width,depth\n20,10\n")
    (tmp / "outside.json").write_text("3")
    model = root / "main.scalpta"
    model.write_text(
        'include("base.scalpta")\nunits("mm")\n'
        'rows = load_csv("dims.csv", header=true)\n'
        'p = part(rows[0][0], rows[0][1], load_json("config.json", key="shape.height"))\n'
    )
    obs = json.loads(run("eval", "--fs-root", root, "--profile", "visual", "--json", model))
    assert obs["ok"] and obs["parts"][0]["size"] == [20, 10, 3]
    assert "contacts" in obs["lint"] and obs["diff"].startswith("+p ")
    run("eval", "--no-fs", model, status=1)
    escape = root / "escape.scalpta"
    escape.write_text('n = load_json("../outside.json")')
    run("eval", "--fs-root", root, escape, status=1)
    if os.name == "posix":
        (root / "link.json").symlink_to(tmp / "outside.json")
        escape.write_text('n = load_json("link.json")')
        run("eval", "--fs-root", root, escape, status=1)

    # Both a new filename below a symlink and a direct parent traversal must
    # be refused before the first target in a multi-export is written.
    journal = tmp / "session.jsonl"
    targets = ["../outside.glb"]
    if os.name == "posix":
        (root / "up").symlink_to(tmp, target_is_directory=True)
        targets.append("up/outside.glb")
    calls = [("eval", {"code": "p = box(1,2,3)"})]
    calls.extend(("export", {"paths": ["early.glb", target]}) for target in targets)
    calls.append(("export", {"path": "safe.glb"}))
    lines = [json.dumps({"jsonrpc": "2.0", "id": i, "method": "tools/call",
                         "params": {"name": tool, "arguments": args}})
             for i, (tool, args) in enumerate(calls)]
    replies = [json.loads(line)["result"] for line in
               run("mcp", "--root", root, "--log", journal, script="\n".join(lines)).splitlines()]
    assert [r["isError"] for r in replies] == [False, *([True] * len(targets)), False], replies
    assert not (root / "early.glb").exists() and not (tmp / "outside.glb").exists()
    assert (root / "safe.glb").read_bytes()[:4] == b"glTF"
    assert len(journal.read_text().splitlines()) == len(lines)
    assert json.loads(run("ledger", "--json", journal))

    assembly = tmp / "instances.glb"
    run("eval", "--scene", "-o", assembly,
        script='_p = box(1,2,3)\ninst(_p, at=[(1,0,0),(8,0,0)], name="post")')
    parts = json.loads(run("inspect", "--json", assembly))["parts"]
    assert sorted(p["name"] for p in parts) == ["post_0", "post_1"], parts
    assert sorted(p["bbox_min"][0] for p in parts) == [0.5, 7.5], parts

    gpu = tmp / "batch.glb"
    scene = ('_p=box(1,2,3)\ninst(_p,at=[(1,2,3),(8,0,0)],'
             'rot=[(0,0,90),(0,0,0)],scale=[1,2],group="site",name="post")')
    summary = run("eval", "--gpu-instancing", "-o", gpu, script=scene)
    assert "insts=2" in summary and "post x2 [site]" in summary
    raw = gpu.read_bytes()
    meta = json.loads(raw[20:20+struct.unpack_from("<I", raw, 12)[0]])
    assert "EXT_mesh_gpu_instancing" in meta["extensionsRequired"]
    parts = json.loads(run("inspect", "--json", gpu))["parts"]
    assert len(parts) == 2, parts
    for part, expected in zip(parts, [[0, 1.5, 1.5], [7, -2, -3]]):
        assert all(abs(x-y) < 1e-5 for x,y in zip(part["bbox_min"], expected)), parts

    def arm_glb(scale):
        data = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
        doc = {
            "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
            "nodes": [{"name": "body", "children": [1], "translation": [3, 0, 0], "scale": scale},
                      {"name": "arm", "children": [2],
                       "matrix": [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]},
                      {"name": "hand", "mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "buffers": [{"byteLength": len(data)}],
            "bufferViews": [{"buffer": 0, "byteLength": len(data)}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
                           "min": [0, 0, 0], "max": [1, 1, 0]}],
        }
        meta = json.dumps(doc).encode()
        meta += b" " * (-len(meta) % 4)
        return (struct.pack("<4sIII4s", b"glTF", 2, len(meta)+len(data)+28, len(meta), b"JSON")
                + meta + struct.pack("<I4s", len(data), b"BIN\0") + data)

    arm = root / "arm.glb"
    arm.write_bytes(arm_glb([1, 1, 1]))
    saved = tmp / "edited.glb"
    load = f"load_scene({json.dumps(str(arm))}, frames=true)\n"
    run("eval", "--scene", "--no-strict", "-o", saved, script=load+"hand=hand|move(1,0,0)")
    raw = saved.read_bytes()
    nodes = json.loads(raw[20:20+struct.unpack_from("<I", raw, 12)[0]])["nodes"]
    arm_node = next(n for n in nodes if n["name"] == "arm")
    assert arm_node["translation"] == [0, 2, 0], nodes
    assert abs(abs(arm_node["rotation"][2])-2**-0.5) < 1e-6
    hand = json.loads(run("inspect", "--json", saved))["parts"][0]
    assert abs(hand["bbox_min"][0]-3) < 1e-6, hand
    arm.write_bytes(arm_glb([1, 2, 1]))
    run("eval", "--no-strict", script=load, status=1)

    mesh = tmp / "out.stl"
    run("convert", "--to-unit", "cm", model, mesh)
    part = json.loads(run("inspect", "--unit", "cm", "--json", mesh))["parts"][0]
    assert part["size"] == [2, 1, 0.3], part
    run("eval", "--max-import-bytes", "8", status=1, script=f"p = load({json.dumps(str(mesh))})")
    camera = tmp / "camera.json"
    image = tmp / "view.png"
    params = dict(eye=[40, 20, 15], target=[0, 0, 0], up=[0, 0, 1],
                  width=150, height=96, ortho_height=32)
    camera.write_text(json.dumps(params))
    run("render", "--camera", camera, "--out", image, model)
    assert struct.unpack(">II", image.read_bytes()[16:24]) == (150, 96)
    for override in [dict(eye=[0, 0, 0]), dict(width=0), dict(fov_y_degrees=45)]:
        camera.write_text(json.dumps({**params, **override}))
        run("render", "--camera", camera, "--out", image, model, status=1)
    run("draw", "--fit", "0=H7", "--out", tmp / "bad.svg", model, status=2)
    drawing = tmp / "plate.svg"
    run("draw", "--fit", "2=H7", "--out", drawing,
        script="p = box(20,20,2) | cut(cyl(1,4))")
    assert "Ø2 H7" in drawing.read_text()
    assert json.loads(run("print", "profiles", "--json"))["printers"]
    fit = json.loads(run("cad", "fit", 20, "H7", "g6", "--json"))
    assert fit["fit_designation"] == "H7/g6"
    bend = json.loads(run("sheet", "bend", 2, 2, 90, 0.4))
    assert abs(bend["bend_allowance"] - 4.398229715) < 1e-6

    # Companion servers use the same line framing as the core, including the
    # last request before EOF, and journal calls for the session ledger.
    def tool(server, name, args, error=False):
        request = dict(jsonrpc="2.0", id=1, method="tools/call",
                       params=dict(name=name, arguments=args))
        log = tmp / f"{server}.jsonl"
        response = json.loads(run(server, "mcp", "--root", root, "--log", log,
                                  script=json.dumps(request)))["result"]
        assert response["isError"] == error, response
        assert json.loads(log.read_text().splitlines()[-1])["tool"] == name
        if not error:
            return json.loads(response["content"][0]["text"])

    sheet = tool("sheet", "sheet_bend_calc", dict(thickness=2, inside_radius=2, angle_deg=90))
    assert 4.46 < sheet["bend_allowance"] < 4.47
    anchors = [dict(name="top", point=[0,0,1]), dict(name="lost", point=[0,0,20])]
    checked = tool("cad", "cad_probe", dict(input="plate=box(10,10,2)", anchors=anchors))
    assert [a["status"] for a in checked["anchors"]] == ["on_surface", "detached"]
    params = dict(input="w=10\nplate=box(w,10,2)", overrides={"w":12})
    assert tool("cad", "cad_params", params)["deltas"][0]["delta"] == 2
    tool("cad", "cad_params", {**params, "overrides":{"w":90}}, error=True)

    beam = root / "beam.stl"
    run("eval", "-o", beam, script='units("mm")\nbeam=box(40,10,10)')
    report = json.loads(run("fem", "check", beam, "alu6061", "left", "right", 100, 0, 0))
    assert report["converged"] and report["pass"]
    assert abs(report["max_displacement_mm"] - 40 / 68900) < 0.00004
    load = dict(path=str(beam), material="alu6061", fixed="min_x", load_face="max_x",
                force_n=[0, 0, -100], max_grid_cells=12, displacement_limit_mm=0.0001)
    bending = tool("fem", "fem_check", load)
    assert bending["converged"] and not bending["pass"]
    assert bending["max_displacement_xyz_mm"][2] < 0
    tool("fem", "fem_check", {**load, "path": str(mesh)}, error=True)
    tool("cad", "cad_probe", dict(input=str(mesh), point=[0, 0, 0]), error=True)
    tool("cad", "cad_probe", dict(input=escape.read_text(), point=[0, 0, 0]), error=True)
    refs = [dict(id="datum", part="plate", face_tag="top"),
            dict(id="lost", part="unknown", dependent_features=["slot"])]
    frames = tool("cad", "cad_resolve_workplane",
                  dict(input="plate=box(10,10,2)", references=refs))["resolutions"]
    assert frames[0]["result"]["workplane"]["origin"] == [0, 0, 1]
    assert frames[1]["result"]["affected_features"] == ["slot"]
    point = dict(kind="point", id="p", x=1, y=0)
    equations = [dict(kind="fix_x", name="width", target={"entity": "p"}, value=3),
                 dict(kind="fix_y", name="height", target={"entity": "p"}, value=4)]
    result = tool("cad", "cad_solve_sketch", dict(entities=[point], constraints=equations))
    assert result["status"] == "fully_constrained" and result["max_residual"] < 1e-6
    equations.append({**equations[0], "name": "other", "value": 7})
    conflict = tool("cad", "cad_solve_sketch", dict(entities=[point], constraints=equations))
    assert conflict["status"] == "conflicting" and conflict["entities"] == [point]
    assert tool("print", "print_check", dict(input="p=box(8,8,4)", unit="mm"))["printable"]
    for action in ["print_check", "print_prep", "print_export"]:
        params = dict(input=str(mesh))
        if action == "print_export":
            params["out"] = str(root / "denied.3mf")
        tool("print", action, params, error=True)
    assert not (root / "denied.3mf").exists()

    loft = json.loads(run("eval", "--json", script="""
secs = [(0,circle2d(4,segs=24)),(5,circle2d(7,segs=24)),(10,circle2d(3,segs=24)),(15,circle2d(5,segs=24))]
linear = loft(secs)
smooth = loft(secs,interp="pchip",steps=6)
shell1 = loft(secs,interp="spline",steps=4,thickness=0.4)
areas = section(linear,z=[1,5,9])
assert len(areas) == 3
"""))
    assert [p["faces"] for p in loft["parts"]] == [74, 434, 624]
    assert len(loft["sections"]) == 3

    frames = tmp / "frames"
    run("render", "--turntable", 4, "--size", 96, "--out", frames, model)
    pngs = sorted(frames.glob("*.png"))
    assert [p.name for p in pngs] == [f"frame_{i:04}.png" for i in range(4)]
    assert len({p.read_bytes() for p in pngs}) > 1
    for p in pngs:
        data = p.read_bytes()
        assert data.startswith(b"\x89PNG\r\n\x1a\n")
        assert struct.unpack(">II", data[16:24]) == (96, 96)
    for args in [("render", "--turntable", 0), ("eval", "--profile", "bad"),
                 ("eval", "--chord-tol", -1), ("lint", "--contact-tolerance", 0)]:
        run(*args, status=2)
    run("eval", script="a = box(1,2,3)\na | move(1,0,0)", status=1)
    run("eval", script="box(1,2,3)\nassert false", status=3)


if __name__ == "__main__":
    with TemporaryDirectory() as work:
        check_cli(Path(work))
    print("Scalpta CLI regression checks passed")
