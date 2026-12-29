/**
 * Native CLI execution helpers for the Node.js Scalpta API and HTTP bridge.
 * Uses node:child_process only (no third-party dependencies).
 */

import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS_TOPIC, canonicalUnit, normalizeFormat, parseDialect } from "./shared.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function looksLikePath(value) {
  return value.includes("/") || value.includes("\\") || value.startsWith(".");
}

export function resolveBin(options = {}) {
  const explicit = options.bin ?? process.env.SCALPTA_BIN;
  if (explicit) {
    return looksLikePath(String(explicit)) ? resolve(process.cwd(), String(explicit)) : String(explicit);
  }
  const names = process.platform === "win32" ? ["scalpta.exe", "scalpta"] : ["scalpta"];
  for (const name of names) {
    const candidate = join(HERE, "..", name);
    try {
      if (existsSync(candidate)) {
        if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
        return resolve(candidate);
      }
    } catch {
      // Keep looking.
    }
  }
  return "scalpta";
}

export function makeContext(options = {}) {
  const bin = resolveBin(options);
  const env = options.env ? { ...process.env, ...options.env } : process.env;
  if (options.fsRoot) {
    const fsRoot = resolve(options.cwd ? resolve(process.cwd(), options.cwd) : process.cwd(), String(options.fsRoot));
    return { bin, cwd: fsRoot, env, fsArgs: ["--fs-root", "."], fsRoot, allowFs: true };
  }
  const cwd = options.cwd ? resolve(process.cwd(), String(options.cwd)) : process.cwd();
  const allowFs = options.allowFs === true;
  return { bin, cwd, env, fsArgs: allowFs ? [] : ["--no-fs"], fsRoot: null, allowFs };
}

export function withAssetDir(ctx, dir) {
  return { ...ctx, cwd: dir, fsArgs: ["--fs-root", "."] };
}

function spawnCli(ctx, args, input) {
  const res = spawnSync(ctx.bin, args, {
    input: input == null ? undefined : String(input),
    encoding: "utf8",
    cwd: ctx.cwd,
    env: ctx.env,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      throw new Error(`scalpta binary not found: '${ctx.bin}' (set SCALPTA_BIN or pass { bin })`);
    }
    throw res.error;
  }
  return res;
}

export class CliError extends Error {
  constructor(message, { exitCode = 1, stdout = "", stderr = "" } = {}) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
    this.isInvariant = exitCode === 3;
  }
}

function failFromResult(res) {
  const raw = String(res.stderr || res.stdout || `scalpta exited with code ${res.status}`).trim();
  const message = raw.replace(/^ERR:\s*/, "") || `scalpta exited with code ${res.status}`;
  throw new CliError(message, { exitCode: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" });
}

function evalArgs(ctx, { strict = true, dialect = "pipe", unit = null } = {}) {
  const args = ["eval", "--json", "--dialect", parseDialect(dialect), strict ? "--strict" : "--no-strict"];
  if (unit != null) args.push("--unit", canonicalUnit(unit));
  args.push(...ctx.fsArgs);
  return args;
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

export function runEval(ctx, code, opts = {}) {
  const t0 = nowMs();
  const res = spawnCli(ctx, evalArgs(ctx, opts), code ?? "");
  const elapsedMs = nowMs() - t0;
  if (res.status !== 0) failFromResult(res);
  let raw;
  try {
    raw = JSON.parse(String(res.stdout).trim());
  } catch (err) {
    throw new Error(`failed to parse scalpta eval JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { raw, elapsedMs, stderr: res.stderr ?? "" };
}

export function runEvalWithOutput(ctx, code, opts = {}) {
  const format = normalizeFormat(opts.format ?? "glb");
  const outPath = opts.outPath;
  if (!outPath) throw new Error("runEvalWithOutput requires outPath");
  const args = evalArgs(ctx, opts);
  if (opts.scene) args.push("--scene");
  if (format === "png") {
    args.push("--render", outPath, "--size", String(opts.size ?? 512), "--view", String(opts.view ?? "quad"), "--mode", String(opts.mode ?? "shaded"));
  } else {
    args.push("--out", outPath);
  }
  const t0 = nowMs();
  const res = spawnCli(ctx, args, code ?? "");
  const elapsedMs = nowMs() - t0;
  if (res.status !== 0) failFromResult(res);
  let raw = null;
  const trimmed = String(res.stdout ?? "").trim();
  if (trimmed) {
    try {
      raw = JSON.parse(trimmed);
    } catch {
      raw = null;
    }
  }
  let bytes;
  try {
    bytes = readFileSync(outPath);
  } catch {
    throw new Error(`scalpta reported success but did not write '${outPath}'`);
  }
  return { raw, elapsedMs, bytes: new Uint8Array(bytes), stderr: res.stderr ?? "" };
}

export function specCli(ctx, { dialect = "pipe", gbnf = false, topic = null } = {}) {
  if (topic != null && String(topic).trim().toLowerCase() === "limits") {
    return LIMITS_TOPIC.trimEnd();
  }
  const args = ["spec"];
  if (topic != null) args.push("--topic", String(topic));
  else {
    if (gbnf) args.push("--gbnf");
    args.push("--dialect", parseDialect(dialect));
  }
  const res = spawnCli(ctx, args);
  if (res.status !== 0) failFromResult(res);
  return String(res.stdout ?? "").replace(/\n$/, "");
}

export function lintCli(ctx, code, opts = {}) {
  const args = ["lint", "--json", "--no-strict"];
  if (opts.dialect != null) args.push("--dialect", parseDialect(opts.dialect));
  if (opts.unit != null) args.push("--unit", canonicalUnit(opts.unit));
  if (opts.profile) args.push("--profile", String(opts.profile));
  if (opts.rawBox) args.push("--raw-box");
  if (opts.reportDisjoint) args.push("--report-disjoint");
  args.push(...ctx.fsArgs);
  const res = spawnCli(ctx, args, code ?? "");
  if (res.status !== 0) failFromResult(res);
  let raw;
  try {
    raw = JSON.parse(String(res.stdout).trim());
  } catch (err) {
    throw new Error(`failed to parse scalpta lint JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return raw;
}

export function tempDir(prefix = "scalpta-js-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupDir(dir) {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

export function writeAssetFiles(dir, assets) {
  for (const [name, bytes] of assets) {
    const safeName = String(name);
    if (!safeName || safeName.includes("\0")) throw new Error("invalid asset name");
    const target = resolve(dir, safeName);
    const rel = relative(dir, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`invalid asset name '${safeName}'`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

export function withTempDir(fn, prefix = "scalpta-js-") {
  const dir = tempDir(prefix);
  try {
    return fn(dir);
  } finally {
    cleanupDir(dir);
  }
}
