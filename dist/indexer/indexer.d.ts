import type { EmbeddingProvider, CodeseekrConfig, Repo } from "../types.js";
import type { Store } from "../storage/store.js";
export interface IndexProgress {
    phase: "scan" | "embed" | "done";
    repo: string;
    /** Files processed so far in the changed-set. */
    filesDone: number;
    filesTotal: number;
    chunks: number;
    currentFile?: string;
}
export interface IndexResult {
    repo: Repo;
    filesScanned: number;
    filesChanged: number;
    filesDeleted: number;
    chunks: number;
    skipped: number;
}
/** Outcome of a read-only drift check (no embedding). */
export interface DriftResult {
    repo: Repo;
    /** Files currently on disk under the repo. */
    scanned: number;
    /** Files new or whose content hash differs from the index. */
    changed: number;
    /** Files in the index but no longer on disk. */
    deleted: number;
}
export type ProgressFn = (p: IndexProgress) => void;
/**
 * Indexes repositories into the store: walks files, detects changes by content
 * hash (incremental), chunks via AST, embeds, and persists. Unchanged files are
 * skipped; files removed from disk are pruned from the index.
 */
export declare class Indexer {
    private readonly store;
    private readonly embedder;
    private readonly cfg;
    constructor(store: Store, embedder: EmbeddingProvider, cfg: CodeseekrConfig);
    /** Index (or re-index) a repository rooted at `repoPath`. */
    indexRepo(repoPath: string, name?: string, onProgress?: ProgressFn, opts?: {
        force?: boolean;
    }): Promise<IndexResult>;
    /**
     * Compute index drift for an already-registered repo without embedding:
     * how many files are new or changed, and how many were deleted from disk.
     * Read-only — it walks and hashes but never writes. Backs `reindex --dry-run`
     * and the `doctor` staleness check.
     */
    checkRepo(repo: Repo): DriftResult;
}
