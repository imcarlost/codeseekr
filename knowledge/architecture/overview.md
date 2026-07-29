# Architecture Overview

Codeseekr turns one or more repositories into a searchable index, then answers natural-language questions against it. The whole pipeline runs locally.

```
 repo(s) ─┬─▶ AST chunking ──▶ embeddings ──▶ sqlite-vec (dense) ─┐
          │        │                                              │
          │        └────────────────────────▶ FTS5 (BM25 sparse) ─┤
          │                                                       │
          ├─▶ symbols + call_edges ───────────────────────────────┼─┐
          │                                                       │ │
          └─▶ contract_edges (OpenAPI/proto/GraphQL) ─────────┐   │ │
                                                              │   │ │
 query ───────────────────────────────────────────────────────┼───┴─┼─▶ RRF fusion
                                                              │     │      │
                                                              │     └──▶ traversal
                                                              │            │
                                                              │       assembled
                                                              │       subgraph
                                                              │
                                                        flows (cross-repo)
```

## The pipeline, stage by stage

1. **Walk & hash.** Files in each registered repo are walked (respecting ignore rules) and hashed with SHA-256, so only changed files are reprocessed. See [Storage & Indexing](storage-and-indexing.md).
2. **AST chunking.** Each file is split along real semantic boundaries (functions, classes, methods) using [tree-sitter](https://tree-sitter.github.io), not fixed line windows. Large definitions recurse into their members; gaps (imports, top-level code) and unsupported languages fall back to line windows. The same walk extracts the **structural index** — `symbols` and `call_edges` — and, for schema/IDL files, **contract edges**. See [Chunking](chunking.md) and [Contracts & Flows](contracts-and-flows.md).
3. **Embedding.** Each chunk is embedded with a native MLX model running on the Apple Silicon GPU, served by a warm background daemon so repeated calls stay fast. See [Embeddings & MLX](embeddings-and-mlx.md).
4. **Storage.** Chunks, their dense vectors (in a `sqlite-vec` `vec0` table), a full-text `FTS5` index, and all the structural tables live in one SQLite database. See [Storage & Indexing](storage-and-indexing.md).
5. **Retrieval.** A query runs through two retrievers in parallel — dense (cosine over vectors) and sparse (BM25 keyword) — fused by Reciprocal Rank Fusion, re-weighted to demote docs/tests below implementation, de-duplicated per file, and balanced across repos. This produces **seeds**, not the answer.
6. **Assembly.** The seeds are grown into a call subgraph by walking `call_edges` in both directions, and every symbol is ranked by how many seeds converge on it. Output is rendered at one of three detail tiers. See [How search works](how-search-works.md) for the plain-English version and [Retrieval](retrieval.md) for the mechanics.

Indexing is **two-phase**: phase 1 (structural) is fast and needs no model — the repo is keyword-searchable and structurally queryable the moment it ends. Phase 2 (embedding) is resumable and cache-backed.

## Design principles

- **Local-first.** No code or query ever leaves the machine. There is no cloud provider and no network dependency at query time.
- **Self-contained.** End users install nothing beyond Node, Python, and the plugin; the embedding runtime provisions itself on first use.
- **Warm by default.** A shared embedding daemon loads the model once and is reused across calls, so searches stay sub-second instead of paying a model reload each time.
- **Assembled, not ranked.** Retrieval only has to land in the right neighbourhood; the call-graph walk finds the load-bearing symbol. This removes the read-a-name-then-search-again loop that ranking alone forces on a caller.
- **A missing edge beats a wrong one.** Ambiguous callees and unresolvable callers are dropped rather than guessed, because the entire value of an assembled answer is that its shape can be trusted.
- **Honest output contracts.** Every result states which of its blocks carry verbatim source and which are anchors only, and the statement reflects what actually shipped, not which flag was passed.
- **Token-efficient results.** Bodies are symbol-complete, read fresh from disk, and capped with a continuation hint — never whole files.
- **Single or multi-repo.** Register as many repositories as you like under one index; multi-repo scope is balanced so a large codebase can't starve a small one.

## Source layout

| Path | Responsibility |
| ---- | -------------- |
| `src/bootstrap.ts` | V8 `--liftoff-only` re-exec guard (see [Chunking](chunking.md)) |
| `src/chunking/` | tree-sitter AST chunking, language specs, and contract-source extraction (`contracts.ts`, `openapi.ts`) |
| `src/embedding/` | MLX worker, managed venv, warm server/client |
| `src/indexer/` | file walking and incremental indexing |
| `src/search/hybrid.ts` | the two retrievers, RRF fusion, re-weighting, cross-repo balancing |
| `src/search/traverse.ts` | call-graph BFS, convergence scoring, provenance |
| `src/search/fused.ts` | block assembly, output tiers, roles, cross-repo relatedness, `inspect` |
| `src/search/calibrate.ts` | pure statistics behind distinctiveness and relatedness bands |
| `src/search/handles.ts` | stateless location handles and their three-tier resolution |
| `src/search/flows.ts`, `normalize.ts` | cross-repo contract flows and token normalization |
| `src/search/pathClass.ts` | doc/test/vendor/generated classification, shared by ranking and backfill |
| `src/storage/` | SQLite schema, sqlite-vec, FTS5, structural tables |
| `src/serve/` | the read-only local web GUI's HTTP server, API, and file reads |
| `src/telemetry.ts` | opt-in local search/inspect logging and propensity weighting |
| `src/format.ts` | the rendered Markdown contract (identical on CLI and MCP) |
| `src/cli.ts`, `src/mcp/` | command-line and MCP entry points |
| `web/` | the GUI's React app (separate build; see `CLAUDE.md`) |
| `bin/` | the committed, prebuilt distribution artifact |
