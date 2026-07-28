# Storage & Indexing

Everything codeseekr knows lives in a single SQLite database (`seekr.db`) inside the data dir. The store (`src/storage/store.ts`) holds repos, files, chunks, a dense-vector index, and a full-text index; the indexer (`src/indexer/`) keeps it in sync with the filesystem.

## The database

On open, the store loads the [`sqlite-vec`](https://github.com/asg017/sqlite-vec) extension and sets pragmatic defaults: `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`.

### Schema

| Table | Purpose |
| ----- | ------- |
| `meta` | key/value settings, including `embedding_dims` |
| `repos` | one row per registered repository (`name` and `path` both unique) |
| `files` | one row per indexed file (`rel_path`, content `hash`, `mtime`, `indexed_at`, `structural_version`): the basis for incremental indexing |
| `chunks` | one row per chunk: `rel_path`, `language`, `start_line`/`end_line`, `symbol`, `kind`, `content`, `content_hash` |
| `symbols` | one row per definition extracted by the structural pass: `name`, dotted `name_path`, `kind`, line range, `signature` — backs `codeseekr symbols` and the graph assembly inside `search` |
| `call_edges` | one row per call site: leaf `callee_name`, enclosing `caller_name_path`, `line` — the graph `search` walks |
| `contract_edges` | one row per contract declaration in a schema/IDL file: `kind`, `direction`, `raw_token`, `normalized_token`, `confidence` — backs `codeseekr flows`. See [Contracts & Flows](contracts-and-flows.md) |
| `embed_cache` | global embedding cache keyed by `(model, sha256 of the exact embed text)` — makes `--force`, renames, and upgrades re-embed nothing |
| `vec_chunks` | a `sqlite-vec` `vec0` virtual table holding each chunk's dense float32 vector |
| `fts_chunks` | an `FTS5` virtual table over chunk `content` + `symbol`, tokenized with `unicode61` |

`files`, `chunks`, `symbols`, `call_edges`, and `contract_edges` all cascade-delete from `repos`, and the per-file rows cascade from `files`, so removing a repo or re-indexing a file cleans up everything downstream automatically (only the virtual tables need explicit deletes).

`chunks.content_hash` is what makes a **handle** durable: a handle carries the first 8 hex chars of it, which is how `inspect` tells "this symbol is still here unchanged" apart from "something else is at that line now". See [Retrieval](retrieval.md#handles-and-inspect).

### The background vector sample

`meta` also stores a fixed random sample of chunk ids (`vector_sample_ids`, plus a per-repo `vector_sample_ids:<repoId>` key) together with the model it was drawn under. That sample is the baseline the [distinctiveness](retrieval.md#distinctiveness-per-seed) and cross-repo relatedness bands are measured against. It is redrawn whenever the stored `vector_sample_model` tag stops matching the current model, so a model swap can never leave a stale baseline in place.

### Two retrieval indexes, one source

Every chunk is written to **three** places: the `chunks` table (the canonical text + metadata), the `vec_chunks` vector index (for dense search), and the `fts_chunks` full-text index (for BM25). `denseSearch` and `bm25Search` query the two indexes; results are joined back to `chunks` by id. This is what powers [hybrid retrieval](retrieval.md).

## Incremental indexing

Indexing is **incremental and safe to re-run**; only changed work is redone:

1. The indexer walks the repo (see ignore handling below) and computes a SHA-256 hash of each file's content.
2. It compares each file's hash against the stored `files.hash` (a file also counts as changed when its `structural_version` predates the current extractor, so upgrades re-parse without user action):
   - **Unchanged** files are skipped entirely (no re-chunk, no re-embed).
   - **New or changed** files are re-chunked (phase 1) and their old chunks replaced.
   - **Deleted** files (present in the DB, gone from disk) are pruned, along with their chunks and vectors.
3. Phase 2 then embeds the *pending set* — chunks with no `vec_chunks` row (a derived anti-join, never a status column) — in cross-file batches, checking `embed_cache` first. Interrupting phase 2 loses at most one batch; the next run recomputes pending and resumes.

Because embedding is the expensive step, hashing first means a re-index of an unchanged tree costs almost nothing, and the cache means even a `--force` re-chunk embeds nothing it has seen before. `reindex --dry-run` reports the `changed`/`deleted`/`stale` picture *without* embedding; see [Scripting & Agents](../usage/scripting-and-agents.md).

## Ignore rules

The file walk (`src/indexer/walk.ts`) honors ignore rules (via the [`ignore`](https://www.npmjs.com/package/ignore) package) so build output, `node_modules`, VCS dirs, and other noise stay out of the index.

## Embedding dimensionality

The vector index is created for a fixed dimensionality, recorded in `meta.embedding_dims` the first time a model is used. **Changing the embedding model changes the vector size**, which invalidates the existing index — querying the `vec0` table with mismatched dims is a hard SQLite error, so search degrades to keyword-only with a pointed remedy instead, and `doctor` reports exit `50`. Run `codeseekr reset`, then re-index; the Python runtime and downloaded models are kept. See [Configuration](../usage/configuration.md) for `CODESEEKR_MODEL`.

## Where it lives

The data dir defaults to `~/.codeseekr`, so a **single global index** serves every project (each registered as its own repo) and the venv + model are provisioned once. Override it per-project with a `./codeseekr.config.json` `dataDir` or `CODESEEKR_DATA_DIR` when a project needs an isolated index. The database path is always `<dataDir>/seekr.db`. The managed Python venv lives alongside it under `<dataDir>/pyenv`; see [Embeddings & MLX](embeddings-and-mlx.md).
