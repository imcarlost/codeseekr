import { loadConfig, dbPath } from "./config.js";
import { Store } from "./storage/store.js";
import { createEmbedder } from "./embedding/index.js";
import { findReadyPython } from "./embedding/pyenv.js";
import { Indexer } from "./indexer/indexer.js";
import { HybridSearch } from "./search/hybrid.js";
export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI and MCP server share. Works equally for a
 * single codebase or many repos under one index.
 */
export class Codeseekr {
    config;
    store;
    embedder;
    indexer;
    searcher;
    constructor(config) {
        this.config = loadConfig(config);
        this.store = new Store(dbPath(this.config));
        this.embedder = createEmbedder(this.config);
        this.indexer = new Indexer(this.store, this.embedder, this.config);
        this.searcher = new HybridSearch(this.store, this.embedder, this.config);
    }
    /** Index or re-index a single repository path. */
    indexRepo(repoPath, opts = {}) {
        return this.indexer.indexRepo(repoPath, opts.name, opts.onProgress, { force: opts.force });
    }
    /** Re-index every registered repo (incremental unless force). */
    async reindexAll(opts = {}) {
        const results = [];
        for (const repo of this.store.listRepos()) {
            results.push(await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, { force: opts.force }));
        }
        return results;
    }
    search(query, options) {
        return this.searcher.search(query, options);
    }
    /** Fetch full chunks by id (for expanding previewed search hits). */
    getChunks(ids) {
        const map = this.store.getChunks(ids);
        return ids.map((id) => map.get(id)).filter((c) => c !== undefined);
    }
    listRepos() {
        return this.store.listRepos();
    }
    removeRepo(nameOrPath) {
        const repo = this.store.getRepoByName(nameOrPath) ?? this.store.getRepoByPath(nameOrPath);
        if (!repo)
            return false;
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
    runtimeReady() {
        return (findReadyPython({ python: this.config.embedding.python, dataDir: this.config.dataDir }) !== null);
    }
    /** Whether at least one chunk has been indexed and is therefore searchable. */
    isIndexed() {
        return this.store.stats().chunks > 0;
    }
    close() {
        this.embedder.close?.();
        this.store.close();
    }
}
//# sourceMappingURL=index.js.map