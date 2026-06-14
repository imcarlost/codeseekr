# Codeseekr — Engineering Knowledge

Architecture notes, design decisions, and non-obvious implementation details for
**Codeseekr**, a local-first hybrid semantic code search tool.

This document is for contributors. For installation and usage, see
[README.md](./README.md). The goal here is to capture *why* the system is built
the way it is, and the rationale behind the choices that aren't obvious from the
code.

---

## 1. What Codeseekr is

A local-first engine that indexes one or many code repositories and answers
natural-language or keyword queries with the exact code chunks that match —
returning repo, file path, line range, symbol, and language. Everything (AST
chunking, embeddings, vector store, search) runs on the user's machine — a
native MLX embedding model on Apple Silicon, no server and no cloud provider.
Nothing ever leaves the machine.

It ships a single front-end over the core: a **CLI** (`codeseekr`), a thin shell
over the `Codeseekr` facade class. (The CLI is also packaged for Claude Code as a
marketplace plugin that puts the `codeseekr` binary on the Bash tool's `PATH`;
the agent drives the same commands.)

---

## 2. High-level architecture

```
            ┌─────────────────────────────────────────────────────────┐
 CLI ──────▶│                    Codeseekr  (src/index.ts)             │
            │   facade: owns Store, Embedder, Indexer, HybridSearch    │
            └───────┬───────────────┬──────────────┬──────────────────┘
                    │               │              │
              ┌─────▼─────┐   ┌─────▼──────┐  ┌────▼─────────┐
              │  Indexer  │   │HybridSearch│  │    Store     │
              │  (write)  │   │   (read)   │  │  (SQLite)    │
              └─────┬─────┘   └─────┬──────┘  └────┬─────────┘
                    │               │              │
       walk → hash → chunk → embed  │     ┌────────┴─────────┐
                    │               │     │ chunks (rows)    │
                    └──────┬────────┘     │ vec_chunks (vec0)│
                           │              │ fts_chunks (FTS5)│
                  ┌────────▼────────┐     │ files / repos    │
                  │ EmbeddingProvider│    └──────────────────┘
                  │   MlxEmbedder    │
                  └─────────────────┘
```

### Module map (`src/`)

| Path | Responsibility |
| --- | --- |
| `index.ts` | `Codeseekr` facade — wires everything; the only public library API. |
| `config.ts` | Layered config resolution + `dbPath()`. |
| `types.ts` | Shared interfaces (`Chunk`, `StoredChunk`, `SearchResult`, `EmbeddingProvider`, `CodeseekrConfig`). |
| `cli.ts` | Commander-based CLI; the only front-end. |
| `format.ts` | Renders search hits compactly (full top hits + previews). |
| `indexer/indexer.ts` | Orchestrates walk → hash → chunk → embed → persist. |
| `indexer/walk.ts` | Filesystem walk with skip rules + `.gitignore`. |
| `chunking/chunker.ts` | tree-sitter AST chunking + line-window fallback. |
| `chunking/languages.ts` | Language registry (ext → grammar → def node types). |
| `embedding/{index,mlx,pyenv}.ts` + `mlx_embed.py` | Embedder factory, MLX subprocess provider, Python-env provisioning, and the worker. |
| `search/hybrid.ts` | Dense + sparse retrieval fused with RRF. |
| `storage/store.ts` | All SQLite: schema, incremental tracking, retrieval. |
| `ui/progress.ts` | Live CLI indexing dashboard. |

The dependency direction is strict: front-end → facade → components → store.
Components never reach back into the CLI layer.

---

## 3. The retrieval pipeline

### 3.1 Chunking (`chunking/chunker.ts`)

The core idea: **embed semantically meaningful units, not fixed line windows.**

- A **tree-sitter** grammar parses each supported file. Nodes whose type is in
  the language's `defTypes` set (functions, classes, methods, etc.) become
  chunks, carrying a dotted `symbol` trail (e.g. `ClassName.methodName`) and the
  AST `kind`.
- **Large definitions recurse**: if a definition exceeds `chunking.maxChars`
  (default 1800), we don't embed it whole — we descend into it so nested
  definitions chunk apart. This keeps each embedding focused and within model
  context.
