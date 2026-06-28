import type { EmbeddingProvider, CodeseekrConfig, SearchResult, Repo, RepoResults } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolvePromptStyle, formatQueryText } from "../embedding/promptStyle.js";

export interface SearchOptions {
  limit?: number;
  /** Restrict to these repo names; empty/undefined searches all repos. */
  repos?: string[];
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
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];

    const [queryVec] = await this.embedder.embed([this.formatQuery(query)]);
    return this.runRRFMulti([{ text: query, vec: queryVec }], limit, repoIds);
  }

  /**
   * Run a separate RRF pass per repo and return one ranked list per repo.
   * Fixes the cross-repo starvation that occurs when all repo IDs are fused
   * into a single pool — a dominant repo can exhaust the k-slot budget and
   * leave other repos with no candidates.
   */
  async searchPerRepo(query: string, options: SearchOptions = {}): Promise<RepoResults[]> {
    const limit = options.limit ?? 5;
    const repos = this.resolveNamedRepos(options.repos);
    if (repos.length === 0) return [];

    const [queryVec] = await this.embedder.embed([this.formatQuery(query)]);
    return repos.map((repo) => ({
      repo,
      results: this.runRRFMulti([{ text: query, vec: queryVec }], limit, [repo.id]),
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
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];

    const vecs = await this.embedder.embed(queries.map((q) => this.formatQuery(q)));
    return this.runRRFMulti(queries.map((text, i) => ({ text, vec: vecs[i] })), limit, repoIds);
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
    const repos = this.resolveNamedRepos(options.repos);
    if (repos.length === 0) return [];

    const vecs = await this.embedder.embed(queries.map((q) => this.formatQuery(q)));
    const pairs = queries.map((text, i) => ({ text, vec: vecs[i] }));
    return repos.map((repo) => ({ repo, results: this.runRRFMulti(pairs, limit, [repo.id]) }));
  }

  /**
   * Core RRF pipeline: accepts one or more (text, vec) pairs and fuses all their
   * dense + sparse candidates into a single ranked result set. Dedup is inherent
   * (same chunkId accumulates contributions from every query). Path-weighted and
   * capped to maxPerFile chunks per file.
   */
  private runRRFMulti(
    queries: Array<{ text: string; vec: number[] }>,
    limit: number,
    repoIds: number[] | undefined,
  ): SearchResult[] {
    const k = Math.max(this.cfg.search.candidates, limit);
    const rrfK = this.cfg.search.rrfK;

    const fused = new Map<number, { score: number; denseRank?: number; bm25Rank?: number }>();

    for (const { text, vec } of queries) {
      const dense = this.store.denseSearch(vec, k, repoIds);
      const sparse = this.store.bm25Search(text, k, repoIds);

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

    const candidates = [...fused.entries()];
    const chunkMap = this.store.getChunks(candidates.map(([id]) => id));

    const { docPenalty, testPenalty, maxPerFile } = this.cfg.search;
    const scored = candidates
      .map(([id, meta]) => {
        const chunk = chunkMap.get(id);
        if (!chunk) return null;
        const adjusted = meta.score * pathWeight(chunk.relPath, docPenalty, testPenalty);
        return { chunk, meta, adjusted };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.adjusted - a.adjusted);

    const perFile = new Map<string, number>();
    const results: SearchResult[] = [];
    for (const { chunk, meta, adjusted } of scored) {
      const n = perFile.get(chunk.relPath) ?? 0;
      if (n >= maxPerFile) continue;
      perFile.set(chunk.relPath, n + 1);
      results.push({ ...chunk, score: adjusted, denseRank: meta.denseRank, bm25Rank: meta.bm25Rank });
      if (results.length >= limit) break;
    }
    return results;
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

const DOC_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const TEST_RE = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$/i;

function pathWeight(relPath: string, docPenalty: number, testPenalty: number): number {
  if (DOC_RE.test(relPath)) return docPenalty;
  if (TEST_RE.test(relPath)) return testPenalty;
  return 1;
}
