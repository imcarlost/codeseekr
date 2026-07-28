import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { EmbeddingProvider, CodeseekrConfig, DeepPartial, Repo, SearchResult, RepoResults } from "./types.js";
import { loadConfig, dbPath } from "./config.js";
import { Store } from "./storage/store.js";
import { createEmbedder } from "./embedding/index.js";
import { findReadyPython, pythonVersion } from "./embedding/pyenv.js";
import { Indexer, type IndexResult, type DriftResult, type ProgressFn, type EmbedResult } from "./indexer/indexer.js";
import { HybridSearch, type SearchOptions } from "./search/hybrid.js";
import { fusedSearch, inspectHandles, type FusedOptions, type FusedResult, type InspectEntry, type InspectOptions } from "./search/fused.js";
import { assembleFlows, type Flow, type AssembleFlowsOptions } from "./search/flows.js";
import { pathClass } from "./search/pathClass.js";
import type { StoredSymbol } from "./types.js";
import { socketPathFor } from "./embedding/warmSocket.js";

export * from "./types.js";
export { loadConfig, dbPath } from "./config.js";
export type { IndexResult, DriftResult, IndexProgress, ProgressFn, EmbedResult } from "./indexer/indexer.js";
export type { SearchOptions, SearchMode } from "./search/hybrid.js";
export type { FusedOptions, FusedResult, FusedFileGroup, FusedBlock, CoverageInfo, SymbolRef, CallerRef, CalleeRef, Provenance, InspectEntry, InspectOptions } from "./search/fused.js";
export { OUTPUT_CONTRACT, OUTLINE_CONTRACT, SUBGRAPH_CONTRACT, PREVIEW_CONTRACT } from "./search/fused.js";
export type { ResolveStatus } from "./search/handles.js";
export type { Flow, FlowMember, AssembleFlowsOptions } from "./search/flows.js";
export type { GraphNode, Seed, TraverseOptions } from "./search/traverse.js";
export { traverse } from "./search/traverse.js";
export type { TelemetryPoint } from "./telemetry.js";
export { derivePropensityWeightedPoints } from "./telemetry.js";

/**
 * One caller group from `callersOf` — the same (caller, file) grouping a
 * search block's `callers` carries, plus the repo it was found in and whether
 * the call site is test code. Unlike `CallerRef` it stands on its own rather
 * than hanging off a block, because it is answered per symbol.
 */
export interface CallerSite {
  repo: string;
  /** Enclosing definition at the call site; null = top level. */
  callerNamePath: string | null;
  relPath: string;
  /** First call line within the group. */
  line: number;
  /** Number of call sites in this (caller, file) group. */
  count: number;
  test: boolean;
}

/** A machine-readable snapshot of the index for agents (`status --json`). */
export interface StatusReport {
  runtimeReady: boolean;
  isIndexed: boolean;
  repos: { name: string; path: string; files: number; chunks: number; lastIndexedAt: number | null }[];
  model?: string;
  dims?: number;
  dataDir: string;
  /** Structural symbol rows across the index. */
  symbols: number;
  /** Chunks not yet embedded (phase 2 pending). */
  pendingEmbeds: number;
  /** What a search would run as right now (one token, matches search's stderr). */
  searchMode: "hybrid" | "keyword-only";
  /** Embed-cache inventory. */
  cache: { entries: number; bytes: number };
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
 *   30 nothing indexed · 40 index stale · 50 embedding model mismatch.
 */
export interface Diagnostic {
  ok: boolean;
  code: 0 | 10 | 20 | 30 | 40 | 50;
  status: string;
  /** Suggested next command when not ready. */
  next?: string;
  checks: {
    platform: DoctorCheck;
    node: DoctorCheck;
    python: DoctorCheck;
    runtime: DoctorCheck;
    index: DoctorCheck;
    /** Stored embedding model vs the configured one (mismatch blocks indexing). */
    model: DoctorCheck;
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

  /** Index or re-index a single repository path. `embed: false` runs phase 1 only. */
  indexRepo(
    repoPath: string,
    opts: { name?: string; force?: boolean; ignoreGitignore?: boolean; skipExts?: Set<string>; excludes?: string[]; embed?: boolean; noCache?: boolean; onProgress?: ProgressFn } = {},
  ): Promise<IndexResult> {
    return this.indexer.indexRepo(repoPath, opts.name, opts.onProgress, {
      force: opts.force,
      ignoreGitignore: opts.ignoreGitignore,
      skipExts: opts.skipExts,
      excludes: opts.excludes,
      embed: opts.embed,
      noCache: opts.noCache,
    });
  }

  /** Re-index registered repos (incremental unless force); scope with `repos`. */
  async reindexAll(opts: { force?: boolean; repos?: string[]; skipExts?: Set<string>; excludes?: string[]; embed?: boolean; noCache?: boolean; onProgress?: ProgressFn } = {}): Promise<IndexResult[]> {
    const results: IndexResult[] = [];
    for (const repo of this.resolveRepos(opts.repos)) {
      results.push(await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, {
        force: opts.force,
        skipExts: opts.skipExts,
        excludes: opts.excludes,
        embed: opts.embed,
        noCache: opts.noCache,
      }));
    }
    return results;
  }

