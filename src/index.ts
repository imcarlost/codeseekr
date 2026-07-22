import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { EmbeddingProvider, CodeseekrConfig, DeepPartial, Repo, SearchResult, RepoResults } from "./types.js";
import { loadConfig, dbPath } from "./config.js";
import { Store } from "./storage/store.js";
import { createEmbedder } from "./embedding/index.js";
import { findReadyPython, pythonVersion } from "./embedding/pyenv.js";
import { Indexer, type IndexResult, type DriftResult, type ProgressFn } from "./indexer/indexer.js";
import { HybridSearch, type SearchOptions } from "./search/hybrid.js";
import { socketPathFor } from "./embedding/warmSocket.js";

export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
export type { IndexResult, DriftResult, IndexProgress, ProgressFn } from "./indexer/indexer.js";
export type { SearchOptions, SearchMode } from "./search/hybrid.js";

/** A machine-readable snapshot of the index for agents (`status --json`). */
export interface StatusReport {
  runtimeReady: boolean;
  isIndexed: boolean;
  repos: { name: string; path: string; files: number; chunks: number; lastIndexedAt: number | null }[];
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
    daemon: DoctorCheck;
  };
}

/**
 * High-level entry point. Owns the store, embedder, indexer, and searcher and
 * exposes the operations the CLI drives. Works equally for a single codebase or
 * many repos under one index.
 */
export class Codeseekr {
  readonly config: CodeseekrConfig;
  readonly store: Store;
  readonly embedder: EmbeddingProvider;
  private readonly indexer: Indexer;
  private readonly searcher: HybridSearch;

  constructor(config?: DeepPartial<CodeseekrConfig>) {
    this.config = loadConfig(config);
    this.store = new Store(dbPath(this.config));
    this.embedder = createEmbedder(this.config);
    this.indexer = new Indexer(this.store, this.embedder, this.config);
    this.searcher = new HybridSearch(this.store, this.embedder, this.config);
  }

  /** Index or re-index a single repository path. */
  indexRepo(
    repoPath: string,
    opts: { name?: string; force?: boolean; ignoreGitignore?: boolean; skipExts?: Set<string>; excludes?: string[]; onProgress?: ProgressFn } = {},
  ): Promise<IndexResult> {
    return this.indexer.indexRepo(repoPath, opts.name, opts.onProgress, {
      force: opts.force,
      ignoreGitignore: opts.ignoreGitignore,
      skipExts: opts.skipExts,
      excludes: opts.excludes,
    });
  }

