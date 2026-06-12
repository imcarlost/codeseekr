import type { EmbeddingProvider } from "../types.js";
import { type MlxEmbedderOptions } from "./mlx.js";
export interface WarmEmbedderOptions extends MlxEmbedderOptions {
    /** Idle TTL handed to the daemon: unload the model this long after the last call. */
    idleTimeoutMs: number;
}
/**
 * Embedding provider that talks to a shared warm daemon (see warmServer.ts):
 * it connects to a per-(dataDir, model) unix socket, spawning the daemon if no
 * one is serving yet, so the model is loaded once and reused across every CLI
 * invocation and the MCP server. `close()` only detaches — the daemon stays
 * resident until its own idle TTL. Falls back to a private in-process worker if
 * the daemon can't be reached.
 */
export declare class WarmEmbedder implements EmbeddingProvider {
    readonly name = "mlx-warm";
    readonly model: string;
    private readonly opts;
    private readonly socket;
    private conn?;
    private rl?;
    private ready?;
    private dim;
    private nextId;
    private readonly pending;
    private fallback?;
    constructor(opts: WarmEmbedderOptions);
    dimensions(): Promise<number>;
    embed(texts: string[]): Promise<number[][]>;
    private start;
    private connectOrSpawn;
    /** Open the socket and complete the ready/fatal handshake. */
    private connect;
    private onResponse;
    private request;
    private spawnDaemon;
    /** Connection dropped (daemon TTL'd out or errored): reset so the next call reconnects. */
    private onClose;
    close(): void;
}