- **Gap chunks**: lines *not* covered by any captured definition (imports,
  top-level statements) are swept up into fallback line-window chunks via
  `addGapChunks`, so nothing indexable is silently dropped. Blank lines break
  runs.
- **Fallbacks everywhere**: unsupported language, missing grammar, or *any*
  parse error falls through to `lineChunks`. The chunker should never throw on a
  weird file — worst case it produces line-window chunks.
- `minChars` (default 24) filters out trivially small chunks.

Plaintext extensions (`.md`, `.json`, `.yaml`, `.sql`, …) are indexed with
line-window chunking only — no grammar.

#### ⚠️ The `--liftoff-only` V8 flag (important, non-obvious)

In `ParserPool.init()` we call `v8.setFlagsFromString("--liftoff-only")` before
compiling any wasm grammar. **Do not remove this.** tree-sitter grammars are
multi-MB wasm modules whose parse tables compile to a few enormous functions.
V8 baseline-compiles them with Liftoff, then tries to tier them up to the
optimizing compiler (Turboshaft) on a background thread. Optimizing one of those
giant functions grows the compiler's Zone allocator until the process OOMs with
`Fatal process out of memory: Zone`. Liftoff is plenty fast for short-lived
per-file parsing, so we pin grammars to it. This is a V8 flag, so it **cannot**
be set via `NODE_OPTIONS` — it must be set in-process before the first wasm
compile.

Grammars are loaded lazily and cached in the `ParserPool`; a failed load is
cached as `null` so we don't retry it per file.

### 3.2 Embedding (`embedding/`)

- `EmbeddingProvider` is the contract: `name`, `model`, `dimensions()`,
  `embed()`, and an optional `close()`.
- **Dimensionality is detected at runtime** — the MLX worker reports it in its
  `ready` handshake (from a probe embed). Swapping models needs no code change,
  but the index is pinned to one model's dimensionality (see §4.2).
- `MlxEmbedder` (`embedding/mlx.ts`) is the only backend: it spawns a long-lived
  Python worker (`mlx_embed.py`, the `mlx-embeddings` package) that loads the
  model once and runs it natively on Apple Silicon. Node and the worker talk
  over newline-delimited JSON on stdin/stdout, correlating batches by `id`.
  Embeddings come back last-token pooled and L2-normalized (Qwen3-Embedding's
  recommended usage).
- `pyenv.ts` (`ensurePythonEnv`) makes the package self-contained — important
  when the CLI is launched non-interactively (e.g. driven by an agent). It
  resolves a Python that can `import mlx_embeddings`: the configured interpreter
  if it already has
  it, else a managed venv at `<dataDir>/pyenv`, which it creates + `pip install`s
  into on first use (`embedding.autoSetup`, default on). With autoSetup off it
  defers to the worker's actionable error. Provisioning is lazy (first embed),
  so non-indexing commands stay cheap.
- Queries (not documents) are wrapped in Qwen3's `Instruct: … \nQuery: …`
  format by `HybridSearch.formatQuery`, driven by `embedding.queryInstruction`.
- Batches are sized by `embedding.batchSize` (default 16).

**Embedding input enrichment** (`indexer.ts` → `embedText`): each chunk's text
is prefixed with a lightweight header — `relPath :: symbol` (or just `relPath`)
— before embedding. This gives the embedding model extra signal about *where*
the code lives and *what* it's called, improving retrieval. The stored chunk
content is unprefixed; only the embedded text carries the header.

### 3.3 Storage (`storage/store.ts`)

One SQLite database (`<dataDir>/seekr.db`), opened with `better-sqlite3` plus the
`sqlite-vec` extension. Pragmas: WAL journal, foreign keys ON, synchronous
NORMAL.

Tables:
- `meta` — key/value; notably `embedding_dims` and `embedding_model`.
- `repos` — registered repositories (unique name + path).
- `files` — per-file `hash` + `mtime` for **incremental indexing**.
- `chunks` — the canonical chunk rows (content + metadata).
- `vec_chunks` — a `vec0` virtual table: `chunk_id` PK, `repo_id` **partition
  key**, `embedding FLOAT[dims] distance_metric=cosine`.
