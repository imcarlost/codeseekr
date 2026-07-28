/** Shared types for codeseekr. */

/** Recursively-optional view of a config object, for partial overrides that
 *  deepMerge fills in against the defaults (e.g. just `{ embedding: { model } }`). */
export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

/** A registered repository within the Codeseekr index. */
export interface Repo {
  id: number;
  /** Stable, human-readable name (defaults to the directory basename). */
  name: string;
  /** Absolute path to the repository root on disk. */
  path: string;
  addedAt: number;
  /**
   * Persisted index filters, remembered across runs so `reindex` (and repeat
   * `index` calls) reuse them without the flags being passed again.
   */
  /** File extensions to exclude (each with a leading dot, e.g. ".swift"). */
  skipExts?: string[];
  /** Gitignore-style path patterns to exclude (e.g. "docs", "**\/*.spec.ts"). */
  excludes?: string[];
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

/**
 * A definition (function/class/method/...) extracted from the AST during the
 * structural pass. Carries no repo/file id — those are assigned at insert time.
 */
export interface SymbolDef {
  relPath: string;
  /** Leaf name, e.g. "verifyJwt". */
  name: string;
  /** Dotted trail, e.g. "AuthService.verifyJwt". */
  namePath: string;
  /** AST node kind, e.g. "method_definition". */
  kind: string;
  language: string;
  /** 1-based inclusive lines. */
  startLine: number;
  endLine: number;
  /** Header up to the body start, capped (<=200 chars). */
  signature?: string;
}

/** A call site (callee reference) extracted during the structural pass. */
export interface CallSite {
  relPath: string;
  /** Leaf name of the callee (ctags-style), e.g. "embed". */
  calleeName: string;
  /** Dotted name path of the enclosing definition; undefined at top level. */
  callerNamePath?: string;
  /** 1-based line of the call. */
  line: number;
}

/**
 * Kind of a contract edge extracted from a schema/IDL source (Phase 5):
 * `http_route` (OpenAPI), `graphql_op` (GraphQL SDL), `rpc_method` (protobuf
 * service), `schema_ref` (a named message/type), `event_topic` (reserved —
 * no extractor produces this yet).
 */
export type ContractEdgeKind = "http_route" | "event_topic" | "graphql_op" | "rpc_method" | "schema_ref";
/** Whether a contract edge declares a contract (the schema source) or uses one (referenced from application code). */
export type ContractEdgeDirection = "declares" | "uses";

/** A contract edge as extracted from a schema/IDL file, pre-normalization. Carries no repo/file id — assigned at insert time. */
export interface ContractEdge {
  line: number;
  kind: ContractEdgeKind;
  direction: ContractEdgeDirection;
  /** Raw token as it appears in the source (e.g. "UserService.GetUser", "GET /users/{id}"). */
  token: string;
  /** 0-1; contract-source declarations are as confident as extraction gets. */
  confidence: number;
}

/** Everything the chunker extracts from one file in a single AST pass. */
export interface ChunkResult {
  chunks: Chunk[];
  symbols: SymbolDef[];
  callEdges: CallSite[];
  /** Typed edges from a contract source (Phase 5) — absent for ordinary code files. */
  contractEdges?: ContractEdge[];
}

/** A symbol row as persisted, joined with its repo (for the `symbols` verb). */
export interface StoredSymbol extends SymbolDef {
  id: number;
  repoId: number;
  repoName: string;
  /** Absolute path on disk (repo path joined with relPath). */
  absPath: string;
}

/** A chunk as persisted, joined with its repo for search results. */
export interface StoredChunk extends Chunk {
  id: number;
  repoId: number;
  repoName: string;
}

/** A contract edge as persisted, joined with its repo (Phase 5). */
export interface StoredContractEdge {
  id: number;
  repoId: number;
  repoName: string;
  relPath: string;
  absPath: string;
  line: number;
  kind: ContractEdgeKind;
  direction: ContractEdgeDirection;
  /** Raw token as it appeared in the source. */
  rawToken: string;
  /** Normalized token flow assembly groups on (Phase 5, route/token normalization). */
  normalizedToken: string;
  confidence: number;
}

/** A search hit with fused ranking metadata. */
export interface SearchResult extends StoredChunk {
  /** Fused relevance score (higher is better). */
  score: number;
  /** Per-retriever ranks for transparency (1-based; undefined if not retrieved). */
  denseRank?: number;
  bm25Rank?: number;
  /** Raw dense-arm cosine similarity (1 - vec0 cosine distance; higher is better). Absent when the dense arm didn't fire. */
  cosine?: number;
  /** Raw sparse-arm bm25() score (more negative = better). Absent when the sparse arm didn't fire. */
  bm25Score?: number;
  /**
   * How unusual `cosine` is against a per-query null distribution (position
   * within a fixed random sample of stored chunks), in [0, 1]. Not a
   * probability of relevance — see calibrate.ts. Absent under keyword-only
   * search (no vectors, no null) or when the vector sample isn't ready yet.
   */
  distinctiveness?: number;
}

/** Per-repo ranked results returned by searchPerRepo. */
export interface RepoResults {
  repo: Repo;
  results: SearchResult[];
}

/** Contract every embedding backend implements. */
export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  /** Embedding dimensionality. Determined lazily on first use if needed. */
  dimensions(): Promise<number>;
  /** Embed a batch of texts, preserving order. */
  embed(texts: string[]): Promise<number[][]>;
  /** Release any backing resources (e.g. a subprocess). Optional. */
  close?(): void;
}

