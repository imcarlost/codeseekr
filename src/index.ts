import type { EmbeddingProvider, CodeseekrConfig, Repo, SearchResult } from "./types.js";
import { loadConfig, dbPath } from "./config.js";
import { Store } from "./storage/store.js";
import { createEmbedder } from "./embedding/index.js";
import { findReadyPython } from "./embedding/pyenv.js";
import { Indexer, type IndexResult, type ProgressFn } from "./indexer/indexer.js";
import { HybridSearch, type SearchOptions } from "./search/hybrid.js";

export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
export type { IndexResult, IndexProgress, ProgressFn } from "./indexer/indexer.js";
export type { SearchOptions } from "./search/hybrid.js";

/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI and MCP server share. Works equally for a
 * single codebase or many repos under one index.
 */
export class Codeseekr {
  readonly config: CodeseekrConfig;
  readonly store: Store;
  readonly embedder: EmbeddingProvider;
  private readonly indexer: Indexer;
  private readonly searcher: HybridSearch;

  constructor(config?: Partial<CodeseekrConfig>) {
    this.config = loadConfig(config);
    this.store = new Store(dbPath(this.config));
    this.embedder = createEmbedder(this.config);
    this.indexer = new Indexer(this.store, this.embedder, this.config);
    this.searcher = new HybridSearch(this.store, this.embedder, this.config);
  }

  /** Index or re-index a single repository path. */
  indexRepo(
    repoPath: string,
    opts: { name?: string; force?: boolean; onProgress?: ProgressFn } = {},
  ): Promise<IndexResult> {
    return this.indexer.indexRepo(repoPath, opts.name, opts.onProgress, { force: opts.force });
  }

  /** Re-index every registered repo (incremental unless force). */
  async reindexAll(opts: { force?: boolean; onProgress?: ProgressFn } = {}): Promise<IndexResult[]> {
    const results: IndexResult[] = [];
    for (const repo of this.store.listRepos()) {
      results.push(await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, { force: opts.force }));
    }
    return results;
  }

  search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
    return this.searcher.search(query, options);
  }

  /** Fetch full chunks by id (for expanding previewed search hits). */
  getChunks(ids: number[]) {
    const map = this.store.getChunks(ids);
    return ids.map((id) => map.get(id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
  }

  listRepos(): Repo[] {
    return this.store.listRepos();
  }

  removeRepo(nameOrPath: string): boolean {
    const repo = this.store.getRepoByName(nameOrPath) ?? this.store.getRepoByPath(nameOrPath);
    if (!repo) return false;
    this.store.removeRepo(repo.id);
    return true;
  }

  stats() {
    return this.store.stats();
  }

  /**
   * Whether the embedding runtime is provisioned (a Python interpreter can
   * import `mlx_embeddings`). Read-only: it never creates a venv or installs
   * anything — that is what `codeseekr setup` / the `codeseekr_setup` tool do.
   * Indexing and search both embed text, so they require this to be true.
   */
  runtimeReady(): boolean {
    return (
      findReadyPython({ python: this.config.embedding.python, dataDir: this.config.dataDir }) !== null
    );
  }

  /** Whether at least one chunk has been indexed and is therefore searchable. */
  isIndexed(): boolean {
    return this.store.stats().chunks > 0;
  }

  close(): void {
    this.embedder.close?.();
    this.store.close();
  }
}
