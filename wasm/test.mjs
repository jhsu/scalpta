import {strict as assert} from "node:assert";
import {readFile} from "node:fs/promises";
import {compileScalpta, Session} from "./index.mjs";

const run = await compileScalpta(await readFile(process.argv[2] ?? "./dist/scalpta.wasm"));
const session = new Session(run);
session.insertAsset("config.json", new TextEncoder().encode('{"width":2}'));
assert.equal(session.eval('base=box(load_json("config.json",key="width"),3,4)').parts[0].volume, 24);
session.tx("checkpoint", "base");
session.eval("pin=cyl(1,2)");
assert.equal(session.inspect().parts.length, 2);
session.tx("rollback", "base");
assert.throws(() => session.eval("bad=unknown(1)"));
assert.equal(session.inspect().parts.length, 1);
assert.ok(Array.isArray(session.lint("visual").findings));
assert.equal(new TextDecoder().decode(session.export().slice(0, 4)), "glTF");
assert.deepEqual([...session.export("png", {size: 64}).slice(0,4)], [137,80,78,71]);
assert.ok(run([{op:"spec"}])[0].includes("box"));
console.log("WASM session checks passed");
