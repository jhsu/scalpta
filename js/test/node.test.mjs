import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ScalptaEngine,
  ScalptaSession,
  drawSvg,
  evalPipe,
  exportMesh,
  getSpec,
  getSpecTopic,
  loadScalpta,
  renderPng,
} from "../index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const BIN = join(ROOT, "scalpta");
const hasBin = existsSync(BIN);
const opts = hasBin ? { bin: BIN } : {};

function pngSize(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [dv.getUint32(16), dv.getUint32(20)];
}

function glbJson(bytes) {
  const b = Buffer.from(bytes);
  const len = b.readUInt32LE(12);
  return JSON.parse(b.toString("utf8", 20, 20 + len));
}

test("spec helpers read the native CLI spec, GBNF, and topics", async () => {
  const pipe = await getSpec(opts);
  assert.match(pipe, /SCALPTA-PIPE/);
  const compact = await getSpec({ ...opts, dialect: "compact" });
  assert.match(compact, /SCALPTA-DSL/);
  const gbnf = await getSpec({ ...opts, gbnf: true });
  assert.match(gbnf, /root\s+::=/);
  const deform = await getSpecTopic("deform", opts);
  assert.match(deform, /solidify/);
  const engine = await loadScalpta(opts);
  assert.match(engine.spec(), /SCALPTA-PIPE/);
  assert.match(engine.specTopic("uv"), /TOPIC: uv/);
});

test("Node engine cache and fresh option", async () => {
  const a = await loadScalpta(opts);
  const b = await loadScalpta(opts);
  assert.equal(a, b);
  const c = await loadScalpta({ ...opts, fresh: true });
  assert.notEqual(c, a);
  assert.ok(c instanceof ScalptaEngine);
});

test("one-shot evalPipe returns Sculta-shaped observation", async () => {
  const obs = await evalPipe("p = box(1, 2, 3)", opts);
  assert.equal(obs.ok, true);
  assert.equal(obs.boolean_approximate, false);
  assert.equal(typeof obs.elapsed_ms, "number");
  assert.match(obs.diff, /\+p \(vol=6\.000\)/);
  assert.match(obs.text, /WT=ok/);
  assert.match(obs.text, /NM=0/);
  assert.match(obs.text, /parts=1/);
  assert.equal(obs.parts.p.watertight, true);
  assert.equal(obs.parts.p.volume, 6);
  assert.equal(obs.parts.p.verts, 8);
  assert.equal(obs.parts.p.faces, 6);
  assert.equal(obs.parts.p.euler, 2);
  assert.equal(obs.parts.p.consistent_winding, true);
  assert.equal(typeof obs.parts.p.tags, "object");
  assert.deepEqual(obs.warnings, []);
  await assert.rejects(() => evalPipe("invalid(", opts), /expected/);
  await assert.rejects(() => evalPipe("p = box(1, 0, 1)", opts), /degenerate|zero-volume/);
  const noStrict = await evalPipe("p = box(1, 0, 1)", { ...opts, strict: false });
  assert.equal(noStrict.ok, false);
  const unitObs = await evalPipe("p = box(1, 1, 1)", { ...opts, unit: "mm" });
  assert.match(unitObs.text, /unit=mm/);
  const compactObs = await evalPipe("new p box 1 1 1", { ...opts, dialect: "compact" });
  assert.equal(compactObs.parts.p.volume, 1);
});