- `fts_chunks` — an FTS5 virtual table over `content` + `symbol` (unicode61
  tokenizer), `rowid` = `chunk_id`.

The two index tables (`vec_chunks`, `fts_chunks`) are kept in lockstep with
`chunks`. `replaceFileChunks` does delete-then-insert for a file's chunks in a
**single transaction**, writing all three tables together so they never drift.

### 3.4 Hybrid search + RRF (`search/hybrid.ts`)

The query is:
1. embedded once,
2. run through **dense** search (cosine over `vec_chunks`) and **sparse** search
   (BM25 over `fts_chunks`) in parallel, each returning up to
   `max(search.candidates, limit)` candidates,
3. fused with **Reciprocal Rank Fusion**: each retriever contributes
   `1 / (rrfK + rank)` to a chunk's score (`rrfK` default 60).

**Why RRF and not score blending?** Dense distances and BM25 scores live on
incomparable scales (and BM25 is negative — more negative is better). RRF fuses
*ranks*, not raw scores, so the two scales never have to be reconciled. It's
robust and parameter-light. Results expose `denseRank`/`bm25Rank` for
transparency.

---

## 4. Key design decisions & rationale

### 4.1 Local-first, always
Embeddings run natively on Apple Silicon via MLX (`mlx-embeddings`), with the
model resident in a Python worker the Node process owns for its lifetime. There
is no network path and no cloud option — code never leaves the machine. This is
the product's central promise. The trade-off is a Python + Apple-Silicon
requirement; the worker is loaded lazily so non-embedding commands stay cheap.

### 4.2 The model fixes the index's dimensionality
Because dimensionality is discovered at runtime and baked into the `vec0` table,
**you cannot change embedding models against an existing index.**
`ensureVectorTable` stores `embedding_dims`/`embedding_model` in `meta` and
throws a clear error if a later run produces a different dimension. Recovery is
to delete the data dir and re-index. This is a deliberate trade-off: runtime
dimension detection keeps model-swapping codeless, at the cost of requiring a
rebuild when you actually swap.

### 4.3 Incremental indexing via content hash
Files are SHA-256 hashed; only changed files are re-chunked and re-embedded
(embedding is the expensive step). Files that disappeared from disk are pruned.
Even files that produce **zero** chunks get their hash recorded
(`replaceFileChunks` with empty arrays) so they aren't re-processed every run.
`--force` bypasses the hash check and re-embeds everything.