  /** Re-index registered repos (incremental unless force); scope with `repos`. */
  async reindexAll(opts: { force?: boolean; repos?: string[]; skipExts?: Set<string>; excludes?: string[]; onProgress?: ProgressFn } = {}): Promise<IndexResult[]> {
    const results: IndexResult[] = [];
    for (const repo of this.resolveRepos(opts.repos)) {
      results.push(await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, {
        force: opts.force,
        skipExts: opts.skipExts,
        excludes: opts.excludes,
      }));
    }
    return results;
  }

  search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
    return this.searcher.search(query, options);
  }

  searchPerRepo(query: string, options?: SearchOptions): Promise<RepoResults[]> {
    return this.searcher.searchPerRepo(query, options);
  }

  /** Fuse multiple queries into one ranked, deduped result set. */
  searchMulti(queries: string[], options?: SearchOptions): Promise<SearchResult[]> {
    return this.searcher.searchMulti(queries, options);
  }

  /** Multi-query search with per-repo balancing (one RRF pass per named repo). */
  searchMultiPerRepo(queries: string[], options?: SearchOptions): Promise<RepoResults[]> {
    return this.searcher.searchMultiPerRepo(queries, options);
  }

  /** Fetch full chunks by id (for expanding previewed search hits). */
  getChunks(ids: number[]) {
    const map = this.store.getChunks(ids);
    return ids.map((id) => map.get(id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
  }

  /** List all indexed chunks for a file, ordered by start line. Resolves repo by name or path. */
  getFileChunks(repoNameOrPath: string, relPath: string) {
    const repo = this.store.getRepoByName(repoNameOrPath) ?? this.store.getRepoByPath(repoNameOrPath);
    if (!repo) return [];
    return this.store.getFileChunks(repo.id, relPath);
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
   * anything — that is what `codeseekr setup` does.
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

  /**
   * Blocking readiness for a search, using the same exit-code contract as
   * `doctor` but without its (potentially slow) staleness walk: 0 ready · 10
   * platform unsupported · 20 runtime missing · 30 not indexed. Staleness (40)
   * is deliberately omitted — a slightly stale index still returns useful hits,
   * so search should not refuse to run on it. Lets an agent issue a single
   * `search` call and branch only when it exits non-zero.
   */
  searchReadiness(): { code: 0 | 10 | 20 | 30; status: string; next?: string } {
    const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
    const nodeOk = Number(process.versions.node.split(".")[0]) >= 24;
    if (!appleSilicon || !nodeOk) {
      return {
        code: 10,
        status: "environment unsupported",
        next: appleSilicon ? undefined : "use an Apple Silicon Mac",
      };
    }
    if (!this.runtimeReady()) return { code: 20, status: "runtime not provisioned", next: "codeseekr setup" };
    if (!this.isIndexed()) return { code: 30, status: "nothing indexed", next: "codeseekr index <path>" };
    return { code: 0, status: "ready" };
  }

  /** Resolve repo names/paths to Repo records; empty/undefined → all repos. */
  private resolveRepos(names?: string[]): Repo[] {
    if (!names || names.length === 0) return this.store.listRepos();
    const out: Repo[] = [];
    for (const n of names) {
      const repo = this.store.getRepoByName(n) ?? this.store.getRepoByPath(n);
      if (repo) out.push(repo);
    }
    return out;
  }

  /** Machine-readable index snapshot (no model load). Backs `status --json`. */
  statusReport(): StatusReport {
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
   * Paths of embed-*.sock files in dataDir that don't belong to the configured
   * model. Each is a daemon process serving a different (likely outdated) model.
   */
  staleDaemonSockets(): string[] {
    const expected = socketPathFor(this.config.dataDir, this.config.embedding.model);
    try {
      return fs.readdirSync(this.config.dataDir)
        .filter((f) => /^embed-[0-9a-f]{8}\.sock$/.test(f))
        .map((f) => path.join(this.config.dataDir, f))
        .filter((p) => p !== expected);
    } catch {
      return [];
    }
  }

  /**
   * SIGTERM each daemon serving a stale socket, then delete the socket file.
   * Returns the number of sockets cleaned up.
   */
  killStaleDaemons(): number {
    let cleaned = 0;
    for (const sock of this.staleDaemonSockets()) {
      const r = spawnSync("lsof", ["-t", "--", sock], { encoding: "utf8" });
      if (r.status === 0) {
        for (const line of (r.stdout ?? "").split("\n").filter(Boolean)) {
          const pid = parseInt(line, 10);
          if (pid > 0) try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
        }
      }
      try { fs.unlinkSync(sock); } catch { /* already gone */ }
      cleaned++;
    }
    return cleaned;
  }

  /**
   * Read-only drift check across registered repos (no embedding). Pass repo
   * names/paths to scope; empty checks all. Backs `reindex --dry-run`.
   */
  checkStale(opts: { repos?: string[] } = {}): DriftResult[] {
    return this.resolveRepos(opts.repos).map((repo) => this.indexer.checkRepo(repo));
  }

  /**
   * Aggregate health probe for agents. Never loads the model or mutates state.
   * `code` (mirrored as the process exit code by the CLI) is the contract:
   * 0 ready · 10 platform unsupported · 20 runtime missing · 30 not indexed ·
   * 40 stale.
   */
  doctor(opts: { repos?: string[] } = {}): Diagnostic {
    const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
    const platform: DoctorCheck = {
      ok: appleSilicon,
      detail: appleSilicon
        ? `${process.platform}/${process.arch}`
        : `${process.platform}/${process.arch} — codeseekr requires Apple Silicon (darwin/arm64)`,
    };

    const nodeMajor = Number(process.versions.node.split(".")[0]);
    const node: DoctorCheck = {
      ok: nodeMajor >= 24,
      detail: nodeMajor >= 24 ? `node ${process.versions.node}` : `node ${process.versions.node} — requires ≥ 24`,
    };

    const pyVer = pythonVersion(this.config.embedding.python);
    const python: DoctorCheck = {
      ok: pyVer !== null,
      detail: pyVer ? `${this.config.embedding.python} (${pyVer[0]}.${pyVer[1]})` : `${this.config.embedding.python} not runnable`,
    };

    const runtimeReady = this.runtimeReady();
    const runtime: DoctorCheck = {
      ok: runtimeReady,
      detail: runtimeReady ? "mlx_embeddings importable" : "embedding runtime not provisioned — run `codeseekr setup`",
    };

    const s = this.store.stats();
    const indexed = s.chunks > 0;
    const index: DoctorCheck = {
      ok: indexed,
      detail: indexed
        ? `${s.repos} repo(s), ${s.files} file(s), ${s.chunks} chunk(s)`
        : "nothing indexed — run `codeseekr index <path>`",
    };

    // Staleness only makes sense once something is indexed.
    let stale: DoctorCheck = { ok: true, detail: indexed ? "index up to date" : "n/a (nothing indexed)" };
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
      } catch (err) {
        stale = { ok: false, detail: `could not check staleness: ${(err as Error).message}` };
      }
    }

    const staleSocks = this.staleDaemonSockets();
    const daemon: DoctorCheck = staleSocks.length === 0
      ? { ok: true, detail: "no stale daemons" }
      : {
          ok: false,
          detail: `${staleSocks.length} stale daemon socket(s) for a different model — run \`codeseekr setup\` to clean up`,
        };

    const checks = { platform, node, python, runtime, index, stale, daemon };

    // Exit-code precedence mirrors the documented contract.
    let code: Diagnostic["code"] = 0;
    let status = "ready";
    let next: string | undefined;
    if (!platform.ok || !node.ok) {
      code = 10;
      status = "environment unsupported";
      next = platform.ok ? undefined : "use an Apple Silicon Mac";
    } else if (!runtime.ok) {
      code = 20;
      status = "runtime not provisioned";
      next = "codeseekr setup";
    } else if (!index.ok) {
      code = 30;
      status = "nothing indexed";
      next = "codeseekr index <path>";
    } else if (!stale.ok) {
      code = 40;
      status = "index stale";
      next = "codeseekr reindex";
    }

    return { ok: code === 0, code, status, next, checks };
  }

  close(): void {
    this.embedder.close?.();
    this.store.close();
  }
}
