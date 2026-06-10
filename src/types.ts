/** Shared types for codeseekr. */

/** A registered repository within the Codeseekr index. */
export interface Repo {
  id: number;
  /** Stable, human-readable name (defaults to the directory basename). */
  name: string;
  /** Absolute path to the repository root on disk. */
  path: string;
  addedAt: number;
}

/** A single embeddable unit of source code carved out by the chunker. */
export interface Chunk {
  /** Path relative to the repo root. */
  relPath: string;
  /** Absolute path on disk (used at index time, not stored). */
  absPath: string;
  language: string;
  /** 1-based, inclusive start line. */
  startLine: number;
  /** 1-based, inclusive end line. */
  endLine: number;
  /** Dotted symbol trail, e.g. "ClassName.methodName" when known. */
  symbol?: string;
  /** AST node kind that produced the chunk, e.g. "function_declaration". */
  kind: string;
  content: string;
}

/** A chunk as persisted, joined with its repo for search results. */
export interface StoredChunk extends Chunk {
  id: number;
  repoId: number;
  repoName: string;
}

/** A search hit with fused ranking metadata. */
export interface SearchResult extends StoredChunk {
  /** Fused relevance score (higher is better). */
  score: number;
  /** Per-retriever ranks for transparency (1-based; undefined if not retrieved). */
  denseRank?: number;
  bm25Rank?: number;
}

/** Contract every embedding backend implements. */
export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  /** Embedding dimensionality. Determined lazily on first use if needed. */
  dimensions(): Promise<number>;
  /** Embed a batch of texts, preserving order. */
  embed(texts: string[]): Promise<number[][]>;
}

export interface CodeseekrConfig {
  /** Directory holding the sqlite index. Defaults to <cwd>/.codeseekr. */
  dataDir: string;
  embedding: {
    provider: "ollama" | "openai";
    model: string;
    /** Ollama base URL. */
    ollamaUrl: string;
    /** OpenAI key, read from env if omitted. */
    openaiApiKey?: string;
    openaiBaseUrl?: string;
    /** Max texts per embedding request. */
    batchSize: number;
  };
  chunking: {
    /** Soft max characters per chunk before a large AST node is split. */
    maxChars: number;
    /** Minimum characters for a chunk to be worth indexing. */
    minChars: number;
  };
  search: {
    /** Candidates pulled from each retriever before fusion. */
    candidates: number;
    /** RRF damping constant. */
    rrfK: number;
  };
}