### 4.4 Multi-repo as a first-class concept
A single index can hold many repos. The `vec0` table uses `repo_id` as a
**partition key**, which is why dense search filters per-repo by partition-key
equality and merges (sqlite-vec's supported filter form) rather than a generic
`WHERE … IN`. BM25 filtering uses a normal join to `chunks`.

### 4.5 FTS query sanitization
`toFtsQuery` never passes raw user/agent text to FTS5. It lowercases, splits on
non-word characters, drops 1-char terms, then quotes each term and ORs them as
prefix matches (`"term"*`). This (a) prevents injection of FTS5 operators and
(b) improves recall on identifiers via prefix matching. A malformed expression
that still slips through is caught and treated as "no sparse hits".

### 4.6 vec0 integer binding quirk
`vec0` requires INTEGER-typed values for PK/partition keys, but `better-sqlite3`
binds plain JS numbers as doubles. So everywhere we touch `vec_chunks` we bind
`BigInt(...)` for `chunk_id`/`repo_id`. Forgetting this causes silent failures —
keep it in mind when adding vec queries.

### 4.7 vec0 has no foreign-key cascade
The regular tables use `ON DELETE CASCADE`, but `vec0` virtual tables don't
participate. So `removeRepo` and `deleteFileRows` **explicitly** delete from
`vec_chunks` (and `fts_chunks`, also not FK-aware) before/with the cascade. If
you add a new path that deletes chunks, you must clean up both index tables by
hand.

### 4.8 Robustness over strictness during the walk
`walk.ts` skips: a hardcoded set of `ALWAYS_SKIP` dirs (`node_modules`, `.git`,
build outputs, caches…), known lockfiles, non-indexable extensions, files
> 1 MB or empty, and anything matched by the root `.gitignore`. Binary files are
caught later in the indexer by probing the first 8 KB for NUL bytes. The walk
swallows per-entry errors (unreadable dirs/files) rather than aborting.

### 4.9 Thin front-end, one core
The CLI is deliberately thin. Anything user-facing should be added to the
`Codeseekr` facade first, then surfaced in the CLI. Progress and diagnostics go
to **stderr** so stdout stays reserved for command output (search results,
`--json`), keeping it clean when an agent captures it.

---

## 5. Configuration resolution

`loadConfig` merges, lowest → highest precedence:

```
built-in DEFAULTS
  → ~/.codeseekr/config.json
  → ./codeseekr.config.json
  → environment variables
  → programmatic overrides (constructor arg)
```

Invalid config files are warned about and ignored, not fatal. `dataDir` is
resolved to an absolute path at the end. See README §Configuration for the env
var table and the config schema. Defaults live in `config.ts` (`DEFAULTS`).

---

## 6. Data flow cheat-sheet

**Index:**
```
indexRepo(path)
  → upsertRepo
  → embedder.dimensions() → ensureVectorTable(dims, model)
  → walkRepo → [files]
  → for each file: sha256; compare to stored hash
      → changed?  chunkFile → embedText (header+content) → embedder.embed
                  → replaceFileChunks (chunks + vec + fts, 1 txn)
      → gone?     deleteFile
  → IndexResult { scanned, changed, deleted, chunks, skipped }
```

**Search:**
```
search(query, {limit, repos})
  → resolveRepoIds (names → ids; empty match ⇒ no results)
  → embedder.embed([query]) → queryVec
  → store.denseSearch(queryVec, k, repoIds)   (cosine)
  → store.bm25Search(query, k, repoIds)       (BM25, sanitized)
  → RRF fuse by chunkId → top `limit`
  → store.getChunks(ids) → SearchResult[] (with denseRank/bm25Rank/score)
```

---

## 7. Build, run, extend

- **Build:** `npm run build` (tsc, NodeNext ESM) → `dist/`. `postbuild` copies
  the Python worker into `dist/` and chmods the CLI bin. `prepare` builds on
  install/link.
- **Binary:** `codeseekr` → `dist/cli.js`.
- **Adding a language:** add one entry to `SPECS` in `chunking/languages.ts`
  (name, `tree-sitter-wasms` grammar basename, def node types) and map its
  extensions in `EXT_TO_LANG`. No other code changes. If a grammar isn't shipped
  by `tree-sitter-wasms`, loading fails gracefully to line chunking.
- **Adding a config knob:** extend `CodeseekrConfig` in `types.ts`, add a default
  in `config.ts`, and (if env-overridable) wire it in `loadConfig`.
- **ESM/CJS gotchas:** the project is ESM (`"type": "module"`). `ignore` is
  CommonJS and is `require()`d directly in `walk.ts`; the tree-sitter wasm paths
  are resolved via `createRequire`.

---

## 8. Status & known limitations

Notable current limitations:

- **Thin test coverage** — only `format.ts` has unit tests so far.
- **Single-model index** — changing embedding model requires a rebuild (§4.2).
- **Only the root `.gitignore`** is honored; nested `.gitignore` files are not.
- **No file-watching** — re-index is manual (`index` / `reindex`), though it's
  cheap because it's incremental.
- **Dense per-repo filtering queries each repo separately** and merges, a
  consequence of the partition-key filter form.
- Indexing is sequential (file-by-file, batched embeds); there's no parallelism
  across files.

## 9. Tech stack

TypeScript · Node ≥ 20 (ESM) · better-sqlite3 + sqlite-vec · SQLite FTS5/BM25 ·
web-tree-sitter + tree-sitter-wasms · MLX (Qwen3-Embedding) via mlx-embeddings ·
Commander.
