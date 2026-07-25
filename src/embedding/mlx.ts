import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface, type Interface } from "node:readline";
import type { EmbeddingProvider } from "../types.js";
import { ensurePythonEnv } from "./pyenv.js";
import { ndjson } from "./warmSocket.js";

/** Settings the embedder needs to find or provision its Python runtime. */
export interface MlxEmbedderOptions {
  model: string;
  python: string;
  batchSize: number;
  maxLength: number;
  /** Index data dir, used to host a managed venv when one must be provisioned. */
  dataDir: string;
  /** Allow auto-creating a venv + installing mlx-embeddings on first use. */
  autoSetup: boolean;
}

/** Path to the persistent Python worker that drives the MLX runtime. */
const WORKER = fileURLToPath(new URL("./mlx_embed.py", import.meta.url));

// If the Python worker does not respond within this window the batch is
// considered hung. The worker is killed, restarted, and the batch retried once.
const EMBED_BATCH_TIMEOUT_MS = 30_000;

interface Pending {
  resolve: (v: number[][]) => void;
  reject: (e: Error) => void;
}

/**
 * Local-first embedding provider that runs an MLX model natively on Apple
 * Silicon. It spawns a long-lived Python worker (mlx-embeddings), loads the
 * model once, and streams batches to it over newline-delimited JSON. No data
 * ever leaves the machine, and there is no server to manage.
 *
 * The default model is EmbeddingGemma-300m (6-bit). Dimensionality is
 * reported by the worker at startup, so swapping models needs no code change.
 */
export class MlxEmbedder implements EmbeddingProvider {
  readonly name = "mlx";
  readonly model: string;
  private readonly opts: MlxEmbedderOptions;
  private proc?: ChildProcessWithoutNullStreams;
  private rl?: Interface;
  private ready?: Promise<number>;
  private dim?: number;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private stderr = "";

  constructor(opts: MlxEmbedderOptions) {
    this.opts = opts;
    this.model = opts.model;
  }

  async dimensions(): Promise<number> {
    return this.start();
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    await this.start();
    const out: number[][] = [];
    const { batchSize } = this.opts;
    for (let i = 0; i < texts.length; i += batchSize) {
      out.push(...(await this.embedBatch(texts.slice(i, i + batchSize))));
    }
    return out;
  }

  /**
   * Embed one batch with a hard timeout. On timeout the worker is killed and
   * restarted, then the batch is retried once. This prevents a hung Python
   * process from stalling an entire index run indefinitely.
   */
  private async embedBatch(batch: string[]): Promise<number[][]> {
    const timeout = new Promise<never>((_, reject) => {
      // unref() so this timer doesn't keep the process alive after a normal
      // (non-hung) search or index run completes.
      const t = setTimeout(
        () => reject(new Error(`MLX embed timed out after ${EMBED_BATCH_TIMEOUT_MS}ms`)),
        EMBED_BATCH_TIMEOUT_MS,
      );
      t.unref();
    });
    // Attach a no-op catch so that if the timeout wins and the request later
    // rejects (e.g. from failAll during restart), it doesn't surface as an
    // unhandled rejection.
    const req = this.request(batch);
    req.catch(() => {});
    try {
      return await Promise.race([req, timeout]);
    } catch (err) {
      if (!(err as Error).message.includes("timed out")) throw err;
      await this.restartWorker();
      return this.request(batch);
    }
  }

  /** Resolve a Python runtime, spawn the worker (once), and report its dim. */
  private start(): Promise<number> {
    if (this.ready) return this.ready;
    this.ready = new Promise<number>((resolve, reject) => {
      let python: string;
      try {
        python = ensurePythonEnv({
          python: this.opts.python,
          dataDir: this.opts.dataDir,
          autoSetup: this.opts.autoSetup,
        });
      } catch (err) {
        reject(err as Error);
        return;
      }
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = spawn(python, [WORKER, this.model], {
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        reject(new Error(`Failed to launch MLX worker via "${python}": ${(err as Error).message}`));
        return;
      }
      this.proc = proc;
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (d: string) => {
        this.stderr = (this.stderr + d).slice(-4000);
      });
      proc.on("error", (err) => {
        reject(new Error(`Could not start "${python}". Is Python installed? ${err.message}`));
        this.failAll(err);
      });
      proc.on("exit", (code) => {
        const err = new Error(
          `MLX worker exited (code ${code}). Ensure mlx-embeddings is installed ` +
            `(pip install mlx-embeddings) on Apple Silicon.${this.stderr ? `\n${this.stderr.trim()}` : ""}`,
        );
        reject(err); // no-op if already resolved
        this.failAll(err);
      });

      this.rl = createInterface({ input: proc.stdout });
      this.rl.on("line", (line) => this.onLine(line, resolve, reject));
    });
    return this.ready;
  }

  /** Handle one line from the worker: the ready/fatal handshake or a response. */
  private onLine(line: string, ready: (d: number) => void, fail: (e: Error) => void): void {
    line = line.trim();
    if (!line) return;
    let msg: { type?: string; dim?: number; error?: string; id?: number; embeddings?: number[][] };
    try {
      msg = JSON.parse(line);
    } catch {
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
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`MLX embed failed: ${msg.error}`));
      else p.resolve(msg.embeddings ?? []);
    }
  }

  /** Send one batch and await its embeddings. */
  private request(batch: string[]): Promise<number[][]> {
    return new Promise<number[][]>((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      // Python's readline splits on "\n" alone, so this frame is safe either
      // way — but keeping one serializer for every NDJSON hop means a chunk
      // that survives the daemon can't trip the in-process worker instead.
      const payload = ndjson({ id, texts: batch, max_length: this.opts.maxLength });
      this.proc!.stdin.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  /** Kill the hung worker and spawn a fresh one, ready to accept requests. */
  private async restartWorker(): Promise<void> {
    this.rl?.close();
    this.proc?.kill();
    this.failAll(new Error("MLX worker restarting after timeout"));
    this.proc = undefined;
    this.rl = undefined;
    this.ready = undefined;
    this.stderr = "";
    await this.start();
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  /** Stop the worker. Safe to call multiple times. */
  close(): void {
    this.rl?.close();
    this.proc?.stdin.end();
    this.proc?.kill();
  }
}
