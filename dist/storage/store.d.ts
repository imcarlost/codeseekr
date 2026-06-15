import Database from "better-sqlite3";
import type { Chunk, Repo, StoredChunk } from "../types.js";
export interface DenseHit {
    chunkId: number;
    distance: number;
}
export interface SparseHit {
    chunkId: number;
    /** Raw bm25() score (more negative = better match). */
    score: number;
}
/**
 * Persistence for Codeseekr: repos, files (for incremental indexing),
 * code chunks, a vec0 dense-vector index, and an FTS5 BM25 index.
 */
export declare class Store {
    readonly db: Database.Database;
    private vectorReady;
    private dims;
    constructor(dbFile: string);
    private initSchema;
    getMeta(key: string): string | undefined;
    setMeta(key: string, value: string): void;
    /**
     * Create the dense-vector table for a given dimensionality (idempotent).
     * Records the embedding model + dims so we can detect mismatches later.
     */
    ensureVectorTable(dims: number, model?: string): void;
    upsertRepo(name: string, repoPath: string): Repo;
    getRepoByPath(repoPath: string): Repo | undefined;
    getRepoByName(name: string): Repo | undefined;
    listRepos(): Repo[];
    removeRepo(id: number): void;
    private mapRepo;
    /** Map of relPath -> hash for every file currently indexed in a repo. */
    getFileHashes(repoId: number): Map<string, string>;
    /**
     * Replace all chunks for one file: delete old chunk/vec/fts rows, then insert
     * the freshly chunked + embedded set. Runs in a single transaction.
     */
    replaceFileChunks(repoId: number, relPath: string, hash: string, mtime: number, chunks: Chunk[], embeddings: number[][]): void;
    /** Remove a file and its chunks (e.g. when deleted from disk). */
    deleteFile(repoId: number, relPath: string): void;
    private deleteFileRows;
    /** K nearest dense neighbors, optionally restricted to a set of repos. */
    denseSearch(queryVec: number[], k: number, repoIds?: number[]): DenseHit[];
    /** BM25 sparse search over content + symbol, optionally repo-restricted. */
    bm25Search(query: string, k: number, repoIds?: number[]): SparseHit[];
    getChunks(ids: number[]): Map<number, StoredChunk>;
    stats(): {
        repos: number;
        files: number;
        chunks: number;
        model?: string;
        dims?: number;
    };
    /** Per-repo inventory: file count, chunk count, and last-indexed timestamp. */
    repoStats(): {
        id: number;
        name: string;
        path: string;
        files: number;
        chunks: number;
        lastIndexedAt: number | null;
    }[];
    close(): void;
}