  /**
   * Incremental refresh used by search auto-refresh: re-index the named repos
   * (all when unscoped), capturing per-repo failures instead of throwing so a
   * moved repo path or a model mismatch can never block the search that
   * triggered it. `embed: false` refreshes structure only (no model load).
   * Cheap when nothing changed: the stat fast path makes a no-op refresh
   * proportional to the walk, not the repo's bytes.
   */
  async refreshIndex(
    opts: { repos?: string[]; embed?: boolean; onProgress?: ProgressFn } = {},
  ): Promise<{ results: IndexResult[]; errors: { repo: string; error: string }[] }> {
    const results: IndexResult[] = [];
    const errors: { repo: string; error: string }[] = [];
    for (const repo of this.resolveRepos(opts.repos)) {
      try {
        results.push(
          await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, { embed: opts.embed }),
        );
      } catch (err) {
        errors.push({ repo: repo.name, error: (err as Error).message });
      }
    }
    return { results, errors };
  }

  /** Phase 2 on demand: embed every pending chunk (cache-first, resumable). */
  embedPending(opts: { repos?: string[]; noCache?: boolean; onProgress?: ProgressFn } = {}): Promise<EmbedResult> {
    // Scoped to one repo when exactly one is named; the pending set is global otherwise.
    const scoped = opts.repos && opts.repos.length === 1 ? this.resolveRepos(opts.repos)[0] : undefined;
    return this.indexer.embedPending({ repoId: scoped?.id, repoName: scoped?.name, noCache: opts.noCache, onProgress: opts.onProgress });
  }

  /** Prune the embed cache with the configured limits. Returns removed counts. */
  pruneCache(): { byAge: number; bySize: number } {
    const { maxAgeDays, maxBytes } = this.config.embedding.cache;
    return this.store.pruneEmbedCache({ maxAgeDays, maxBytes });
  }

  /** Truncate the embed cache entirely. Returns rows removed. */
  clearCache(): number {
    return this.store.clearEmbedCache();
  }

