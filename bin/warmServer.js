import { createRequire as __createRequire } from 'node:module';
if (typeof globalThis.require === 'undefined') globalThis.require = __createRequire(import.meta.url);

// src/embedding/warmServer.ts
import net from "node:net";
import fs2 from "node:fs";
import path3 from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { createInterface as createInterface2 } from "node:readline";

// src/embedding/mlx.ts
import { spawn } from "node:child_process";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { createInterface } from "node:readline";

// src/embedding/pyenv.ts
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
function lockfilePath() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "requirements.lock");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `codeseekr: bundled requirements.lock not found near ${fileURLToPath(import.meta.url)}. Reinstall the package \u2014 the pinned MLX runtime lockfile is missing.`
  );
}
var TARGET_PYTHON = [3, 12];
var MIN_PYTHON = [3, 10];
var PYTHON_CANDIDATES = ["python3.12"];
function pythonVersion(python) {
  const r = run(python, ["-c", "import sys; print(sys.version_info[0], sys.version_info[1])"]);
  if (r.status !== 0) return null;
  const parts = (r.stdout ?? "").trim().split(/\s+/).map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return [parts[0], parts[1]];
}
function meetsMin(v) {
  return v[0] > MIN_PYTHON[0] || v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1];
}
function resolvePython(preferred) {
  const tried = [];
  for (const cand of [preferred, ...PYTHON_CANDIDATES]) {
    const v = pythonVersion(cand);
    if (!v) continue;
    tried.push(`${cand} (${v[0]}.${v[1]})`);
    if (meetsMin(v)) return { python: cand, version: v };
  }
  return {
    error: `codeseekr pins its embedding runtime to Python ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}, but no python${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} was found.
` + (tried.length ? `  Interpreters detected: ${tried.join(", ")}
` : "") + `  The bundled requirements.lock is the exact macOS-arm64 / CPython ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} wheel closure, so the managed venv must be built with that interpreter.
  Fix: \`brew install python@${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}\`, or point CODESEEKR_PYTHON at a Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+ interpreter to override.`
  };
}
function ensurePythonEnv(opts) {
  const log2 = opts.log ?? ((m) => process.stderr.write(m + "\n"));
  const ready = findReadyPython(opts);
  if (ready) return ready;
  const venvDir = path.join(opts.dataDir, "pyenv");
  const venvPython = path.join(venvDir, "bin", "python");
  if (!opts.autoSetup) return opts.python;
  if (!fs.existsSync(venvPython)) {
    const resolved = resolvePython(opts.python);
    if (resolved.error) throw new Error(resolved.error);
    const [maj, min] = resolved.version;
    log2(`codeseekr: provisioning a Python ${maj}.${min} env for MLX embeddings at ${venvDir} \u2026`);
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const venv = run(resolved.python, ["-m", "venv", venvDir], 12e4);
    if (venv.status !== 0) {
      throw new Error(
        `Could not create a Python venv with "${resolved.python}". Install Python 3, or point CODESEEKR_PYTHON at one that has mlx-embeddings.
${venv.stderr ?? ""}`
      );
    }
  }
  run(venvPython, ["-m", "pip", "install", "-q", "--upgrade", "pip"], 3e5);
  const lock = lockfilePath();
  log2(`codeseekr: installing the pinned MLX runtime from ${path.basename(lock)} (first run only \u2014 this can take a few minutes) \u2026`);
  const pip = run(venvPython, ["-m", "pip", "install", "-q", "--no-deps", "-r", lock], 9e5);
  if (pip.signal === "SIGTERM") {
    throw new Error(
      `pip install timed out in ${venvDir} (likely dependency-resolution backtracking). Ensure the venv uses Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+.`
    );
  }
  if (pip.status !== 0) {
    throw new Error(`pip install failed in ${venvDir}:
${pip.stderr ?? ""}`);
  }
  if (!canImport(venvPython)) {
    throw new Error(`Installed packages but still cannot import mlx_embeddings from ${venvPython}.`);
  }
  log2("codeseekr: Python env ready.");
  return venvPython;
}
function findReadyPython(opts) {
  if (canImport(opts.python)) return opts.python;
  const venvPython = path.join(opts.dataDir, "pyenv", "bin", "python");
  if (canImport(venvPython)) return venvPython;
  return null;
}
function canImport(python) {
  return run(python, ["-c", "import mlx_embeddings"]).status === 0;
}
function run(cmd, args, timeoutMs) {
  return spawnSync(cmd, args, { encoding: "utf8", timeout: timeoutMs });
}

