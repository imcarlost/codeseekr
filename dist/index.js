import { loadConfig, dbPath } from "./config.js";
import { Store } from "./storage/store.js";
import { createEmbedder } from "./embedding/index.js";
import { findReadyPython, pythonVersion } from "./embedding/pyenv.js";
import { Indexer } from "./indexer/indexer.js";
import { HybridSearch } from "./search/hybrid.js";
export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI drives. Works equally for a single codebase or
 * many repos under one index.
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
    /** Re-index registered repos (incremental unless force); scope with `repos`. */
    async reindexAll(opts = {}) {
        const results = [];
        for (const repo of this.resolveRepos(opts.repos)) {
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
     * anything — that is what `codeseekr setup` does.
     * Indexing and search both embed text, so they require this to be true.
     */
    runtimeReady() {
        return (findReadyPython({ python: this.config.embedding.python, dataDir: this.config.dataDir }) !== null);
    }
    /** Whether at least one chunk has been indexed and is therefore searchable. */
    isIndexed() {
        return this.store.stats().chunks > 0;
    }
    /** Resolve repo names/paths to Repo records; empty/undefined → all repos. */
    resolveRepos(names) {
        if (!names || names.length === 0)
            return this.store.listRepos();
        const out = [];
        for (const n of names) {
            const repo = this.store.getRepoByName(n) ?? this.store.getRepoByPath(n);
            if (repo)
                out.push(repo);
        }
        return out;
    }
    /** Machine-readable index snapshot (no model load). Backs `status --json`. */
    statusReport() {
        const s = this.store.stats();
        return {
            runtimeReady: this.runtimeReady(),
            isIndexed: s.chunks > 0,
            repos: this.store.repoStats().map(({ name, path, files, chunks, lastIndexedAt }) => ({
                name,
                path,
                files,
                chunks,
                lastIndexedAt,
            })),
            model: s.model,
            dims: s.dims,
            dataDir: this.config.dataDir,
        };
    }
    /**
     * Read-only drift check across registered repos (no embedding). Pass repo
     * names/paths to scope; empty checks all. Backs `reindex --dry-run`.
     */
    checkStale(opts = {}) {
        return this.resolveRepos(opts.repos).map((repo) => this.indexer.checkRepo(repo));
    }
    /**
     * Aggregate health probe for agents. Never loads the model or mutates state.
     * `code` (mirrored as the process exit code by the CLI) is the contract:
     * 0 ready · 10 platform unsupported · 20 runtime missing · 30 not indexed ·
     * 40 stale.
     */
    doctor(opts = {}) {
        const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
        const platform = {
            ok: appleSilicon,
            detail: appleSilicon
                ? `${process.platform}/${process.arch}`
                : `${process.platform}/${process.arch} — codeseekr requires Apple Silicon (darwin/arm64)`,
        };
        const nodeMajor = Number(process.versions.node.split(".")[0]);
        const node = {
            ok: nodeMajor >= 20,
            detail: nodeMajor >= 20 ? `node ${process.versions.node}` : `node ${process.versions.node} — requires ≥ 20`,
        };
        const pyVer = pythonVersion(this.config.embedding.python);
        const python = {
            ok: pyVer !== null,
            detail: pyVer ? `${this.config.embedding.python} (${pyVer[0]}.${pyVer[1]})` : `${this.config.embedding.python} not runnable`,
        };
        const runtimeReady = this.runtimeReady();
        const runtime = {
            ok: runtimeReady,
            detail: runtimeReady ? "mlx_embeddings importable" : "embedding runtime not provisioned — run `codeseekr setup`",
        };
        const s = this.store.stats();
        const indexed = s.chunks > 0;
        const index = {
            ok: indexed,
            detail: indexed
                ? `${s.repos} repo(s), ${s.files} file(s), ${s.chunks} chunk(s)`
                : "nothing indexed — run `codeseekr index <path>`",
        };
        // Staleness only makes sense once something is indexed.
        let stale = { ok: true, detail: indexed ? "index up to date" : "n/a (nothing indexed)" };
        if (indexed) {
            try {
                const drift = this.checkStale(opts).map((d) => ({ ...d, drift: d.changed + d.deleted }));
                const dirty = drift.filter((d) => d.drift > 0);
                stale = dirty.length === 0
                    ? { ok: true, detail: "index up to date" }
                    : {
                        ok: false,
                        detail: `stale: ${dirty
                            .map((d) => `${d.repo.name} (+${d.changed} changed, -${d.deleted} deleted)`)
                            .join(", ")} — run \`codeseekr reindex\``,
                    };
            }
            catch (err) {
                stale = { ok: false, detail: `could not check staleness: ${err.message}` };
            }
        }
        const checks = { platform, node, python, runtime, index, stale };
        // Exit-code precedence mirrors the documented contract.
        let code = 0;
        let status = "ready";
        let next;
        if (!platform.ok || !node.ok) {
            code = 10;
            status = "environment unsupported";
            next = platform.ok ? undefined : "use an Apple Silicon Mac";
        }
        else if (!runtime.ok) {
            code = 20;
            status = "runtime not provisioned";
            next = "codeseekr setup";
        }
        else if (!index.ok) {
            code = 30;
            status = "nothing indexed";
            next = "codeseekr index <path>";
        }
        else if (!stale.ok) {
            code = 40;
            status = "index stale";
            next = "codeseekr reindex";
        }
        return { ok: code === 0, code, status, next, checks };
    }
    close() {
        this.embedder.close?.();
        this.store.close();
    }
}
//# sourceMappingURL=index.js.map