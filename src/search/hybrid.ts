import type { EmbeddingProvider, CodeseekrConfig, SearchResult, Repo, RepoResults } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolvePromptStyle, formatQueryText } from "../embedding/promptStyle.js";
import { pathWeight } from "./pathClass.js";

/**
 * Which retrievers to run. `hybrid` (default) fuses both arms via RRF;
 * `semantic` runs only the dense vector arm; `keyword` runs only the sparse
 * BM25 arm and skips embedding entirely (no model load).
 */
export type SearchMode = "hybrid" | "semantic" | "keyword";

/** Query that is a single bare identifier ("CliRunner", "make_pass_decorator"). */
const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
/**
 * Score multiplier for chunks whose symbol leaf IS the queried identifier.
 * Such a query is almost certainly "find the definition of X", so the defining
 * chunk must outrank mere usages and same-file neighbors. Decisive on purpose:
 * RRF fused scores span ~2x between rank 1 and rank 5, so 4x lifts a mid-list
 * definition to the top without letting it beat a chunk both arms rank first.
 */
const EXACT_SYMBOL_BOOST = 4;
/**
 * Score multiplier for symbol-less "gap" chunks (file headers, import blocks,
 * front matter). They are useful context but rarely the answer — a mild damper
 * keeps them from outranking actual symbol definitions on tie-ish scores.
 */
const GAP_CHUNK_PENALTY = 0.8;

export interface SearchOptions {
  limit?: number;
  /** Restrict to these repo names; empty/undefined searches all repos. */
  repos?: string[];
  /** Force a single retriever instead of the default hybrid fusion. */
  mode?: SearchMode;
}

/**
 * Hybrid retriever: combines dense (sqlite-vec, cosine) and sparse (FTS5 BM25)
 * candidates via Reciprocal Rank Fusion. RRF is robust because it fuses ranks,
 * not raw scores, so the two retrievers' incomparable scales don't matter.
 */
export class HybridSearch {
  constructor(
    private readonly store: Store,
    private readonly embedder: EmbeddingProvider,
    private readonly cfg: CodeseekrConfig,
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];