// src/embedding/warmSocket.ts
import path2 from "node:path";
import crypto from "node:crypto";
var DEFAULT_IDLE_MS = 18e4;
var JSON_SAFE_LINE_SEPARATORS = /[\u2028\u2029]/g;
function ndjson(value) {
  const json = JSON.stringify(value).replace(
    JSON_SAFE_LINE_SEPARATORS,
    (c) => c === "\u2028" ? "\\u2028" : "\\u2029"
  );
  return json + "\n";
}
function socketPathFor(dataDir, model) {
  const hash = crypto.createHash("sha256").update(model).digest("hex").slice(0, 8);
  return path2.join(dataDir, `embed-${hash}.sock`);
}

// src/embedding/mlx.ts
var WORKER = fileURLToPath2(new URL("./mlx_embed.py", import.meta.url));
var EMBED_BATCH_TIMEOUT_MS = 3e4;
var MlxEmbedder = class {
  name = "mlx";
  model;
  opts;
  proc;
  rl;
  ready;
  dim;
  nextId = 0;
  pending = /* @__PURE__ */ new Map();
  stderr = "";
  constructor(opts) {
    this.opts = opts;
    this.model = opts.model;
  }
  async dimensions() {
    return this.start();
  }
  async embed(texts) {
    if (texts.length === 0) return [];
    await this.start();
    const out = [];
    const { batchSize } = this.opts;
    for (let i = 0; i < texts.length; i += batchSize) {
      out.push(...await this.embedBatch(texts.slice(i, i + batchSize)));
    }
    return out;
  }
  /**
   * Embed one batch with a hard timeout. On timeout the worker is killed and
   * restarted, then the batch is retried once. This prevents a hung Python
   * process from stalling an entire index run indefinitely.
   */
  async embedBatch(batch) {
    const timeout = new Promise((_, reject) => {
      const t = setTimeout(
        () => reject(new Error(`MLX embed timed out after ${EMBED_BATCH_TIMEOUT_MS}ms`)),
        EMBED_BATCH_TIMEOUT_MS
      );
      t.unref();
    });
    const req = this.request(batch);
    req.catch(() => {
    });
    try {
      return await Promise.race([req, timeout]);
    } catch (err) {
      if (!err.message.includes("timed out")) throw err;
      await this.restartWorker();
      return this.request(batch);
    }
  }
  /** Resolve a Python runtime, spawn the worker (once), and report its dim. */
  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let python;
      try {
        python = ensurePythonEnv({
          python: this.opts.python,
          dataDir: this.opts.dataDir,
          autoSetup: this.opts.autoSetup
        });
      } catch (err) {
        reject(err);
        return;
      }
      let proc;
      try {
        proc = spawn(python, [WORKER, this.model], {
          stdio: ["pipe", "pipe", "pipe"]
        });
      } catch (err) {
        reject(new Error(`Failed to launch MLX worker via "${python}": ${err.message}`));
        return;
      }
      this.proc = proc;
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (d) => {
        this.stderr = (this.stderr + d).slice(-4e3);
      });
      proc.on("error", (err) => {
        reject(new Error(`Could not start "${python}". Is Python installed? ${err.message}`));
        this.failAll(err);
      });
      proc.on("exit", (code) => {
        const err = new Error(
          `MLX worker exited (code ${code}). Ensure mlx-embeddings is installed (pip install mlx-embeddings) on Apple Silicon.${this.stderr ? `
${this.stderr.trim()}` : ""}`
        );
        reject(err);
        this.failAll(err);
      });
      this.rl = createInterface({ input: proc.stdout });
      this.rl.on("line", (line) => this.onLine(line, resolve, reject));
    });
    return this.ready;
  }
  /** Handle one line from the worker: the ready/fatal handshake or a response. */
  onLine(line, ready, fail) {
    line = line.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "fatal") {
      fail(new Error(msg.error ?? "MLX worker failed to start"));
      return;
    }
    if (msg.type === "ready") {
      this.dim = msg.dim ?? 0;
      ready(this.dim);
      return;
    }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`MLX embed failed: ${msg.error}`));
      else p.resolve(msg.embeddings ?? []);
    }
  }
  /** Send one batch and await its embeddings. */
  request(batch) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = ndjson({ id, texts: batch, max_length: this.opts.maxLength });
      this.proc.stdin.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }
  /** Kill the hung worker and spawn a fresh one, ready to accept requests. */
  async restartWorker() {
    this.rl?.close();
    this.proc?.kill();
    this.failAll(new Error("MLX worker restarting after timeout"));
    this.proc = void 0;
    this.rl = void 0;
    this.ready = void 0;
    this.stderr = "";
    await this.start();
  }
  failAll(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
  /** Stop the worker. Safe to call multiple times. */
  close() {
    this.rl?.close();
    this.proc?.stdin.end();
    this.proc?.kill();
  }
};

