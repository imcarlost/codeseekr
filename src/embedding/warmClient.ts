import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface, type Interface } from "node:readline";
import type { EmbeddingProvider } from "../types.js";
import { MlxEmbedder, type MlxEmbedderOptions } from "./mlx.js";
import { socketPathFor } from "./warmSocket.js";

const SERVER = fileURLToPath(new URL("./warmServer.js", import.meta.url));

// Maximum time to wait for the daemon to complete the ready handshake on each
// connect attempt. Keeps a hung/stale daemon from blocking the 45s spawn loop.
const HANDSHAKE_TIMEOUT_MS = 5_000;
// Maximum time to wait for one embed batch response from the daemon. If the
// daemon's Python worker is hung (e.g. from a previous interrupted run), this
// fires, the connection is torn down, and the batch is retried with a fresh one.
const WARM_BATCH_TIMEOUT_MS = 30_000;

export interface WarmEmbedderOptions extends MlxEmbedderOptions {
  /** Idle TTL handed to the daemon: unload the model this long after the last call. */
  idleTimeoutMs: number;
}

interface Pending {
  resolve: (v: number[][]) => void;
  reject: (e: Error) => void;
}

/**
 * Embedding provider that talks to a shared warm daemon (see warmServer.ts):
 * it connects to a per-(dataDir, model) unix socket, spawning the daemon if no
 * one is serving yet, so the model is loaded once and reused across every CLI
 * invocation. `close()` only detaches — the daemon stays
 * resident until its own idle TTL. Falls back to a private in-process worker if
 * the daemon can't be reached.
 */
export class WarmEmbedder implements EmbeddingProvider {
  readonly name = "mlx-warm";
  readonly model: string;
  private readonly opts: WarmEmbedderOptions;
  private readonly socket: string;
  private conn?: net.Socket;
  private rl?: Interface;
  private ready?: Promise<number>;
  private dim = 0;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private fallback?: MlxEmbedder;

  constructor(opts: WarmEmbedderOptions) {
    this.opts = opts;
    this.model = opts.model;
    this.socket = socketPathFor(opts.dataDir, opts.model);
  }

  dimensions(): Promise<number> {
    return this.start();
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    await this.start();
    if (this.fallback) return this.fallback.embed(texts);
    const out: number[][] = [];
    const { batchSize } = this.opts;
    for (let i = 0; i < texts.length; i += batchSize) {
      out.push(...(await this.requestWithRetry(texts.slice(i, i + batchSize))));
    }
    return out;
  }

  /**
   * Send one batch, transparently reconnecting if the daemon dropped the socket
   * mid-index (e.g. it idle-timed-out or crashed between batches). A hard
   * per-batch timeout ensures a hung daemon (Python worker stuck from a previous
   * interrupted run) can't stall the whole index indefinitely.
   */
  private async requestWithRetry(batch: string[], attempt = 0): Promise<number[][]> {
    try {
      if (!this.conn && !this.fallback) await this.start();
      if (this.fallback) return await this.fallback.embed(batch);
      const req = this.request(batch);
      // Prevent the original request promise from surfacing as an unhandled
      // rejection if the timeout wins and we teardown the connection below.
      req.catch(() => {});
      const timeout = new Promise<never>((_, reject) => {
        // unref() so this timer doesn't keep the process alive after a normal
        // (non-hung) search or index run completes.
        const t = setTimeout(
          () => reject(new Error(`warm embed timed out after ${WARM_BATCH_TIMEOUT_MS}ms`)),
          WARM_BATCH_TIMEOUT_MS,
        );
        t.unref();
      });
      return await Promise.race([req, timeout]);
    } catch (err) {
      if (attempt >= 2) throw err;
      // Tear down the connection so the next attempt reconnects to a fresh daemon.
      this.conn?.destroy();
      this.ready = undefined;
      await delay(250 * (attempt + 1));
      return this.requestWithRetry(batch, attempt + 1);
    }
  }

  private start(): Promise<number> {
    if (this.ready) return this.ready;
    this.ready = this.connectOrSpawn().catch(() => {
      // Daemon unavailable (non-Apple-Silicon, model error, etc.) — degrade to
      // a private in-process worker so search still works.
      this.fallback = new MlxEmbedder(this.opts);
      return this.fallback.dimensions();
    });
    return this.ready;
  }

