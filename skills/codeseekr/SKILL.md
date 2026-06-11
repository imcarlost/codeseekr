---
description: Semantic + keyword code search across one or many indexed repositories
  using the codeseekr MCP server. Use when the user asks "where do we...", "find
  the code that...", "how is X implemented", or otherwise wants to locate code by
  meaning rather than an exact string match across a large or unfamiliar codebase.
disable-model-invocation: false
---

# codeseekr — semantic code search

codeseekr indexes repositories locally and answers natural-language queries with
the exact code chunks (file path, line numbers, symbol names). It runs entirely
on-device: AST chunking, native MLX embeddings, sqlite-vec dense search, and FTS5
(BM25) keyword search fused with Reciprocal Rank Fusion.

The codeseekr MCP server must be enabled (this plugin registers it via `.mcp.json`).

## Tools

- `codeseekr_search` — search indexed repos. Args: query, optional `k` (top-k),
  optional `repo` (filter to one repo). Returns ranked chunks with paths/lines.
- `codeseekr_index` — index a repository by absolute path. Optional `name`
  (defaults to the directory name). The **first** index provisions the embedding
  runtime and downloads the model (one-time, a few minutes). Safe to re-run;
  only changed files are re-embedded.
- `codeseekr_reindex` — incrementally re-index every registered repo.
- `codeseekr_list_repos` — list registered repositories.
- `codeseekr_status` — index statistics (repo/file/chunk counts, embedding model).

## How to use

1. If the user hasn't indexed yet, call `codeseekr_status` or
   `codeseekr_list_repos` to check what's available.
2. If the target repo isn't indexed, call `codeseekr_index` with its absolute
   path (confirm the path with the user if unsure).
3. Call `codeseekr_search` with a natural-language query. Prefer describing
   behavior ("where do we validate JWTs") over guessing identifiers. Use `repo`
   to narrow a multi-repo index, and raise `k` for broad exploration.
4. Read the returned file/line locations before answering or editing — treat the
   results as pointers, then open the files to confirm.

If results look stale after the codebase changed, call `codeseekr_reindex`.