// src/embedding/warmServer.ts
async function runWarmServer(args, deps = {}) {
  const exit = deps.exit ?? ((code) => process.exit(code));
  fs2.mkdirSync(args.dataDir, { recursive: true });
  if (await isLive(args.socket)) {
    log(args, "another daemon already live \u2014 exiting");
    return;
  }
  try {
    fs2.unlinkSync(args.socket);
  } catch {
  }
  const embedder = deps.makeEmbedder ? deps.makeEmbedder(args) : new MlxEmbedder({
    model: args.model,
    python: args.python,
    batchSize: args.batchSize,
    maxLength: args.maxLength,
    dataDir: args.dataDir,
    autoSetup: args.autoSetup
  });
  const modelReady = embedder.dimensions();
  modelReady.catch((err) => {
    log(args, `model load failed: ${err.message}`);
    setTimeout(() => exit(1), 1e3);
  });
  let inFlight = 0;
  let connections = 0;
  let idleTimer;
  const shutdown = () => {
    if (connections > 0 || inFlight > 0) return armIdle();
    log(args, `idle timeout \u2014 no clients connected for ${args.idleMs}ms; unloading model and exiting`);
    try {
      embedder.close();
    } catch {
    }
    cleanup();
    exit(0);
  };
  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = void 0;
  };
  const armIdle = () => {
    clearIdle();
    if (connections > 0 || inFlight > 0) return;
    idleTimer = setTimeout(shutdown, args.idleMs);
  };
  const server = net.createServer((sock) => {
    sock.setEncoding("utf8");
    connections++;
    clearIdle();
    let counted = true;
    const dropped = () => {
      if (!counted) return;
      counted = false;
      connections--;
      armIdle();
    };
    modelReady.then(
      (dim) => sock.write(ndjson({ type: "ready", dim, model: args.model })),
      (err) => {
        sock.write(ndjson({ type: "fatal", error: err.message }));
        sock.end();
      }
    );
    const rl = createInterface2({ input: sock });
    rl.on("line", async (line) => {
      line = line.trim();
      if (!line) return;
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        return;
      }
      clearIdle();
      inFlight++;
      try {
        const embeddings = await embedder.embed(req.texts ?? []);
        sock.write(ndjson({ id: req.id, embeddings }));
      } catch (err) {
        sock.write(ndjson({ id: req.id, error: err.message }));
      } finally {
        inFlight--;
        armIdle();
      }
    });
    sock.on("error", () => {
    });
    sock.on("close", dropped);
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      log(args, "lost bind race \u2014 exiting");
      exit(0);
      return;
    }
    log(args, `server error: ${err.message}`);
    exit(1);
  });
  const cleanup = () => {
    try {
      server.close();
    } catch {
    }
    try {
      fs2.unlinkSync(args.socket);
    } catch {
    }
  };
  process.on("SIGTERM", () => {
    cleanup();
    exit(0);
  });
  process.on("exit", cleanup);
  server.listen(args.socket, () => {
    log(args, `listening on ${args.socket} (idle ${args.idleMs}ms, armed only when no client is connected)`);
    armIdle();
  });
}
function isLive(socket) {
  return new Promise((resolve) => {
    const c = net.connect(socket);
    const done = (v) => {
      c.destroy();
      resolve(v);
    };
    c.once("connect", () => done(true));
    c.once("error", () => resolve(false));
    setTimeout(() => done(false), 500);
  });
}
function log(args, msg) {
  try {
    fs2.appendFileSync(
      path3.join(args.dataDir, "embed-daemon.log"),
      `[${(/* @__PURE__ */ new Date()).toISOString()}] ${msg}
`
    );
  } catch {
  }
}
function parseArgs(argv) {
  const m = /* @__PURE__ */ new Map();
  for (let i = 0; i < argv.length - 1; i += 2) m.set(argv[i].replace(/^--/, ""), argv[i + 1]);
  return {
    socket: m.get("socket"),
    model: m.get("model"),
    python: m.get("python") ?? "python3",
    dataDir: m.get("data-dir"),
    autoSetup: m.get("auto-setup") !== "false",
    batchSize: Number(m.get("batch-size") ?? 16),
    maxLength: Number(m.get("max-length") ?? 1024),
    idleMs: Number(m.get("idle-ms") ?? DEFAULT_IDLE_MS)
  };
}
if (process.argv[1] && fileURLToPath3(import.meta.url) === process.argv[1]) {
  runWarmServer(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
export {
  DEFAULT_IDLE_MS,
  runWarmServer,
  socketPathFor
};
