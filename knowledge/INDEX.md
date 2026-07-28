# Codeseekr Knowledge Base

In-depth documentation for codeseekr. The [README](../README.md) is the friendly overview and quickstart; this is the reference you reach for when you want to understand *how* and *why*, or to operate codeseekr beyond the happy path.

## Getting started

- [Getting Started](getting-started.md): requirements, install paths, and your first index + search.

## Architecture

How codeseekr turns a repo into searchable knowledge.

- **[How search works](architecture/how-search-works.md)**: the plain-English walkthrough of search and ranking, start here.
- [Overview](architecture/overview.md): the end-to-end pipeline and data flow.
- [Chunking](architecture/chunking.md): AST-aware splitting with tree-sitter, recursion, and line-window fallbacks.
- [Retrieval](architecture/retrieval.md): the mechanics — hybrid dense + BM25, RRF fusion, path re-weighting, cross-repo balancing, call-graph traversal and convergence scoring, output tiers, handles, and the confidence bands.
- [Contracts & Flows](architecture/contracts-and-flows.md): OpenAPI/proto/GraphQL edge extraction, route normalization, and cross-repo flow assembly.
- [Storage & Indexing](architecture/storage-and-indexing.md): the SQLite schema, sqlite-vec, FTS5, and incremental (hash-based) indexing.
- [Embeddings & MLX](architecture/embeddings-and-mlx.md): the native MLX embedding runtime, the managed Python venv, and the warm embedding server.

## Usage

Operating codeseekr from the terminal.

- [CLI Reference](usage/cli-reference.md): every command and flag, including `search`, `inspect`, and `flows`.
- [Configuration](usage/configuration.md): config files, precedence, the full `search` group, and environment variables.
- [Scripting & Agents](usage/scripting-and-agents.md): the machine-readable contract (`status`/`doctor --json`, `doctor` exit codes, and search's four output contracts) for automated callers, plus the [MCP server](usage/scripting-and-agents.md#mcp-server) surface (seven tools, schemas, instructions, job queue, refresh debounce).

## Tools

- [Benchmarking](tools/benchmarking.md): the codeseekr-vs-grep test-bench protocol (token/quality/time, blind judge), plus the automated agent eval (`eval/`) that gates the MCP guidance on tool-use discipline.

## Claude Code plugin

How codeseekr ships and runs as a plugin.

- [Claude Code Integration](plugin/claude-code-integration.md): installing the plugin, the bundled MCP server, the `SessionStart` hook, and CLI resolution.
- [Distribution & `bin/`](plugin/distribution-and-bin.md): why the prebuilt CLI is committed, and the Node ABI constraint.

## Contributing

- [Building from Source](contributing/building-from-source.md): the dev loop, husky hooks, and re-vendoring the committed `bin/`.
