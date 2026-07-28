import type { EmbeddingProvider, CodeseekrConfig, SearchResult, Repo, RepoResults } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolvePromptStyle, formatQueryText } from "../embedding/promptStyle.js";
import { pathWeight } from "./pathClass.js";
import { logSearch, interleave } from "../telemetry.js";
import { cosineSimilarity, percentileRank, toPValue, localFdr } from "./calibrate.js";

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
    const raw = this.runRRFMulti([{ text: query, vec: queryVec }], limit, repoIds, mode);
    const results = this.attachDistinctiveness(queryVec, repoIds, raw);
    return this.instrument(query, mode, options.repos, results);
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
    return repos.map((repo) => {
      const raw = this.runRRFMulti([{ text: query, vec: queryVec }], limit, [repo.id], mode);
      const withDistinctiveness = this.attachDistinctiveness(queryVec, [repo.id], raw);
      return { repo, results: this.instrument(query, mode, [repo.name], withDistinctiveness) };
    });
  }

  /**
   * Bands how unusual each hit's dense-arm similarity is against the fixed
   * background null sample. Suppressed (fields left undefined) wherever
   * there's no null to compute against: no query vector (keyword-only), no
   * sample yet (nothing embedded), or a hit that only matched via BM25 (no
   * cosine to score). `local-fdr` additionally scans the in-scope corpus and
   * falls back to the sample-tail score per-hit when its own estimate is
   * unstable (see calibrate.ts).
   */
  private attachDistinctiveness(
    queryVec: number[] | undefined,
    repoIds: number[] | undefined,
    results: SearchResult[],
  ): SearchResult[] {
    if (!queryVec) return results;
    // No global sample means no samples at all (ensureVectorSample draws the
    // global one before any per-repo one), so this is the "nothing embedded
    // yet" early exit — taken before any config read, like it always was.
    const globalSampleIds = this.store.getVectorSampleIds();
    if (!globalSampleIds || globalSampleIds.length === 0) return results;
    const dcfg = this.cfg.search.distinctiveness;

    // One null per repo present in the results (falling back to the global
    // sample), computed lazily and shared across that repo's hits. Under
    // `nullScope: "global"` every hit routes to the global entry, restoring
    // the old single-sample behavior. Keying the cache by which sample was
    // actually chosen (not by repo) keeps the fallback path to one
    // computation instead of one per fallen-back repo.
    const cosinesFor = (ids: number[]) =>
      [...this.store.getEmbeddings(ids).values()].map((v) => cosineSimilarity(queryVec, v));
    const nullCache = new Map<number | "global", number[]>();
    const nullFor = (repoId: number): number[] | undefined => {
      const repoIdsForNull = dcfg.nullScope === "repo" ? this.store.getRepoVectorSampleIds(repoId) : undefined;
      const key = repoIdsForNull ? repoId : "global";
      const cached = nullCache.get(key);
      if (cached) return cached.length > 0 ? cached : undefined;
      const nullSample = cosinesFor(repoIdsForNull ?? globalSampleIds);
      nullCache.set(key, nullSample);
      return nullSample.length > 0 ? nullSample : undefined;
    };

    // local-fdr needs the in-scope corpus's p-values against the SAME null
    // the hit is scored with, so under per-repo nulls the scan is per repo:
    // mixing one repo's corpus with another repo's null would misestimate
    // the marginal density and with it the posterior.
    const corpusCache = new Map<number | "global", number[]>();
    const corpusPValuesFor = (repoId: number, nullSample: number[]): number[] => {
      const scoped = dcfg.nullScope === "repo" && this.store.getRepoVectorSampleIds(repoId) !== undefined;
      const key = scoped ? repoId : "global";
      const cached = corpusCache.get(key);
      if (cached) return cached;
      const corpusIds = this.store.allVectorChunkIds(scoped ? [repoId] : repoIds, dcfg.fullScanLimit);
      const pValues = cosinesFor(corpusIds).map((c) => toPValue(c, nullSample));
      corpusCache.set(key, pValues);
      return pValues;
    };

    return results.map((r) => {
      if (r.cosine === undefined) return r;
      const nullSample = nullFor(r.repoId);
      if (!nullSample) return r;
      if (dcfg.estimator === "local-fdr") {
        const fdr = localFdr(toPValue(r.cosine, nullSample), corpusPValuesFor(r.repoId, nullSample));
        if (!fdr.fallback) return { ...r, distinctiveness: fdr.posterior };
      }
      return { ...r, distinctiveness: percentileRank(r.cosine, nullSample) };
    });
  }

  /**
   * Opt-in telemetry hook shared by `search` and `searchPerRepo`: when
   * enabled, randomly interleaves adjacent results (de-biasing future
   * inspect-derived relevance judgments from position bias) and appends one
   * JSONL record with the displayed order. A no-op, zero-cost pass-through
   * otherwise.
   */
  private instrument(
    query: string,
    mode: SearchMode,
    repos: string[] | undefined,
    results: SearchResult[],
  ): SearchResult[] {
    const tcfg = this.cfg.search.telemetry;
    if (!tcfg.enabled) return results;
    const { items, swaps } = interleave(results, tcfg.interleaveProb);
    logSearch(this.cfg.dataDir, query, mode, repos ?? [], items, swaps);
    return items;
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
   * others: every repo's best hit enters the fusion at rank 1 — and the final
   * cut is interleaved per repo (see below), because fused scores remain
   * incomparable across repos even after pooling.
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

    const fused = new Map<
      number,
      { score: number; denseRank?: number; bm25Rank?: number; cosine?: number; bm25Score?: number }
    >();

    for (const { text, vec } of queries) {
      for (const pool of pools) {
        const dense = useDense && vec ? this.store.denseSearch(vec, k, pool) : [];
        const sparse = useSparse ? this.store.bm25Search(text, k, pool) : [];

        dense.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.denseRank = e.denseRank === undefined ? rank : Math.min(e.denseRank, rank);
          // vec0's cosine distance is 1 - cosine similarity; keep the best
          // (highest-similarity) sighting across pools/queries.
          const cosine = 1 - hit.distance;
          e.cosine = e.cosine === undefined ? cosine : Math.max(e.cosine, cosine);
          fused.set(hit.chunkId, e);
        });
        sparse.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.bm25Rank = e.bm25Rank === undefined ? rank : Math.min(e.bm25Rank, rank);
          // bm25() is more negative = better; keep the best (most negative) sighting.
          e.bm25Score = e.bm25Score === undefined ? hit.score : Math.min(e.bm25Score, hit.score);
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
    const admit = ({ chunk, meta, adjusted }: (typeof scored)[number]): boolean => {
      const counts = perFile.get(chunk.relPath) ?? { gap: 0, sym: 0 };
      if (chunk.symbol) {
        if (counts.sym >= maxPerFile * 2) return false;
        counts.sym += 1;
      } else {
        if (counts.gap >= maxPerFile) return false;
        counts.gap += 1;
      }
      perFile.set(chunk.relPath, counts);
      results.push({
        ...chunk,
        score: adjusted,
        denseRank: meta.denseRank,
        bm25Rank: meta.bm25Rank,
        cosine: meta.cosine,
        bm25Score: meta.bm25Score,
      });
      return true;
    };

    // Multi-repo scope: interleave the final cut per repo instead of taking a
    // global top-N. Per-repo pools (above) fix candidate starvation, but RRF
    // scores are still not comparable across repos — one repo whose hits land
    // in both arms outscores another's genuinely relevant single-arm hits and
    // sweeps every seed slot. Round-robin (repos ordered by their best hit)
    // guarantees each scoped repo representation; a repo that runs out of
    // candidates simply cedes its turns.
    if (pools.length > 1) {
      const byRepo = new Map<number, typeof scored>();
      for (const s of scored) {
        const list = byRepo.get(s.chunk.repoId);
        if (list) list.push(s);
        else byRepo.set(s.chunk.repoId, [s]);
      }
      const queues = [...byRepo.values()].sort((a, b) => b[0].adjusted - a[0].adjusted || a[0].chunk.id - b[0].chunk.id);
      const cursors = queues.map(() => 0);
      let admitted = true;
      while (results.length < limit && admitted) {
        admitted = false;
        for (let i = 0; i < queues.length && results.length < limit; i++) {
          while (cursors[i] < queues[i].length) {
            const candidate = queues[i][cursors[i]++];
            if (admit(candidate)) {
              admitted = true;
              break;
            }
          }
        }
      }
      return results;
    }

    for (const candidate of scored) {
      if (admit(candidate) && results.length >= limit) break;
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
