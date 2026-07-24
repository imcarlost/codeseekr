# Getting Started

Codeseekr is local-first semantic code search. You point it at one or many repositories and ask questions in natural language (*"where do we validate JWTs?"*), and get back the exact code chunks with file paths, line numbers, and symbol names.

Everything runs on your machine: chunking, embeddings, the vector store, and search. No code leaves your laptop, and there is no cloud provider. The only "server" is a local, auto-managed embedding daemon you never have to start or stop.

## Requirements

- **Apple Silicon Mac.** Embeddings run natively on the M-series GPU via Apple's [MLX](https://github.com/ml-explore/mlx) framework.
- **Node.js 24.** The committed CLI's native addon (`better-sqlite3`) is built for Node 24's ABI, so the running `node` must be on the 24 major. See [Distribution & `bin/`](plugin/distribution-and-bin.md).
- **Python 3.** The `python3` on your `PATH`, used to host the MLX worker.

That's it. There is **no `npm install`, no build step, and no compiling native modules** for end users. On the first `index` (or `codeseekr setup`), codeseekr provisions its own embedding runtime: a managed virtualenv under the data dir and the embedding model from Hugging Face, cached locally thereafter. See [Embeddings & MLX](architecture/embeddings-and-mlx.md).

## Two ways to use it

Both are npm-free.

1. **As a Claude Code plugin.** Install the plugin and ask the agent to find things; it indexes and searches for you. See [Claude Code Integration](plugin/claude-code-integration.md).
2. **As a standalone CLI.** The same bundled `codeseekr` binary the plugin uses, runnable from your terminal. See below and the [CLI Reference](usage/cli-reference.md).

## Install the plugin (Claude Code)

From inside Claude Code:

```text
/plugin marketplace add bcilabs/codeseekr      # add the marketplace (one time)
/plugin install codeseekr@mach-marketplace     # install the plugin
```

No npm, no compile step: installing the plugin clones the repo and the prebuilt CLI is immediately on disk. Then just ask the agent to find something; it indexes the project on first use and searches it. The full mechanics (MCP server, hook, CLI resolution) live in [Claude Code Integration](plugin/claude-code-integration.md).

## Use the CLI directly

The CLI is a committed executable, with no global install and no build. From a clone:

```bash
git clone git@github.com:bcilabs/codeseekr.git
alias codeseekr='node "$PWD/codeseekr/bin/codeseekr.js"'
```

Then index and search:

```bash
codeseekr setup                          # one-time: provision the MLX runtime + model
codeseekr index ~/work/api               # index a repo (incremental on re-run)
codeseekr search "where do we validate JWTs?"
codeseekr search "retry logic" -k 5 --repo api
codeseekr status                         # what's indexed
```

Re-running `index` is always safe; only changed files are re-embedded. For the complete command set, see the [CLI Reference](usage/cli-reference.md).