test("one-shot exportMesh formats, renders, SVG, scenes, parts, and warnings", async () => {
  const code = 'flange = box(4, 2, 0.4) | cut(cyl(0.5, 1.0)) | cut(cyl(0.25, 1.0), at=[(-1.4,-0.5,0),(1.4,0.5,0)])';
  for (const fmt of ["glb", "step", "3mf", "stl", "obj"]) {
    const bytes = await exportMesh(code, fmt, opts);
    assert.ok(bytes instanceof Uint8Array && bytes.length > 100, fmt + " bytes");
  }
  const png = await renderPng(code, 128, opts);
  assert.deepEqual([png[0], png[1]], [0x89, 0x50]);
  assert.deepEqual(pngSize(png), [128, 128]);
  const svg = await drawSvg(code, opts);
  assert.match(svg, /<svg/);
  assert.match(svg, /1200/);

  const multi = "a = box(1,1,1)\nb = box(1,1,1, at=(3,0,0))";
  const sceneGlb = await exportMesh(multi, "glb", { ...opts, scene: true });
  const sceneDoc = glbJson(sceneGlb);
  assert.deepEqual(sceneDoc.nodes.map((n) => n.name).sort(), ["a", "b"]);
  const partGlb = await exportMesh(multi, "glb", { ...opts, part: "a" });
  assert.equal(glbJson(partGlb).nodes[0].name, "a");
  await assert.rejects(() => exportMesh(multi, "glb", { ...opts, part: "a", scene: true }), /Choose 'part' or 'scene=true'/);
  await assert.rejects(() => exportMesh(multi, "glb", { ...opts, part: "missing" }), /unknown part/);

  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    await exportMesh(multi, "glb", opts);
    assert.equal(warns.length, 1);
    assert.match(warns[0], /only the last part 'b'/);
    assert.match(warns[0], /scene: true/);
    warns.length = 0;
    await exportMesh(multi, "glb", { ...opts, scene: true });
    await exportMesh(multi, "glb", { ...opts, part: "a" });
    assert.equal(warns.length, 0);
    await assert.rejects(() => exportMesh(multi, "glb", { ...opts, completeScene: true }), /only the last part 'b'/);
  } finally {
    console.warn = origWarn;
  }

  const approxCode = "base = box(2,2,2)\np = base | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))";
  const approxObs = await evalPipe(approxCode, { ...opts, strict: false });
  assert.equal(approxObs.boolean_approximate, true);
  assert.match(approxObs.text, /SCULTA_BOOLEAN_APPROXIMATE/);
  await assert.rejects(() => exportMesh(approxCode, "glb", { ...opts, strict: false }), /SCULTA_BOOLEAN_APPROXIMATE/);
  await assert.rejects(() => renderPng("p=box(1,1,1)", 2 ** 32 + 1, opts), /32-bit integer/);
  await assert.rejects(() => renderPng("p=box(1,1,1)", 64, { ...opts, transparent: true }), /not supported/);
});

