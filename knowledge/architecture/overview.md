# Architecture Overview

Codeseekr turns one or more repositories into a searchable index, then answers natural-language queries against it. The whole pipeline runs locally.

```
 repo(s) ──▶ AST chunking ──▶ embeddings ──▶ sqlite-vec (dense)
                  │                            +
                  └──────────────────────────▶ FTS5 (BM25 sparse)
                                               │
 query ────────────────────────────────────────┴──▶ RRF fusion ──▶ ranked chunks
```

## The pipeline, stage by stage

1. **Walk & hash.** Files in each registered repo are walked (respecting ignore rules) and hashed with SHA-256, so only changed files are reprocessed. See [Storage & Indexing](storage-and-indexing.md).
2. **AST chunking.** Each file is split along real semantic boundaries (functions, classes, methods) using [tree-sitter](https://tree-sitter.github.io), not fixed line windows. Large definitions recurse into their members; gaps (imports, top-level code) and unsupported languages fall back to line windows. See [Chunking](chunking.md).
3. **Embedding.** Each chunk is embedded with a native MLX model running on the Apple Silicon GPU, served by a warm background daemon so repeated calls stay fast. See [Embeddings & MLX](embeddings-and-mlx.md).
4. **Storage.** Chunks, their dense vectors (in a `sqlite-vec` `vec0` table), and a full-text `FTS5` index all live in one SQLite database. See [Storage & Indexing](storage-and-indexing.md).
5. **Retrieval.** A query runs through two retrievers in parallel, dense (cosine over vectors) and sparse (BM25 keyword), and the two ranked lists are merged with Reciprocal Rank Fusion, re-ranked to demote docs/tests below implementation, and de-duplicated per file. See [Retrieval](retrieval.md).

## Design principles

- **Local-first.** No code or query ever leaves the machine. There is no cloud provider and no network dependency at query time.
- **Self-contained.** End users install nothing beyond Node, Python, and the plugin; the embedding runtime provisions itself on first use.
- **Warm by default.** A shared embedding daemon loads the model once and is reused across calls, so searches stay sub-second instead of paying a model reload each time.
- **Token-efficient results.** Results are sized for an agent's context window: each hit is a symbol-complete body (verbatim from disk) with a capped 1-hop call graph, and long bodies truncate at a line cap with a continuation hint. `--full` lifts the body and graph caps for an exhaustive view.
- **Single or multi-repo.** Register as many repositories as you like under one index and search across all of them or filter to specific repos.

## Source layout

| Path | Responsibility |
| ---- | -------------- |
| `src/bootstrap.ts` | V8 `--liftoff-only` re-exec guard (see [Chunking](chunking.md)) |
| `src/chunking/` | tree-sitter AST chunking and language specs |
| `src/embedding/` | MLX worker, managed venv, warm server/client |
| `src/indexer/` | file walking and incremental indexing |
| `src/search/` | hybrid retrieval and fusion |
| `src/storage/` | SQLite schema, sqlite-vec, FTS5 |
| `src/cli.ts` | command-line entry point |
| `bin/` | the committed, prebuilt distribution artifact |
