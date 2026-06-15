import type { EmbeddingProvider, CodeseekrConfig, Repo, SearchResult } from "./types.js";
import { Store } from "./storage/store.js";
import { type IndexResult, type DriftResult, type ProgressFn } from "./indexer/indexer.js";
import { type SearchOptions } from "./search/hybrid.js";
export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
export type { IndexResult, DriftResult, IndexProgress, ProgressFn } from "./indexer/indexer.js";
export type { SearchOptions } from "./search/hybrid.js";
/** A machine-readable snapshot of the index for agents (`status --json`). */
export interface StatusReport {
    runtimeReady: boolean;
    isIndexed: boolean;
    repos: {
        name: string;
        path: string;
        files: number;
        chunks: number;
        lastIndexedAt: number | null;
    }[];
    model?: string;
    dims?: number;
    dataDir: string;
}
/** Result of a single doctor check. */
export interface DoctorCheck {
    ok: boolean;
    detail: string;
}
/**
 * Health report for `codeseekr doctor`. `code` is the process exit code and the
 * single source of truth for an agent's branching:
 *   0 ready · 10 platform unsupported · 20 runtime not provisioned ·
 *   30 nothing indexed · 40 index stale.
 */
export interface Diagnostic {
    ok: boolean;
    code: 0 | 10 | 20 | 30 | 40;
    status: string;
    /** Suggested next command when not ready. */
    next?: string;
    checks: {
        platform: DoctorCheck;
        node: DoctorCheck;
        python: DoctorCheck;
        runtime: DoctorCheck;
        index: DoctorCheck;
        stale: DoctorCheck;
    };
}
/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI drives. Works equally for a single codebase or
 * many repos under one index.
 */
export declare class Codeseekr {
    readonly config: CodeseekrConfig;
    readonly store: Store;
    readonly embedder: EmbeddingProvider;
    private readonly indexer;
    private readonly searcher;
    constructor(config?: Partial<CodeseekrConfig>);
    /** Index or re-index a single repository path. */
    indexRepo(repoPath: string, opts?: {
        name?: string;
        force?: boolean;
        onProgress?: ProgressFn;
    }): Promise<IndexResult>;
    /** Re-index registered repos (incremental unless force); scope with `repos`. */
    reindexAll(opts?: {
        force?: boolean;
        repos?: string[];
        onProgress?: ProgressFn;
    }): Promise<IndexResult[]>;
    search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
    /** Fetch full chunks by id (for expanding previewed search hits). */
    getChunks(ids: number[]): import("./types.js").StoredChunk[];
    listRepos(): Repo[];
    removeRepo(nameOrPath: string): boolean;
    stats(): {
        repos: number;
        files: number;
        chunks: number;
        model?: string;
        dims?: number;
    };
    /**
     * Whether the embedding runtime is provisioned (a Python interpreter can
     * import `mlx_embeddings`). Read-only: it never creates a venv or installs
     * anything — that is what `codeseekr setup` does.
     * Indexing and search both embed text, so they require this to be true.
     */
    runtimeReady(): boolean;
    /** Whether at least one chunk has been indexed and is therefore searchable. */
    isIndexed(): boolean;
    /** Resolve repo names/paths to Repo records; empty/undefined → all repos. */
    private resolveRepos;
    /** Machine-readable index snapshot (no model load). Backs `status --json`. */
    statusReport(): StatusReport;
    /**
     * Read-only drift check across registered repos (no embedding). Pass repo
     * names/paths to scope; empty checks all. Backs `reindex --dry-run`.
     */
    checkStale(opts?: {
        repos?: string[];
    }): DriftResult[];
    /**
     * Aggregate health probe for agents. Never loads the model or mutates state.
     * `code` (mirrored as the process exit code by the CLI) is the contract:
     * 0 ready · 10 platform unsupported · 20 runtime missing · 30 not indexed ·
     * 40 stale.
     */
    doctor(opts?: {
        repos?: string[];
    }): Diagnostic;
    close(): void;
}
