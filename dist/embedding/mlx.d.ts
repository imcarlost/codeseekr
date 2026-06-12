import type { EmbeddingProvider } from "../types.js";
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
/**
 * Local-first embedding provider that runs an MLX model natively on Apple
 * Silicon. It spawns a long-lived Python worker (mlx-embeddings), loads the
 * model once, and streams batches to it over newline-delimited JSON. No data
 * ever leaves the machine, and there is no server to manage.
 *
 * The default model is Qwen3-Embedding-0.6B (4-bit DWQ). Dimensionality is
 * reported by the worker at startup, so swapping models needs no code change.
 */
export declare class MlxEmbedder implements EmbeddingProvider {
    readonly name = "mlx";
    readonly model: string;
    private readonly opts;
    private proc?;
    private rl?;
    private ready?;
    private dim?;
    private nextId;
    private readonly pending;
    private stderr;
    constructor(opts: MlxEmbedderOptions);
    dimensions(): Promise<number>;
    embed(texts: string[]): Promise<number[][]>;
    /** Resolve a Python runtime, spawn the worker (once), and report its dim. */
    private start;
    /** Handle one line from the worker: the ready/fatal handshake or a response. */
    private onLine;
    /** Send one batch and await its embeddings. */
    private request;
    private failAll;
    /** Stop the worker. Safe to call multiple times. */
    close(): void;
}