test("filesystem imports are disabled by default and fsRoot confines them", async () => {
  await assert.rejects(() => evalPipe('p = load("nope.glb")', opts), /filesystem imports are disabled/);
  const dir = mkdtempSync(join(tmpdir(), "scalpta-js-fs-"));
  try {
    const glb = await exportMesh("p = box(2,2,2)", "glb", opts);
    writeFileSync(join(dir, "in.glb"), glb);
    const obs = await evalPipe('p = load("in.glb")', { ...opts, fsRoot: dir });
    assert.equal(obs.parts.p.volume, 8);
    await assert.rejects(() => evalPipe('p = load("../escape.glb")', { ...opts, fsRoot: dir }), /outside allowed root|cannot access/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session eval, checkpoints, rollback, undo, reset, and unit scaling", async () => {
  const engine = await loadScalpta(opts);
  const s = engine.createSession();
  try {
    const first = s.eval("a = box(1, 1, 1)");
    assert.equal(first.ok, true);
    assert.equal(s.inspect().text.includes("parts=1"), true);
    assert.match(s.tx("checkpoint", "v1"), /OK checkpoint 'v1'/);
    s.eval("b = cyl(0.5, 4)");
    assert.equal(s.syncStatus().parts, 2);
    assert.match(s.tx("rollback", "v1"), /OK rolled back to 'v1'/);
    assert.equal(s.syncStatus().parts, 1);
    assert.match(s.tx("undo"), /OK undo/);
    s.tx("reset");
    assert.equal(s.syncStatus().parts, 0);
    assert.equal(s.syncStatus().rev, 0);
    await assert.rejects(async () => s.tx("rollback", "missing"), /unknown checkpoint/);
    s.tx("reset");
    await assert.rejects(async () => s.tx("undo"), /nothing to undo/);

    const s2 = engine.createSession();
    try {
      s2.eval("a = box(1,1,1)");
      const glbMaxX = (bytes) => {
        const doc = glbJson(bytes);
        const acc = doc.accessors[doc.meshes[0].primitives[0].attributes.POSITION];
        return acc.max[0];
      };
      const beforeSize = glbMaxX(s2.exportBytes("glb"));
      const beforeSync = s2.syncStatus();
      assert.throws(() => s2.eval("invalid(", { unit: "mm" }), /expected/);
      assert.deepEqual(s2.syncStatus(), beforeSync);
      assert.equal(s2.setUnit("mm"), "mm");
      assert.equal(s2.syncStatus().stale_export, true);
      const unitRev = s2.syncStatus().rev;
      assert.equal(s2.setUnit("millimeters"), "mm");
      assert.equal(s2.syncStatus().rev, unitRev);
      const afterSize = glbMaxX(s2.exportBytes("glb"));
      assert.ok(Math.abs(afterSize / beforeSize - 0.001) < 1e-9);
      s2.tx("undo");
      assert.equal(glbMaxX(s2.exportBytes("glb")), beforeSize);
      assert.doesNotMatch(s2.inspect().text, /unit=mm/);
      s2.eval("section(a, 0)", { unit: "mm" });
      assert.match(s2.inspect().text, /unit=mm/);
      s2.tx("undo");
      assert.doesNotMatch(s2.inspect().text, /unit=mm/);
      s2.tx("reset");
      assert.match(s2.inspect().text, /parts=0/);
      s2.setUnit("mm");
      assert.match(s2.inspect().text, /unit=mm/);
    } finally {
      s2.free();
    }
    s.free();
    assert.throws(() => s.inspectPart("a"), /freed/);
    assert.throws(() => s.eval("a = box(1,1,1)"), /freed/);
  } finally {
    s.free();
  }
});

test("session boolean approximate transaction and GLB extras", async () => {
  const engine = await loadScalpta(opts);
  const s = engine.createSession();
  try {
    s.eval("base = box(2,2,2)");
    s.tx("checkpoint", "clean");
    const shifted = s.eval(
      "p = base | add(box(1,1,1) | rot(0,0,0.0000001), at=(1.499999,1,1.5))",
      { strict: false }
    );
    assert.equal(shifted.boolean_approximate, true);
    assert.match(shifted.text, /SCULTA_BOOLEAN_APPROXIMATE/);
    const glb = glbJson(s.exportBytes("glb"));
    assert.equal(glb.asset.extras.boolean_approximate, true);
    const sceneGlb = glbJson(s.exportSceneBytes("glb"));
    assert.equal(sceneGlb.asset.extras.boolean_approximate, true);
    s.tx("rollback", "clean");
    const exact = s.eval("p = base | add(box(1,1,1))");
    assert.equal(exact.boolean_approximate, false);
    assert.doesNotMatch(exact.text, /SCULTA_BOOLEAN_APPROXIMATE/);
  } finally {
    s.free();
  }
});

test("session lint, invariants, features, inspectPart, and exports", async () => {
  const engine = await loadScalpta(opts);
  const s = engine.createSession();
  try {
    s.eval("a = box(1,1,1, z0=0)\nb = cyl(0.3, 2, z0=1)");
    const cleanLint = s.lint();
    assert.equal(cleanLint.clean, true);
    assert.equal(cleanLint.contacts.length, 1);
    assert.equal(cleanLint.contacts[0].kind, "FlushContact");
    assert.match(cleanLint.text, /OK lint: 0 findings/);
    assert.match(cleanLint.text, /a<->b=FlushContact/);
    assert.equal(cleanLint.critique, null);

    s.eval("clash = box(1,1,1, at=(0.2,0,0.5))");
    const badLint = s.lint();
    assert.equal(badLint.clean, false);
    assert.ok(badLint.findings.some((f) => f.code === "PART_INTERSECTION"));
    assert.ok(badLint.critique && badLint.critique.includes("PART_INTERSECTION"));
    assert.match(s.lint({ profile: "print", includeRawBox: true, reportDisjoint: true }).text, /LINT|OK lint/);
    assert.throws(() => s.lint({ profile: "nope" }), /unknown lint profile/);

    const inv = s.invariants("a");
    assert.equal(inv.volume, 1);
    assert.equal(inv.watertight, true);
    assert.equal(s.invariants().faces > 0, true);
    assert.throws(() => s.invariants("missing"), /unknown part/);
    const feat = s.features("a");
    assert.equal(feat.part, "a");
    assert.ok(Array.isArray(feat.features.planes));
    assert.deepEqual(feat.features.size, [1, 1, 1]);
    assert.match(feat.text, /features\(a\)/);
    assert.match(s.inspectPart("a"), /a: V=8 F=6/);
    assert.throws(() => s.inspectPart("missing"), /unknown part/);
    assert.match(s.inspectPart("a"), /sync: rev=r\d+/);

    for (const [exportOpts, name] of [[{}, "clash"], [{ part: "a" }, "a"]]) {
      const doc = glbJson(s.exportBytes("glb", exportOpts));
      assert.equal(doc.nodes[0].name, name);
      assert.equal(doc.meshes[0].name, name);
    }
    const sceneDoc = glbJson(s.exportSceneBytes());
    assert.deepEqual(sceneDoc.nodes.map((n) => n.name).sort(), ["a", "b", "clash"]);
    const svg = s.exportSceneSvg();
    assert.match(svg, /<svg/);
    const png = s.exportScenePngBytes(96, "iso");
    assert.deepEqual(pngSize(png), [96, 96]);
    const viewPng = s.exportViewPngBytes({ part: "a", size: 64, view: "top" });
    assert.deepEqual(pngSize(viewPng), [64, 64]);
    await assert.rejects(async () => s.exportViewPngBytes({ part: "a", scene: true }), /Choose 'part' or 'scene=true'/);
    assert.throws(() => s.exportViewPngBytes({ size: -1, view: "iso" }), /32-bit integer/);
    assert.throws(() => s.exportScenePngBytes(128.5), /32-bit integer/);
    assert.throws(() => s.exportViewPngBytes({ size: 64, transparent: true }), /not supported/);
    const idx = s.exportIndexedTriangles({ part: "a", normalize: true });
    assert.ok(idx.vertexCount > 0 && idx.indexCount > 0);
    assert.equal(idx.positions instanceof Float32Array, true);
    assert.equal(idx.indices instanceof Uint32Array, true);
    assert.equal(idx.positions.length, idx.vertexCount * 3);
    assert.equal(idx.indices.length, idx.indexCount);
  } finally {
    s.free();
  }
});

test("session render freshness and insertAsset staging", async () => {
  const engine = await loadScalpta(opts);
  const p = engine.createSession();
  try {
    p.eval("p = box(1,2,3)");
    p.exportBytes("glb");
    p.exportViewPngBytes({ view: "top", size: 128 });
    p.eval("p = p | move(1,0,0)");
    assert.equal(p.syncStatus().stale_render, true);
    const cutout = p.exportViewPngBytes({ view: "top", size: 128, markRendered: false });
    assert.equal(cutout[25], 6);
    assert.equal(p.syncStatus().stale_render, true);
    p.exportScenePngBytes(64, "iso");
    assert.equal(p.syncStatus().stale_render, false);
    assert.equal(p.syncStatus().stale_export, true);
    p.exportSceneSvg();
    assert.equal(p.syncStatus().stale_export, false);
    assert.equal(p.canMarkRendered(), true);
    p.markRendered();
  } finally {
    p.free();
  }

  const boxGlb = await exportMesh("p = box(2,2,2)", "glb", opts);
  const s = engine.createSession();
  try {
    assert.equal(s.insertAsset("in.glb", boxGlb), "OK");
    const loaded = s.eval('q = load("in.glb")');
    assert.equal(loaded.ok, true);
    assert.equal(loaded.parts.q.volume, 8);
    assert.throws(() => s.insertAsset("../escape.glb", boxGlb), /invalid asset name/);
  } finally {
    s.free();
  }
});

test("sessions support an optional explicit binary path and compact dialect", async () => {
  const engine = new ScalptaEngine({ bin: BIN });
  const s = engine.createSession();
  try {
    const obs = s.eval("new p box 2 2 2", { dialect: "compact" });
    assert.equal(obs.parts.p.volume, 8);
    assert.throws(() => s.eval("q = box(1,1,1)", { dialect: "pipe" }), /cannot mix dialects/);
  } finally {
    s.free();
  }
  assert.equal(typeof ScalptaSession, "function");
});