export interface CodeseekrConfig {
  /** Directory holding the sqlite index. Defaults to <cwd>/.codeseekr. */
  dataDir: string;
  embedding: {
    /**
     * Hugging Face id of an MLX embedding model, run natively on Apple Silicon.
     * Default: mlx-community/Qwen3-Embedding-0.6B-8bit.
     */
    model: string;
    /** Python interpreter used to drive the MLX runtime (must have mlx-embeddings). */
    python: string;
    /**
     * When the chosen interpreter lacks mlx-embeddings, provision a managed
     * virtualenv under the data dir and install it there on first use. Keeps the
     * CLI self-contained. Set false to require a pre-built environment.
     */
    autoSetup: boolean;
    /** Max texts per embedding batch handed to the MLX process. */
    batchSize: number;
    /** Token truncation length for each text. */
    maxLength: number;
    /**
     * Instruction prepended to *queries* (not documents) under the qwen-instruct
     * prompt style, per Qwen3-Embedding's recommended usage, to sharpen
     * retrieval. Ignored by other styles.
     */
    queryInstruction: string;
    /**
     * How queries and documents are affixed before embedding, matched to the
     * model family. "auto" infers from the model id (e5 → query:/passage:,
     * qwen → Instruct/Query, gemma → task:…/title:…, otherwise plain). Set a
     * concrete style to force it. Changing this requires a re-index, since
     * stored vectors carry the old affix.
     */
    promptStyle: "auto" | "qwen-instruct" | "e5" | "gemma" | "plain";
    /**
     * Serve embeddings from a shared warm daemon that loads the model once and
     * is reused across CLI invocations, instead of reloading the model per
     * process. Falls back to in-process embedding if it can't start.
     */
    warmServer: boolean;
    /** Unload the warm daemon's model this many ms after the last request. */
    idleTimeoutMs: number;
    /**
     * Global embedding cache, keyed by (model, sha256 of the exact embed
     * text). Makes `--force`, structural upgrades, and repo re-adds re-embed
     * nothing already embedded under the current model. Pruned after each
     * index run: entries unused for `maxAgeDays` first, then oldest-used
     * entries until the cache fits `maxBytes`.
     */
    cache: {
      enabled: boolean;
      maxAgeDays: number;
      maxBytes: number;
    };
  };
  chunking: {
    /** Soft max characters per chunk before a large AST node is split. */
    maxChars: number;
    /** Minimum characters for a chunk to be worth indexing. */
    minChars: number;
  };
  search: {
    /**
     * Refresh the index incrementally before every `search` CLI run, so
     * results never come from a stale index. Cheap when nothing changed (stat
     * fast path); disable here or per-run with `--no-refresh`.
     */
    autoRefresh: boolean;
    /** Candidates pulled from each retriever before fusion. */
    candidates: number;
    /** RRF damping constant. */
    rrfK: number;
    /**
     * Per-file diversity cap: max symbol-less "gap" chunks (headers, imports,
     * stray comments) returned from any single file. Symbol-bearing chunks are
     * capped at 2× this so a file's gap chunks can't evict its definitions.
     */
    maxPerFile: number;
    /** Score multiplier for documentation files (.md/.txt/...) so prose doesn't
     * outrank implementation for "how is X done" queries. 1 disables. */
    docPenalty: number;
    /** Score multiplier for test/spec files. 1 disables. */
    testPenalty: number;
    /**
     * Max lines emitted per symbol-complete body in fused search output.
     * Symbol bodies longer than this are truncated with a continuation hint —
     * never whole files. 0 disables the cap.
     */
    maxBlockLines: number;
    /**
     * The per-result distinctiveness signal (how unusual a hit's similarity is
     * against a per-query null, banded high/medium/low). Not a probability of
     * relevance — see search/calibrate.ts. Suppressed automatically wherever
     * there's no null to compute against: keyword-only search, or before the
     * background vector sample exists.
     */
    distinctiveness: {
      /**
       * "sample-tail": percentile rank against the fixed background sample
       * (cheap, always available, resolution-limited by the sample size).
       * "local-fdr": Efron's two-groups posterior over the full in-scope
       * corpus (higher resolution, costs a corpus scan, falls back to
       * sample-tail automatically when its own estimate is unstable or the
       * corpus exceeds fullScanLimit).
       */
      estimator: "sample-tail" | "local-fdr";
      /**
       * Which null a hit is percentile-ranked against. "repo" (default):
       * the fixed random sample drawn from the hit's own repo, falling back
       * to the global sample for repos too small to have one — this is what
       * keeps the score meaningful on heterogeneous stores, where a global
       * null is mostly other languages and every on-topic hit beats it
       * (phase 6 measured that as AUC ~0.5, i.e. no signal at all).
       * "global": the old single cross-repo sample, kept for comparison.
       */
      nullScope: "repo" | "global";
      /** Background null-sample size (Store.ensureVectorSample). */
      sampleSize: number;
      /** Band cutoffs on the [0,1] distinctiveness score. */
      thresholds: { high: number; medium: number };
      /** Corpus points local-fdr will score before falling back to sample-tail. */
      fullScanLimit: number;
    };
    /**
     * Local, opt-in search telemetry (off by default). When enabled, every
     * search/inspect call appends one JSONL record under `<dataDir>/telemetry.jsonl`
     * (query text, mode, repos, per-result features and displayed rank). Exists
     * to accumulate the labels ranking/abstention work eventually needs; never
     * transmitted anywhere.
     */
    telemetry: {
      enabled: boolean;
      /**
       * Probability of swapping each adjacent result pair before display, to
       * de-bias inspect-derived relevance judgments from position bias. Applies
       * only while telemetry is enabled; every swap is itself recorded so it can
       * be corrected for in analysis.
       */
      interleaveProb: number;
    };
    /**
     * Graph traversal applied to the retrieval seeds. Retrieval alone answers
     * "which chunk looks like the query"; the question an agent actually asks
     * ("how does X work") is answered by the machinery around that chunk, and
     * hand-walking there costs one search per hop. These knobs bound the walk
     * the server does instead.
     */
    traversal: {
      /**
       * How many call-graph hops to expand from each seed. 0 disables
       * traversal entirely (pure retrieval, the pre-traversal behavior).
       */
      depth: number;
      /** Max edges followed per node per direction (callers, callees). */
      fanout: number;
      /**
       * Score multiplier per hop. A symbol one hop from a seed contributes
       * `decay` of that seed's relevance, so distance costs but convergence
       * (several seeds reaching the same symbol) still accumulates.
       */
      decay: number;
      /** Max symbols in the assembled subgraph, seeds included. */
      budget: number;
      /**
       * How many of the highest-scoring symbols carry verbatim source by
       * default. The rest are outline. `full` lifts this to every block.
       */
      bodies: number;
    };
  };
  /** The local web GUI (`codeseekr serve`). Read-only; never started implicitly. */
  serve: {
    /** Default port. Taken ports are skipped forward at bind time. */
    port: number;
    /**
     * Interface to bind. Loopback by default — the index holds the user's
     * source, so exposing it on a routable address has to be a deliberate act.
     */
    host: string;
  };
}