    const [queryVec] = await this.embedQueries([query], mode);
    return this.runRRFMulti([{ text: query, vec: queryVec }], limit, repoIds, mode);
  }

  /**
   * Run a separate RRF pass per repo and return one ranked list per repo.
   * Fixes the cross-repo starvation that occurs when all repo IDs are fused
   * into a single pool — a dominant repo can exhaust the k-slot budget and
   * leave other repos with no candidates.
   */
  async searchPerRepo(query: string, options: SearchOptions = {}): Promise<RepoResults[]> {
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repos = this.resolveNamedRepos(options.repos);
    if (repos.length === 0) return [];

    const [queryVec] = await this.embedQueries([query], mode);
    return repos.map((repo) => ({
      repo,
      results: this.runRRFMulti([{ text: query, vec: queryVec }], limit, [repo.id], mode),
    }));
  }

  /**
   * Fuse multiple queries into one ranked result set. All queries are embedded
   * in a single batch call, then their dense + sparse candidates are accumulated
   * into a shared RRF map (deduped by chunkId). Useful when a concept spans
   * multiple phrasings — avoids serial searches and cross-query rank inflation.
   */
  async searchMulti(queries: string[], options: SearchOptions = {}): Promise<SearchResult[]> {
    if (queries.length === 0) return [];
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];

    const vecs = await this.embedQueries(queries, mode);
    return this.runRRFMulti(queries.map((text, i) => ({ text, vec: vecs[i] })), limit, repoIds, mode);
  }

  /**
   * Multi-query search with per-repo balancing: combines `searchMulti`'s query
   * fusion with `searchPerRepo`'s starvation fix. Each named repo gets its own
   * RRF pass over all queries, so fusing phrasings with `-q` can no longer let a
   * dominant repo exhaust the slot budget and starve the others. All queries are
   * embedded once (single batch) and reused across every repo pass.
   */
  async searchMultiPerRepo(queries: string[], options: SearchOptions = {}): Promise<RepoResults[]> {
    if (queries.length === 0) return [];
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repos = this.resolveNamedRepos(options.repos);
    if (repos.length === 0) return [];

    const vecs = await this.embedQueries(queries, mode);
    const pairs = queries.map((text, i) => ({ text, vec: vecs[i] }));
    return repos.map((repo) => ({ repo, results: this.runRRFMulti(pairs, limit, [repo.id], mode) }));
  }

  /**
   * Core RRF pipeline: accepts one or more (text, vec) pairs and fuses all their
   * dense + sparse candidates into a single ranked result set. Dedup is inherent
   * (same chunkId accumulates contributions from every query). Path-weighted and
   * diversity-capped per file: maxPerFile gap chunks, 2× maxPerFile
   * symbol-bearing chunks.
   *
   * Multi-repo scope (several named repos, or no filter over a multi-repo
   * store) runs each retriever per repo and fuses within-repo ranks, so a
   * dominant repo can no longer exhaust the candidate budget and starve the
   * others: every repo's best hit enters the fusion at rank 1. Genuinely
   * better matches still win — they collect contributions from both arms and
   * multiple queries, which single-repo junk does not.
   */
  private runRRFMulti(
    queries: Array<{ text: string; vec?: number[] }>,
    limit: number,
    repoIds: number[] | undefined,
    mode: SearchMode = "hybrid",
  ): SearchResult[] {
    const k = Math.max(this.cfg.search.candidates, limit);
    const rrfK = this.cfg.search.rrfK;
    const useDense = mode !== "keyword";
    // `semantic` normally suppresses the sparse arm — but when the dense leg is
    // unavailable (degraded to keyword-only), BM25 is all there is.
    const useSparse = mode !== "semantic" || queries.every((q) => !q.vec);

    // Per-repo rank normalization: expand "all repos" to the concrete id list
    // so a multi-repo store without a filter gets the same balancing as an
    // explicit multi-repo call. A single-repo scope keeps the one-pool path.
    const scope = repoIds ?? this.store.listRepos().map((r) => r.id);
    const pools: (number[] | undefined)[] = scope.length > 1 ? scope.map((id) => [id]) : [repoIds];

    const fused = new Map<number, { score: number; denseRank?: number; bm25Rank?: number }>();

    for (const { text, vec } of queries) {
      for (const pool of pools) {
        const dense = useDense && vec ? this.store.denseSearch(vec, k, pool) : [];
        const sparse = useSparse ? this.store.bm25Search(text, k, pool) : [];

        dense.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.denseRank = e.denseRank === undefined ? rank : Math.min(e.denseRank, rank);
          fused.set(hit.chunkId, e);
        });
        sparse.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.bm25Rank = e.bm25Rank === undefined ? rank : Math.min(e.bm25Rank, rank);
          fused.set(hit.chunkId, e);
        });
      }
    }

    const candidates = [...fused.entries()];
    const chunkMap = this.store.getChunks(candidates.map(([id]) => id));

    // Bare-identifier queries ("CliRunner") are definition lookups: collect them
    // so chunks whose symbol leaf matches can be boosted past mere usages.
    const idents = new Set(
      queries.map((q) => q.text.trim()).filter((t) => IDENT_RE.test(t)),
    );

    const { docPenalty, testPenalty, maxPerFile } = this.cfg.search;
    const scored = candidates
      .map(([id, meta]) => {
        const chunk = chunkMap.get(id);
        if (!chunk) return null;
        let adjusted = meta.score * pathWeight(chunk.relPath, docPenalty, testPenalty);
        if (!chunk.symbol) adjusted *= GAP_CHUNK_PENALTY;
        const leaf = chunk.symbol?.split(".").pop();
        if (leaf && idents.has(leaf)) adjusted *= EXACT_SYMBOL_BOOST;
        return { chunk, meta, adjusted };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      // Deterministic under the cross-repo rank ties that per-repo pools
      // produce: score, then best dense rank, then insertion id.
      .sort(
        (a, b) =>
          b.adjusted - a.adjusted ||
          (a.meta.denseRank ?? Infinity) - (b.meta.denseRank ?? Infinity) ||
          a.chunk.id - b.chunk.id,
      );

    // Diversity cap, per file: gap chunks (headers, imports, stray comments)
    // are capped at maxPerFile; symbol-bearing chunks get a looser cap so a
    // file's definitions aren't evicted by its own gap chunks — a hot file
    // otherwise fills its quota with prose fragments and the actual answer
    // (e.g. the struct the comments describe) never surfaces.
    const perFile = new Map<string, { gap: number; sym: number }>();
    const results: SearchResult[] = [];
    for (const { chunk, meta, adjusted } of scored) {
      const counts = perFile.get(chunk.relPath) ?? { gap: 0, sym: 0 };
      if (chunk.symbol) {
        if (counts.sym >= maxPerFile * 2) continue;
        counts.sym += 1;
      } else {
        if (counts.gap >= maxPerFile) continue;
        counts.gap += 1;
      }
      perFile.set(chunk.relPath, counts);
      results.push({ ...chunk, score: adjusted, denseRank: meta.denseRank, bm25Rank: meta.bm25Rank });
      if (results.length >= limit) break;
    }
    return results;
  }

  /**
   * Whether a search at `mode` would run without its dense arm: the index has
   * no vectors yet (structural-only phase 1, or nothing embedded). The one
   * degrade token everywhere is "keyword-only" — search stderr,
   * `status.searchMode`, and the context bundle's `degraded` field all use it.
   */
  isDegraded(mode: SearchMode = "hybrid"): boolean {
    return mode !== "keyword" && !this.store.hasVectors;
  }

  /**
   * Embed the queries for the dense arm, honoring the search mode. In
   * `keyword` mode no vectors are needed, so we skip the embedder entirely —
   * that avoids loading the MLX model at all, making keyword search fast and
   * usable even when the runtime is cold. Returns undefined vectors in that case.
   *
   * Degradation: when the index has no vectors yet (phase 1 only), or the query
   * embedding itself fails, the dense leg is dropped and the search runs
   * BM25-only with a one-line `mode: keyword-only` notice on stderr (stdout
   * stays clean for --json consumers).
   */
  private async embedQueries(queries: string[], mode: SearchMode): Promise<(number[] | undefined)[]> {
    if (mode === "keyword") return queries.map(() => undefined);
    if (!this.store.hasVectors) {
      this.warnKeywordOnly("index has no embeddings yet — run `codeseekr index` to finish phase 2");
      return queries.map(() => undefined);
    }
    try {
      const vecs = await this.embedder.embed(queries.map((q) => this.formatQuery(q)));
      // A model swap leaves stored vectors at the old dimensionality; querying
      // the vec table with mismatched dims is a hard sqlite error. Degrade to
      // keyword-only with a pointed remedy instead.
      if (vecs[0] && vecs[0].length !== this.store.embeddingDims) {
        this.warnKeywordOnly(
          `index was embedded with a different model (${this.store.embeddingDims}-dim vs ${vecs[0].length}-dim) — run \`codeseekr reset\`, then re-index`,
        );
        return queries.map(() => undefined);
      }
      return vecs;
    } catch {
      this.warnKeywordOnly("query embedding failed");
      return queries.map(() => undefined);
    }
  }

  private warnedKeywordOnly = false;
  private warnKeywordOnly(why: string): void {
    if (this.warnedKeywordOnly) return;
    this.warnedKeywordOnly = true;
    console.error(`mode: keyword-only (${why})`);
  }

  private formatQuery(query: string): string {
    const style = resolvePromptStyle(this.embedder.model, this.cfg.embedding.promptStyle);
    return formatQueryText(query, style, this.cfg.embedding.queryInstruction);
  }

  /** undefined → no SQL filter (all repos). Named repos not found are silently skipped. */
  private resolveRepoIds(names?: string[]): number[] | undefined {
    if (!names || names.length === 0) return undefined;
    return this.resolveNamedRepos(names).map((r) => r.id);
  }

  /** No names → all registered repos. Named repos not found are silently skipped. */
  private resolveNamedRepos(names?: string[]): Repo[] {
    if (!names || names.length === 0) return this.store.listRepos();
    const repos: Repo[] = [];
    for (const name of names) {
      const repo = this.store.getRepoByName(name) ?? this.store.getRepoByPath(name);
      if (repo) repos.push(repo);
    }
    return repos;
  }
}
