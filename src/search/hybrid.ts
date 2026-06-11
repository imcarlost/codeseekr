import type { EmbeddingProvider, CodeseekrConfig, SearchResult } from "../types.js";
import type { Store } from "../storage/store.js";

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
    const limit = options.limit ?? 10;
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return []; // named repos didn't match any

    const k = Math.max(this.cfg.search.candidates, limit);
    const rrfK = this.cfg.search.rrfK;

    const [queryVec] = await this.embedder.embed([this.formatQuery(query)]);
    const dense = this.store.denseSearch(queryVec, k, repoIds);
    const sparse = this.store.bm25Search(query, k, repoIds);

    // Accumulate RRF contributions keyed by chunk id.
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

    const ranked = [...fused.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit);

    const chunkMap = this.store.getChunks(ranked.map(([id]) => id));
    const results: SearchResult[] = [];
    for (const [id, meta] of ranked) {
      const chunk = chunkMap.get(id);
      if (!chunk) continue;
      results.push({
        ...chunk,
        score: meta.score,
        denseRank: meta.denseRank,
        bm25Rank: meta.bm25Rank,
      });
    }
    return results;
  }

  /**
   * Wrap a query in Qwen3-Embedding's instruction format. Documents are embedded
   * as-is; queries carry a task instruction, which the model authors recommend
   * for a meaningful retrieval gain. An empty instruction disables this.
   */
  private formatQuery(query: string): string {
    const instruction = this.cfg.embedding.queryInstruction?.trim();
    return instruction ? `Instruct: ${instruction}\nQuery: ${query}` : query;
  }

  private resolveRepoIds(names?: string[]): number[] | undefined {
    if (!names || names.length === 0) return undefined;
    const ids: number[] = [];
    for (const name of names) {
      const repo = this.store.getRepoByName(name) ?? this.store.getRepoByPath(name);
      if (repo) ids.push(repo.id);
    }
    return ids;
  }
}
