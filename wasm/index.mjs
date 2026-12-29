// SPDX-License-Identifier: GPL-3.0-or-later
// WASI preview 1 adapter. The module has no filesystem or network imports.
const encode = new TextEncoder();
const decode = new TextDecoder();

export async function compileScalpta(source) {
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  return function run(commands) {
    const input = encode.encode(JSON.stringify(commands));
    const output = [];
    let offset = 0;
    let instance;
    const exit = Symbol("exit");
    let status = 0;

    function transfer(read, fd, iovs, count, result) {
      if (read ? fd !== 0 : fd !== 1 && fd !== 2) return 8;
      const buffer = instance.exports.memory.buffer;
      const view = new DataView(buffer);
      let total = 0;
      for (let i = 0; i < count; i++) {
        const addr = view.getUint32(iovs + 8 * i, true);
        const len = view.getUint32(iovs + 8 * i + 4, true);
        const bytes = new Uint8Array(buffer, addr, len);
        if (read) {
          const chunk = input.subarray(offset, offset + len);
          bytes.set(chunk);
          offset += chunk.length;
          total += chunk.length;
          if (chunk.length < len) break;
        } else {
          if (fd === 1) output.push(bytes.slice());
          else console.error(decode.decode(bytes));
          total += len;
        }
      }
      view.setUint32(result, total, true);
      return 0;
    }

    instance = new WebAssembly.Instance(module, {
      wasi_snapshot_preview1: {
        fd_read: (...args) => transfer(true, ...args),
        fd_write: (...args) => transfer(false, ...args),
        proc_exit: code => { status = code; throw exit; },
      },
    });
    try {
      instance.exports._start();
    } catch (e) {
      if (e !== exit) throw e;
    }
    if (status) throw new Error(`Scalpta WASI exited with status ${status}`);
    const utf8 = new TextDecoder();
    const text = output.map(chunk => utf8.decode(chunk, {stream: true})).join("") + utf8.decode();
    const results = text.split("\n").filter(Boolean).map(line => JSON.parse(line));
    if (results.length !== commands.length) throw new Error("Incomplete WASI output");
    return results;
  };
}

export class Session {
  #history = [];
  #run;
  constructor(run) { this.#run = run; }
  // A WASI command exits at EOF. Replay only successful mutations so failed
  // evaluations cannot poison later calls. Use run([...]) for long sequences.
  #call(command, mutate = false) {
    const result = this.#run([...this.#history, command]).at(-1);
    if (result?.error || result?.result?.isError) {
      throw new Error(result?.error || result.result.content[0].text);
    }
    if (mutate) this.#history.push(command);
    return result;
  }
  eval(code, options = {}) { return this.#call({...options, op: "eval", code}, true); }
  inspect() { return this.#call({op: "inspect"}); }
  lint(profile = "general", rawBox = false) { return this.#call({op: "lint", profile, rawBox}); }
  tx(action, tag) {
    const params = {name: "tx", arguments: {action, tag}};
    return this.#call({jsonrpc: "2.0", id: 1, method: "tools/call", params}, true).result;
  }
  insertAsset(path, bytes) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 24576) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    }
    return this.#call({op: "asset", path, base64: chunks.join("")}, true);
  }
  export(format = "glb", options = {}) {
    const data = this.#call({...options, op: "export", format});
    return Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
  }
  reset() { this.#history = []; }
}
