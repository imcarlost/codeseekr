# Configuration

Codeseekr works with zero configuration. When you do want to tune it, settings come from several sources merged in a fixed order.

## Resolution order

Later sources override earlier ones:

1. Built-in defaults.
2. `~/.codeseekr/config.json` (global).
3. `./codeseekr.config.json` (per-project, in the current directory).
4. Environment variables.
5. Programmatic overrides (when used as a library).

Merging is deep, so a config file can override a single nested key (e.g. just `search.maxPerFile`) without restating the rest. Invalid config files are warned about and skipped, not fatal.

## Config file

```jsonc
// codeseekr.config.json
{
  "dataDir": ".codeseekr",
  "embedding": {
    "model": "mlx-community/Qwen3-Embedding-0.6B-8bit",
    "python": "python3",
    "autoSetup": true,            // provision mlx-embeddings into a managed venv
    "batchSize": 16,
    "maxLength": 1024,
    "queryInstruction": "Given a code search query, retrieve code chunks implementing the described functionality",
    "warmServer": true,           // reuse a shared, auto-managed embedding daemon
    "idleTimeoutMs": 180000,      // unload the model 3 min after the last request
    "cache": {
      "enabled": true,            // global embed cache: --force, upgrades, and re-adds re-embed nothing
      "maxAgeDays": 90,           // prune entries unused this long (after each index run)
      "maxBytes": 2000000000      // then prune oldest-used entries until the cache fits
    }
  },
  "chunking": { "maxChars": 1800, "minChars": 24 },
  "search": {
    "candidates": 50,             // candidates pulled from each retriever before fusion
    "rrfK": 60,                   // RRF damping constant
    "maxPerFile": 2,              // max gap chunks any one file may contribute (symbol chunks: 2×)
    "docPenalty": 0.55,           // score multiplier for docs (.md/.txt/etc.)
    "testPenalty": 0.7            // score multiplier for test/spec files
  },
  "serve": {
    "port": 7337,                 // walks forward if the port is taken
    "host": "127.0.0.1"           // anything else exposes your indexed source
  }
}
```

### What each group does

- **`dataDir`**: where the SQLite index and managed venv live. See [Storage & Indexing](../architecture/storage-and-indexing.md).
- **`embedding`**: the model, the Python interpreter and auto-setup behavior, batching, the warm-server controls, and the embed cache. See [Embeddings & MLX](../architecture/embeddings-and-mlx.md). `queryInstruction` is prepended to queries (not documents) in Qwen3-Embedding's `Instruct: … \nQuery: …` format; set it to `""` to disable. `cache` is keyed by the exact embed text under the current model and pruned after each index run; `codeseekr purge --cache` prunes on demand and `purge --cache --all` clears it. `--no-cache` on `index`/`reindex` skips lookups for one run (fresh embeds overwrite suspect entries).
- **`chunking`**: chunk size bounds. See [Chunking](../architecture/chunking.md).
- **`search`**: candidate counts, RRF damping, per-file cap, and the doc/test penalties. See [Retrieval](../architecture/retrieval.md).
- **`serve`**: the port and interface `codeseekr serve` binds by default. See the [CLI reference](cli-reference.md#web-gui).

## Environment variables

Handy for CI and scripted launches; they override config files.

| Variable | Effect |
| -------- | ------ |
| `CODESEEKR_DATA_DIR` | where the SQLite index lives (default `~/.codeseekr`) |
| `CODESEEKR_MODEL` | Hugging Face id of the MLX embedding model |
| `CODESEEKR_PYTHON` | Python interpreter that runs the MLX worker |
| `CODESEEKR_AUTO_SETUP` | `0`/`false`/`no` to skip provisioning the managed venv |
| `CODESEEKR_WARM_SERVER` | `0`/`false`/`no` to disable the warm embedding daemon |
| `CODESEEKR_EMBED_IDLE_MS` | idle ms before the warm daemon unloads the model |
| `CODESEEKR_SERVE_PORT` | port `codeseekr serve` binds (default `7337`) |
| `CODESEEKR_SERVE_HOST` | interface `codeseekr serve` binds (default `127.0.0.1`) |

> **Changing the model invalidates the index.** A different model produces vectors of a different size. If a command reports a dimension mismatch, delete the data dir (`rm -rf ~/.codeseekr`) and re-index.
