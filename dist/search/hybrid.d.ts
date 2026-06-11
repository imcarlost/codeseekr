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
export declare class HybridSearch {
    private readonly store;
    private readonly embedder;
    private readonly cfg;
    constructor(store: Store, embedder: EmbeddingProvider, cfg: CodeseekrConfig);
    search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
    /**
     * Wrap a query in Qwen3-Embedding's instruction format. Documents are embedded
     * as-is; queries carry a task instruction, which the model authors recommend
     * for a meaningful retrieval gain. An empty instruction disables this.
     */
    private formatQuery;
    private resolveRepoIds;
}
