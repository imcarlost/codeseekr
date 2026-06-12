import type { EmbeddingProvider, CodeseekrConfig, Repo, SearchResult } from "./types.js";
import { Store } from "./storage/store.js";
import { type IndexResult, type ProgressFn } from "./indexer/indexer.js";
import { type SearchOptions } from "./search/hybrid.js";
export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
export type { IndexResult, IndexProgress, ProgressFn } from "./indexer/indexer.js";
export type { SearchOptions } from "./search/hybrid.js";
/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI and MCP server share. Works equally for a
 * single codebase or many repos under one index.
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
    /** Re-index every registered repo (incremental unless force). */
    reindexAll(opts?: {
        force?: boolean;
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
     * anything — that is what `codeseekr setup` / the `codeseekr_setup` tool do.
     * Indexing and search both embed text, so they require this to be true.
     */
    runtimeReady(): boolean;
    /** Whether at least one chunk has been indexed and is therefore searchable. */
    isIndexed(): boolean;
    close(): void;
}