  private async connectOrSpawn(): Promise<number> {
    try {
      return await this.connect();
    } catch {
      /* no daemon yet — spawn one and wait for it to load the model */
    }
    this.spawnDaemon();
    const deadline = Date.now() + 45_000;
    let lastErr: unknown;
    while (Date.now() < deadline) {
      await delay(300);
      try {
        return await this.connect();
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("warm embedding daemon did not start");
  }

  /** Open the socket and complete the ready/fatal handshake. */
  private connect(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      let handshook = false;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      // If the daemon is alive but its Python worker is hung, it will accept the
      // connection but never send 'ready'. Bound the wait so connectOrSpawn()'s
      // 45s deadline actually fires instead of stalling here indefinitely.
      const timer = setTimeout(
        () => finish(() => { c.destroy(); reject(new Error("handshake timeout")); }),
        HANDSHAKE_TIMEOUT_MS,
      );

      const c = net.connect(this.socket);
      c.setEncoding("utf8");
      // Connect failures (ENOENT when no daemon yet) land here before any
      // readline exists, so nothing re-emits an unhandled error.
      const onConnectError = (e: Error) => {
        if (handshook) return;
        finish(() => { c.destroy(); reject(e); });
      };
      c.once("error", onConnectError);
      // If the daemon crashes after accept but before sending 'ready', the socket
      // closes without any message — reject instead of leaking the promise.
      c.once("close", () => {
        if (!handshook) finish(() => reject(new Error("connection closed before handshake")));
      });
      c.once("connect", () => {
        const rl = createInterface({ input: c });
        rl.on("error", () => {
          /* socket 'error'/'close' drive lifecycle; don't let rl throw */
        });
        rl.on("line", (line) => {
          line = line.trim();
          if (!line) return;
          let msg: { type?: string; dim?: number; model?: string; id?: number; error?: string; embeddings?: number[][] };
          try {
            msg = JSON.parse(line);
          } catch {
            return;
          }
          if (!handshook) {
            if (msg.type === "fatal") {
              finish(() => { c.destroy(); reject(new Error(msg.error ?? "daemon fatal")); });
              return;
            }
            if (msg.type !== "ready") return;
            if (msg.model && msg.model !== this.model) {
              finish(() => { c.destroy(); reject(new Error(`daemon serves ${msg.model}, wanted ${this.model}`)); });
              return;
            }
            handshook = true;
            this.conn = c;
            this.rl = rl;
            this.dim = msg.dim ?? 0;
            c.removeListener("error", onConnectError);
            c.on("error", (e) => this.onClose(e));
            c.on("close", () => this.onClose(new Error("warm embedding connection closed")));
            finish(() => resolve(this.dim));
            return;
          }
          this.onResponse(msg);
        });
      });
    });
  }

  private onResponse(msg: { id?: number; error?: string; embeddings?: number[][] }): void {
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`warm embed failed: ${msg.error}`));
    else p.resolve(msg.embeddings ?? []);
  }

  private request(batch: string[]): Promise<number[][]> {
    return new Promise<number[][]>((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ id, texts: batch, max_length: this.opts.maxLength });
      this.conn!.write(payload + "\n", (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  private spawnDaemon(): void {
    const child = spawn(
      process.execPath,
      [
        SERVER,
        "--socket", this.socket,
        "--model", this.model,
        "--python", this.opts.python,
        "--data-dir", this.opts.dataDir,
        "--auto-setup", String(this.opts.autoSetup),
        "--batch-size", String(this.opts.batchSize),
        "--max-length", String(this.opts.maxLength),
        "--idle-ms", String(this.opts.idleTimeoutMs),
      ],
      { detached: true, stdio: "ignore" },
    );
    child.unref(); // let this client exit while the daemon keeps running
  }

  /** Connection dropped (daemon TTL'd out or errored): reset so the next call reconnects. */
  private onClose(err: Error): void {
    this.conn = undefined;
    this.rl = undefined;
    this.ready = undefined;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  close(): void {
    // Detach from the daemon but leave it running so it stays warm for the next
    // call; only a private fallback worker is ours to stop.
    this.rl?.close();
    this.conn?.destroy();
    this.conn = undefined;
    this.fallback?.close();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
