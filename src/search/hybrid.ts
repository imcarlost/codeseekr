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
    const limit = options.limit ?? 5;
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

    // Hydrate every fused candidate (not just the top `limit`) so the path-aware
    // re-rank and per-file dedup below can reshuffle the whole pool.
    const candidates = [...fused.entries()];
    const chunkMap = this.store.getChunks(candidates.map(([id]) => id));

    const { docPenalty, testPenalty, maxPerFile } = this.cfg.search;
    const scored = candidates
      .map(([id, meta]) => {
        const chunk = chunkMap.get(id);
        if (!chunk) return null;
        // Down-weight docs/tests so implementation wins "how is X done" queries.
        const adjusted = meta.score * pathWeight(chunk.relPath, docPenalty, testPenalty);
        return { chunk, meta, adjusted };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.adjusted - a.adjusted);

    // Collapse near-duplicates: cap how many chunks any one file contributes.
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

const DOC_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const TEST_RE = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$/i;

/** Ranking multiplier for a path: < 1 demotes docs/tests below real code. */
function pathWeight(relPath: string, docPenalty: number, testPenalty: number): number {
  if (DOC_RE.test(relPath)) return docPenalty;
  if (TEST_RE.test(relPath)) return testPenalty;
  return 1;
}
