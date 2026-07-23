# Embeddings & MLX

Embeddings are where codeseekr earns "local-first": they run natively on the Apple Silicon GPU through Apple's [MLX](https://github.com/ml-explore/mlx) framework, with no cloud and no network at query time. The embedding subsystem is `src/embedding/`.

## The model

The default model is [`mlx-community/Qwen3-Embedding-0.6B-8bit`](https://huggingface.co/mlx-community/Qwen3-Embedding-0.6B-8bit), an 8-bit-quantized Qwen3-Embedding model: Apache 2.0 licensed, trained on code, 100+ query languages (Spanish included), and small enough to load and run quickly on an M-series GPU. Pick a different MLX embedding model with `embedding.model` / `CODESEEKR_MODEL`, but note that changing it invalidates the stored vectors (different dimensionality and affixes) — run `codeseekr reindex --switch-model` to drop them and re-embed under the new model (repos, keyword search, and the structural index survive; see [Storage & Indexing](storage-and-indexing.md)).

codeseekr matches each model to its prompt convention automatically (Qwen3-Embedding's `Instruct: … \nQuery: …` for the default — with per-verb instructions: search retrieves code implementing described functionality, `similar`/`dupes` retrieve code equivalent to an example snippet; EmbeddingGemma's `task: … | query: …`; E5's `query:`/`passage:`; plain otherwise). See [Retrieval](retrieval.md#query-instruction-format).

## The Python worker and managed venv

MLX is a Python framework, so embeddings are produced by a Python worker (`src/embedding/mlx_embed.py`) hosting [`mlx-embeddings`](https://github.com/Blaizzy/mlx-embeddings). To keep the CLI self-contained, codeseekr provisions this runtime itself on first use (`src/embedding/pyenv.ts`):

1. Create a managed virtualenv under the data dir at `<dataDir>/pyenv`.
2. Install `mlx-embeddings` (pinned via `requirements.txt` / `requirements.lock`) into it.
3. Download the model from Hugging Face, cached locally thereafter.

This happens on the first `index` or an explicit `codeseekr setup`, and only once. The first run is slow because of the model download; that's expected, not an error.

To use an interpreter you manage yourself, set `embedding.python` / `CODESEEKR_PYTHON` and turn off auto-setup (`embedding.autoSetup = false` / `CODESEEKR_AUTO_SETUP=0`), then install the deps with `pip install -r requirements.txt`.

## The warm embedding server

Loading the embedding model costs several seconds. Paying that on every CLI invocation would make searches feel sluggish, so codeseekr runs a small background **daemon** that loads the model once and serves embeddings over a local Unix socket. Files involved: `warmServer.ts` (the daemon), `warmClient.ts` (CLI side), `warmSocket.ts` (socket path resolution).

### How it behaves

- **One daemon per `dataDir` + model.** The socket path is derived from both, so different data dirs or models get independent servers.
- **Self-spawning.** The first request that needs embeddings starts the daemon; you never start it manually.
- **Self-unloading.** It shuts down and frees the model `idleTimeoutMs` after the last request (default `180000` ms / 3 min), reclaiming memory when you're done.
- **Sub-second once warm.** Every CLI command connects to the running daemon, so after the first load a search is typically sub-second rather than a ~10s cold start. The first search after an idle unload pays the load again.

### Fallback and controls

If the daemon can't run (e.g. a non-Apple-Silicon machine), codeseekr transparently falls back to loading the model **in-process** for that call. You can also:

- Disable the daemon entirely with `embedding.warmServer = false` / `CODESEEKR_WARM_SERVER=0`.
- Tune the idle timeout with `embedding.idleTimeoutMs` / `CODESEEKR_EMBED_IDLE_MS`.

See [Configuration](../usage/configuration.md) for the full list of knobs.
