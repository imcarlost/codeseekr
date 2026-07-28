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
    "autoRefresh": true,          // fold on-disk drift into the index before each CLI search
    "candidates": 50,             // candidates pulled from each retriever before fusion
    "rrfK": 60,                   // RRF damping constant
    "maxPerFile": 2,              // max gap chunks any one file may contribute (symbol chunks: 2×)
    "docPenalty": 0.55,           // score multiplier for docs (.md/.txt/etc.)
    "testPenalty": 0.4,           // score multiplier for test/spec files
    "maxBlockLines": 80,          // body line cap before a continuation hint (0 = uncapped)
    "traversal": {
      "depth": 2,                 // call-graph hops expanded from each seed
      "fanout": 8,                // edges followed per symbol, per direction
      "decay": 0.55,              // score retained per hop, before the out-degree split
      "budget": 12,               // symbols in the assembled subgraph (scales with --depth)
      "bodies": 3                 // top symbols that carry verbatim source
    },
    "distinctiveness": {
      "estimator": "sample-tail", // or "local-fdr" (sharper, costs a corpus scan)
      "nullScope": "repo",        // per-repo baseline; "global" for one shared sample
      "sampleSize": 512,          // random chunks forming the baseline
      "thresholds": { "high": 0.95, "medium": 0.7 },
      "fullScanLimit": 50000      // local-fdr corpus ceiling
    },
    "telemetry": {
      "enabled": false,           // opt-in, local-only search/inspect logging
      "interleaveProb": 0.1       // adjacent-pair swap rate for position de-biasing
    }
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
- **`search`**: everything about finding and assembling an answer — see below.
- **`serve`**: the port and interface `codeseekr serve` binds by default. See the [CLI reference](cli-reference.md#web-gui).

### The `search` group in detail

Full explanations in [How search works](../architecture/how-search-works.md) and [Retrieval](../architecture/retrieval.md).

- **Retrieval** (`candidates`, `rrfK`, `maxPerFile`, `docPenalty`, `testPenalty`) shapes the *seeds*. Raising `docPenalty`/`testPenalty` to `1` disables the respective demotion. `maxPerFile` counts symbol-less "gap" chunks; symbol-bearing chunks get twice the budget so a file's headers can't evict its definitions.
- **`traversal`** shapes the *assembly*. `depth` is the dial for widening an answer (`3` for blast-radius questions), and `budget` scales with it automatically so a deeper walk isn't thrown away at the same cap. `decay` is applied per hop **before** each symbol's outflow is split across its edges, which is what stops hub symbols winning on edge count.
- **`distinctiveness`** governs the per-match confidence band. It is a "how unusual is this against a random chunk" statistic, **not** a probability that a result is relevant. `sample-tail` is cheap and always available; `local-fdr` resolves further into the tail at the cost of a corpus scan and falls back automatically when its own estimate is unstable. Bands are suppressed entirely when there is no baseline to measure against (keyword-only search, or nothing embedded yet).
- **`telemetry`** is off by default and never leaves the machine. When enabled it logs each search's displayed ranking and each `inspect`'s handles to `<dataDir>/telemetry.jsonl`, with adjacent results randomly swapped at `interleaveProb` so position bias can be corrected for later. `codeseekr purge --telemetry` deletes the log.
- **`autoRefresh`** makes the CLI fold on-disk drift into the index before answering. `codeseekr serve` deliberately does **not** do this (it is read-only); pass `serve --refresh` to opt in.

## Environment variables

Handy for CI and scripted launches; they override config files.

| Variable | Effect |
| -------- | ------ |
| `CODESEEKR_DATA_DIR` | where the SQLite index lives (default `~/.codeseekr`) |
| `CODESEEKR_MODEL` | Hugging Face id of the MLX embedding model |
| `CODESEEKR_PROMPT_STYLE` | query prompt format: `auto` (default), `qwen-instruct`, `e5`, `gemma`, `plain` |
| `CODESEEKR_PYTHON` | Python interpreter that runs the MLX worker |
| `CODESEEKR_AUTO_SETUP` | `0`/`false`/`no` to skip provisioning the managed venv |
| `CODESEEKR_WARM_SERVER` | `0`/`false`/`no` to disable the warm embedding daemon |
| `CODESEEKR_EMBED_IDLE_MS` | idle ms before the warm daemon unloads the model |
| `CODESEEKR_AUTO_REFRESH` | `0`/`false`/`no` to skip the pre-search incremental refresh |
| `CODESEEKR_TELEMETRY` | `1`/`true`/`yes` to enable local search telemetry (off by default) |
| `CODESEEKR_SERVE_PORT` | port `codeseekr serve` binds (default `7337`) |
| `CODESEEKR_SERVE_HOST` | interface `codeseekr serve` binds (default `127.0.0.1`) |
| `CODESEEKR_MCP_REFRESH_TTL_MS` | MCP-only: how long a refresh is considered fresh (default 30 000) |

> **Changing the model invalidates the index.** A different model produces vectors of a different size, so the stored ones become unusable (search degrades to keyword-only and says so; `doctor` reports exit `50`). Run `codeseekr reset`, then re-index — no need to delete the data dir by hand, and the Python runtime and downloaded models are kept.
