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
    return this.runRRF(query, queryVec, limit, repoIds);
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
      results: this.runRRF(query, queryVec, limit, [repo.id]),
    }));
  }

  /**
   * Core RRF pipeline scoped to a fixed repoIds filter (undefined = all repos).
   * Dense and sparse candidates are each capped at k, fused by rank, path-weighted,
   * and deduplicated to at most maxPerFile chunks per file.
   */
  private runRRF(
    query: string,
    queryVec: number[],
    limit: number,
    repoIds: number[] | undefined,
  ): SearchResult[] {
    const k = Math.max(this.cfg.search.candidates, limit);
    const rrfK = this.cfg.search.rrfK;

    const dense = this.store.denseSearch(queryVec, k, repoIds);
    const sparse = this.store.bm25Search(query, k, repoIds);

    const fused = new Map<
      number,
      { score: number; denseRank?: number; bm25Rank?: number }
    >();
    dense.forEach((hit, i) => {
      const rank = i + 1;
      const e = fused.get(hit.chunkId) ?? { score: 0 };
      e.score += 1 / (rrfK + rank);
      e.denseRank = rank;
      fused.set(hit.chunkId, e);
    });
    sparse.forEach((hit, i) => {
      const rank = i + 1;
      const e = fused.get(hit.chunkId) ?? { score: 0 };
      e.score += 1 / (rrfK + rank);
      e.bm25Rank = rank;
      fused.set(hit.chunkId, e);
    });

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
