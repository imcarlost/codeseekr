# Chunking

Before anything can be embedded, a file has to be split into pieces. Codeseekr chunks along **real semantic boundaries** (functions, classes, methods) rather than fixed line windows, so each chunk is a coherent unit that usually answers a query on its own. The implementation lives in `src/chunking/`.

## AST-aware splitting with tree-sitter

Each file's extension is mapped to a [tree-sitter](https://tree-sitter.github.io) grammar (`src/chunking/languages.ts`). The file is parsed into a syntax tree, and the chunker walks it collecting *definition* nodes (the node types each language spec marks as definitions: functions, classes, methods, etc.).

For each definition node:

- **If it fits** within `chunking.maxChars`, it becomes one chunk, tagged with its `startLine`/`endLine`, a dotted `symbol` path (e.g. `HybridSearch.search`), and its node `kind`. A doc comment sitting **directly above** the definition (a contiguous run of comment nodes, no blank line) is pulled into the chunk as well, so the natural-language prose stays attached to the symbol it describes — detached, it would index as a symbol-less gap chunk that outranks the definition at search time. The comment is only attached when doc + definition still fit within `maxChars`.
- **If it's too big to embed whole**, the chunker recurses into it so nested definitions chunk apart on their own boundaries. This keeps a giant class from becoming one unsearchable blob while still preserving its methods as individual chunks.

Symbol names come from the node's `name` field, with fallbacks for languages that expose the name differently (e.g. Rust `impl` blocks via `type`, methods via `declarator`).

## Gap chunks: nothing is dropped

Code that lives *outside* any captured definition (imports, top-level statements, module-level constants) would otherwise vanish. After the AST pass, the chunker scans for contiguous runs of non-blank, uncovered lines and emits them as fallback **gap chunks** (subject to the same `minChars` floor). This guarantees every meaningful line is indexed.

## Fallbacks

The chunker degrades gracefully to **line windows** in three cases:

1. **Unsupported language.** No grammar maps to the extension.
2. **Parse failure.** Any tree-sitter error falls through to line chunking.
3. **Gaps.** The uncovered-line ranges described above.

Line chunking windows the text into blocks of `<= maxChars`, breaking only on line boundaries, so line numbers stay accurate.

## Contract sources

Schema and IDL files get a second, structural treatment on top of chunking: `.proto`, `.graphql`/`.gql`, and OpenAPI `.json`/`.yaml`/`.yml` files are scanned for **contract edges** — the routes, RPC methods, GraphQL operations and schema types they declare. Those edges are what `codeseekr flows` uses to bridge repos. Extraction fails soft: an unrecognised or malformed file yields no edges rather than a failed index run, and the file is still chunked normally. See [Contracts & Flows](contracts-and-flows.md).

## Size bounds

Two config knobs (see [Configuration](../usage/configuration.md)) govern chunk size:

- `chunking.maxChars` (default `1800`): the ceiling that triggers recursion or windowing.
- `chunking.minChars` (default `24`): chunks whose trimmed content is shorter are discarded as noise.

## The `--liftoff-only` re-exec

tree-sitter grammars are multi-MB WASM modules whose parse tables compile to a few enormous functions. V8 tiers those up to its optimizing WASM compiler (Turboshaft) on a background thread and blows the compiler's Zone allocator, OOMing the process.

Pinning WASM to the baseline **Liftoff** compiler (`--liftoff-only`) avoids the ruinous tier-up. But V8 latches its WASM tier-up configuration at engine init, before any user JS runs, so a runtime `v8.setFlagsFromString()` call is too late, and `NODE_OPTIONS` can't carry a V8 flag. The flag has to be on the `node` command line at startup.

`src/bootstrap.ts` handles this: it is imported first in `cli.ts`, and if `--liftoff-only` isn't already present in `process.execArgv`, it re-execs the process once with the flag prepended. The `v8.setFlagsFromString("--liftoff-only")` call inside the chunker is kept only as a harmless belt-and-suspenders guard.