  search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
    return this.searcher.search(query, options);
  }

  searchPerRepo(query: string, options?: SearchOptions): Promise<RepoResults[]> {
    return this.searcher.searchPerRepo(query, options);
  }

  /**
   * Graph-assembled search (the default `search` verb): retrieval seeds
   * expanded over `call_edges` into one connected subgraph, ranked by how many
   * seeds converge on each symbol, grouped by file. The highest-scoring few
   * carry verbatim on-disk source under the treat-as-Read contract; the rest
   * carry anchor and 1-hop graph.
   */
  searchFused(query: string, options?: FusedOptions): Promise<FusedResult> {
    return fusedSearch(this.store, this.searcher, this.config, query, options);
  }

  /** Batched follow-up on handles minted by a `preview` search (or any full block's own handle). */
  inspect(handles: string[], options?: InspectOptions): InspectEntry[] {
    return inspectHandles(this.store, this.config, handles, options);
  }

  /**
   * Cross-repo contract flows (Phase 5): routes/RPCs/GraphQL ops/schema types
   * declared in one repo and lexically referenced in another, ranked by repo
   * breadth. Read-only, no model load.
   */
  flows(options?: AssembleFlowsOptions): Flow[] {
    return assembleFlows(this.store, options);
  }

  /**
   * Structural symbol listing (no model load). Pattern: exact leaf/namePath;
   * contains % = SQL LIKE, which also matches `signature` (so `%machId%` finds
   * `func set(machId: String)`, indexed under the name `set`).
   *
   * Relevance-ordered rather than path-ordered: signature matching widens
   * recall into test fixtures, and under an alphabetical cap those would just
   * consume the limit.
   */
  symbols(pattern?: string, opts: { repos?: string[]; kind?: string; pathGlob?: string; language?: string; limit?: number } = {}): StoredSymbol[] {
    return this.store.querySymbols({
      repoIds: this.repoIdsOrUndefined(opts.repos),
      pattern,
      kind: opts.kind,
      pathGlob: opts.pathGlob,
      language: opts.language,
      limit: opts.limit ?? 50,
      rankByRelevance: true,
    });
  }

  /**
   * Callers of one symbol, by leaf name — the same `call_edges` lookup that
   * fills a search block's `callers`, answered on its own so the chain can be
   * walked further up (who calls the caller) without re-running a search.
   * Structural, no model load.
   *
   * Leaf-name resolution is inherited from the edge table, which is what makes
   * it cheap and also what bounds it: two same-named symbols in a repo answer
   * as one, exactly as they do inside a search block.
   */
  callersOf(symbol: string, opts: { repos?: string[]; limit?: number } = {}): CallerSite[] {
    const leaf = symbol.split(".").pop() || symbol;
    const groups = this.store.getCallersOf(leaf, this.repoIdsOrUndefined(opts.repos), opts.limit ?? 20);
    return groups.map((g) => ({
      repo: g.repoName,
      callerNamePath: g.callerNamePath,
      relPath: g.relPath,
      line: g.line,
      count: g.count,
      test: pathClass(g.relPath) === "test",
    }));
  }

  private repoIdsOrUndefined(names?: string[]): number[] | undefined {
    if (!names || names.length === 0) return undefined;
    return this.resolveRepos(names).map((r) => r.id);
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
    // A structural-only index still serves BM25 search, so a missing runtime is
    // only blocking when there is nothing indexed at all (setup is genuinely
    // the next step then). With chunks present, search degrades to
    // keyword-only instead of refusing.
    if (!this.isIndexed()) {
      if (!this.runtimeReady()) return { code: 20, status: "runtime not provisioned", next: "codeseekr setup" };
      return { code: 30, status: "nothing indexed", next: "codeseekr index <path>" };
    }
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
      symbols: s.symbols,
      pendingEmbeds: s.pending,
      searchMode: this.store.hasVectors ? "hybrid" : "keyword-only",
      cache: s.cache,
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

    const s = this.store.stats();
    const indexed = s.chunks > 0;

    const runtimeReady = this.runtimeReady();
    const runtime: DoctorCheck = {
      ok: runtimeReady,
      detail: runtimeReady
        ? "mlx_embeddings importable"
        : indexed
          ? "embedding runtime not provisioned — keyword-only search already works; run `codeseekr setup` to enable semantic search"
          : "embedding runtime not provisioned — run `codeseekr setup`",
    };

    const index: DoctorCheck = {
      ok: indexed,
      detail: indexed
        ? `${s.repos} repo(s), ${s.files} file(s), ${s.chunks} chunk(s), ${s.symbols} symbol(s)` +
          (s.pending > 0 ? `, ${s.pending} chunk(s) pending embed` : "")
        : "nothing indexed — run `codeseekr index <path>`",
    };

    // Embedding model mismatch: the store's vectors belong to a different
    // model than the configured one. Search still works keyword-only, but any
    // index/reindex will refuse to embed — the remedy is `codeseekr reset`,
    // then re-indexing the projects.
    const storedModel = this.store.getMeta("embedding_model");
    const configuredModel = this.config.embedding.model;
    const modelMismatch = Boolean(storedModel && storedModel !== configuredModel);
    const model: DoctorCheck = {
      ok: !modelMismatch,
      detail: modelMismatch
        ? `index embedded with ${storedModel}, but the configured model is ${configuredModel}; ` +
          `run \`codeseekr reset\`, then re-index your projects (or pass --model ${storedModel})`
        : storedModel
          ? storedModel
          : "n/a (nothing embedded yet)",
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

    const checks = { platform, node, python, runtime, index, model, stale, daemon };

    // Exit-code precedence mirrors the documented contract.
    let code: Diagnostic["code"] = 0;
    let status = "ready";
    let next: string | undefined;
    if (!platform.ok || !node.ok) {
      code = 10;
      status = "environment unsupported";
      next = platform.ok ? undefined : "use an Apple Silicon Mac";
    } else if (!runtime.ok) {
      // Setup is still the next step (code 20), but with an index present the
      // agent shouldn't block on it — keyword-only search already works.
      code = 20;
      status = indexed ? "runtime not provisioned (keyword-only search available)" : "runtime not provisioned";
      next = "codeseekr setup";
    } else if (!index.ok) {
      code = 30;
      status = "nothing indexed";
      next = "codeseekr index <path>";
    } else if (!model.ok) {
      code = 50;
      status = "embedding model mismatch (keyword-only search available)";
      next = "codeseekr reset";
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
