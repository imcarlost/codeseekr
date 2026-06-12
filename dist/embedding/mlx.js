import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { ensurePythonEnv } from "./pyenv.js";
/** Path to the persistent Python worker that drives the MLX runtime. */
const WORKER = fileURLToPath(new URL("./mlx_embed.py", import.meta.url));
/**
 * Local-first embedding provider that runs an MLX model natively on Apple
 * Silicon. It spawns a long-lived Python worker (mlx-embeddings), loads the
 * model once, and streams batches to it over newline-delimited JSON. No data
 * ever leaves the machine, and there is no server to manage.
 *
 * The default model is Qwen3-Embedding-0.6B (4-bit DWQ). Dimensionality is
 * reported by the worker at startup, so swapping models needs no code change.
 */
export class MlxEmbedder {
    name = "mlx";
    model;
    opts;
    proc;
    rl;
    ready;
    dim;
    nextId = 0;
    pending = new Map();
    stderr = "";
    constructor(opts) {
        this.opts = opts;
        this.model = opts.model;
    }
    async dimensions() {
        return this.start();
    }
    async embed(texts) {
        if (texts.length === 0)
            return [];
        await this.start();
        const out = [];
        const { batchSize } = this.opts;
        for (let i = 0; i < texts.length; i += batchSize) {
            out.push(...(await this.request(texts.slice(i, i + batchSize))));
        }
        return out;
    }
    /** Resolve a Python runtime, spawn the worker (once), and report its dim. */
    start() {
        if (this.ready)
            return this.ready;
        this.ready = new Promise((resolve, reject) => {
            let python;
            try {
                python = ensurePythonEnv({
                    python: this.opts.python,
                    dataDir: this.opts.dataDir,
                    autoSetup: this.opts.autoSetup,
                });
            }
            catch (err) {
                reject(err);
                return;
            }
            let proc;
            try {
                proc = spawn(python, [WORKER, this.model], {
                    stdio: ["pipe", "pipe", "pipe"],
                });
            }
            catch (err) {
                reject(new Error(`Failed to launch MLX worker via "${python}": ${err.message}`));
                return;
            }
            this.proc = proc;
            proc.stderr.setEncoding("utf8");
            proc.stderr.on("data", (d) => {
                this.stderr = (this.stderr + d).slice(-4000);
            });
            proc.on("error", (err) => {
                reject(new Error(`Could not start "${python}". Is Python installed? ${err.message}`));
                this.failAll(err);
            });
            proc.on("exit", (code) => {
                const err = new Error(`MLX worker exited (code ${code}). Ensure mlx-embeddings is installed ` +
                    `(pip install mlx-embeddings) on Apple Silicon.${this.stderr ? `\n${this.stderr.trim()}` : ""}`);
                reject(err); // no-op if already resolved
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
        if (!line)
            return;
        let msg;
        try {
            msg = JSON.parse(line);
        }
        catch {
            return; // ignore stray non-JSON output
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
            if (!p)
                return;
            this.pending.delete(msg.id);
            if (msg.error)
                p.reject(new Error(`MLX embed failed: ${msg.error}`));
            else
                p.resolve(msg.embeddings ?? []);
        }
    }
    /** Send one batch and await its embeddings. */
    request(batch) {
        return new Promise((resolve, reject) => {
            const id = this.nextId++;
            this.pending.set(id, { resolve, reject });
            const payload = JSON.stringify({ id, texts: batch, max_length: this.opts.maxLength });
            this.proc.stdin.write(payload + "\n", (err) => {
                if (err) {
                    this.pending.delete(id);
                    reject(err);
                }
            });
        });
    }
    failAll(err) {
        for (const p of this.pending.values())
            p.reject(err);
        this.pending.clear();
    }
    /** Stop the worker. Safe to call multiple times. */
    close() {
        this.rl?.close();
        this.proc?.stdin.end();
        this.proc?.kill();
    }
}
//# sourceMappingURL=mlx.js.map