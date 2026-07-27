# Codeseekr

**Semantic code search that runs entirely on your Mac.** Point it at one repo or many, ask in plain English (*"where do we validate JWTs?"*), and get back complete, current source — the whole enclosing function or class, with its callers, callees, and test coverage attached.

No cloud. No code ever leaves your laptop. The chunking, embeddings, vector store, and search all run locally; the only "server" is a tiny embedding daemon that manages itself.

Codeseekr is built to be **fleet-level**: one index across every repo you work on, **cross-platform** (find the iOS counterpart of an Android class) and **cross-lingual** (Kotlin and Swift share almost no tokens — embeddings bridge them; queries work in 100+ languages, Spanish included). Deep single-repo intelligence tools go further inside one codebase; codeseekr complements them by seeing across the fleet.

```bash
codeseekr index ~/work/api
codeseekr search "where do we validate JWTs?"
```

## Why it's nice

- 🔒 **Local-first.** Everything runs on-device via Apple's [MLX](https://github.com/ml-explore/mlx) on Apple Silicon. No network at query time.
- 🧠 **Understands meaning.** It finds the right code even when your words don't match the source, by combining semantic (vector) and keyword (BM25) search.
- 🕸️ **Assembled, not ranked.** A search seeds on your question, then walks the call graph out from those seeds and ranks every symbol by how many seeds converge on it. You get the symbol that matched *and* the machinery around it — what it calls, what calls it, which tests cover it — in one call. Source comes attached to the top-ranked few; the rest carry precise anchors.
- 📦 **Zero setup.** No `npm install`, no build, no native compiling. Install and go.
- 🤖 **Built for agents.** Ships as a Claude Code plugin with an MCP server — the single agent interface. Typed tool schemas, structured readiness, and a warm persistent process. One `search` returns an assembled subgraph, so an agent never has to read a name off one result and spend another call asking about it.
- ⚡ **Fast.** A warm model daemon keeps searches sub-second.
- 🖥️ **Readable by humans too.** `codeseekr serve` hosts a local, read-only web GUI over the same index: the call subgraph drawn as a graph, a symbol browser, index health, and a file viewer.

## Get started

You need an **Apple Silicon Mac**, **Node.js 24**, and **Python 3**. That's it.

### As a Claude Code plugin

```text
/plugin marketplace add bcilabs/codeseekr      # one time
/plugin install codeseekr@mach-marketplace
```

Then just ask the agent to find something. It indexes the project on first use and searches it for you.

### As a CLI

```bash
git clone git@github.com:bcilabs/codeseekr.git
alias codeseekr='node "$PWD/codeseekr/bin/codeseekr.js"'

codeseekr setup                          # one-time: provision the model
codeseekr index ~/work/api               # index a repo (incremental on re-run)
codeseekr search "retry logic" --repo api        # subgraph: top hits with source, rest as anchors
codeseekr search "retry logic" --repo api -d 3   # widen the walk for blast-radius questions
codeseekr symbols retryWithBackoff --repo api    # name you already know: no model load
```

Re-running `index` is always safe; only changed files are re-embedded, and change detection trusts a file's `(mtime, size)` stat pair so a no-op run never re-reads unchanged content. `search` also refreshes the index automatically before answering (incremental, near-free when nothing changed; opt out with `--no-refresh`), so results are never stale. Large repos with many file types you don't need (generated code, test fixtures, platform-specific files) can be slimmed with `--skip-ext`:

```bash
codeseekr index ~/work/ios-app --skip-ext .swift .m .h   # skip ObjC/Swift entirely
codeseekr reindex --skip-ext .swift .m                    # prune them if already indexed
```

### As a web GUI

```bash
codeseekr serve            # http://127.0.0.1:7337
codeseekr serve --open     # …and open it in your browser
```

It runs in the foreground; press `q`, `Esc`, or `Ctrl-C` to stop it.

Codeseekr is built for agents, but the index it produces is worth reading by hand, and a terminal is a poor surface for a graph. `serve` hosts a local GUI over the index you already have:

- **A sidebar scopes everything to the repos you pick**, and shows the language breakdown of whatever is in scope — share of indexed lines per language, so you can see what a fleet is actually made of before you search it.
- **Search** renders the assembled subgraph as a graph — symbols in columns by hop distance from a match, sized by how many seeds converge on them, with source on the top-ranked few and anchors on the rest. Blocks that carry no source say so rather than pretending to.
- **Symbols** is a filterable table over the structural index (kind, language, path glob). No model load, so it responds as you type.
- **Index** shows what `status` and `doctor` report: per-repo counts, drift, pending embeds, cache size, and which checks are failing.
- Every `file:line` anywhere in the UI opens the file with that span marked.

The server is **read-only and loopback-only**. There is no write path: it refuses non-GET requests, refuses requests carrying a foreign `Host`, and will not read a file outside a registered repository. It also skips the pre-search index refresh the CLI does (that writes) — pass `--refresh` if you want it, or reindex from a terminal. Nothing starts implicitly: the MCP server never opens a port.

## How it works

**1. Your code gets split into pieces.** Codeseekr reads each file and cuts it along real code boundaries (a function, a class, a method) using tree-sitter. Each piece is called a *chunk*. This keeps related lines together instead of cutting through the middle of a function.

The same AST walk also extracts a *structural index*: every named definition becomes a `symbols` row (name, dotted path, kind, line range, signature) and every call site becomes a `call_edges` row (callee name, enclosing caller, line). Parsing is cheap — this costs almost nothing on top of chunking — and it powers the graph fusion inside `search` with no model involved.

**Indexing is two-phase.** Phase 1 (structural) walks, parses, chunks, and writes the BM25 index plus the symbol/call tables — seconds, no model load. The repo is keyword-searchable and structurally queryable the moment phase 1 ends. Phase 2 (embedding) then converts pending chunks into vectors in cross-file batches, consulting a global embed cache first so re-chunks, renames, and forced reindexes never re-embed text the store has already seen under the current model. Phase 2 is resumable: interrupt it, and the next run picks up exactly the chunks still missing vectors. Until it finishes, search runs BM25-only and says so (`mode: keyword-only` on stderr).

**2. Each chunk gets turned into a list of numbers.** A small AI model reads a chunk and outputs a vector: a long list of numbers that captures what the code *means*. Two chunks that do similar things end up with similar numbers, even if they don't share any words. This is what lets you search by meaning.

![Text is fed through an embedding model that outputs a vector of numbers, which becomes a point in embedding space](assets/embeddings-similarity.png)

The model maps each input to a fixed-length vector, and it learns to place related things along consistent directions in that space. The classic illustration uses words: the step from *King* to *Queen* points the same way as *Man* to *Woman*, and every country sits a parallel hop from its capital. Codeseekr applies the exact same idea to code, so a function that retries failed requests lands near one that "backs off and tries again," even with no shared words.

![Word analogies as parallel vectors: King→Queen mirrors Man→Woman, and each country→capital pair points the same direction](assets/embeddings-high-dim-space.png)

**3. Those vectors get placed in a "vector database."** Think of every chunk as a dot in space, positioned by its numbers. Chunks that mean similar things land near each other, forming clusters. When you ask a question, your question becomes a dot too, and the search finds the nearest dots. The picture below shows what that space looks like once thousands of chunks are placed in it, similar things naturally group together:

![A vector space where similar items cluster together](assets/vector-db.webp)

**4. At the same time, a keyword index is built.** Vectors are great at meaning but blurry on exact spellings, so during indexing Codeseekr also feeds every chunk into a *BM25* keyword index (an `FTS5` full-text index over the chunk's code and its symbol name). BM25 is the classic ranking used by search engines: it splits text into tokens, then scores a chunk for a query by how often the query's terms appear in it (term frequency), damped so that rare, distinctive terms like `RETRY_MAX_ATTEMPTS` count for more than common ones, and normalized so long chunks don't win just by being big. This index is built once at `index` time and updated incrementally as files change, right alongside the vectors, so both ways of searching are ready before you ever type a query.

**5. Your question is searched two ways at once.** Codeseekr runs your query through both kinds of search and merges the results:


|                             | **Dense (vector) search**                                                              | **Sparse (BM25 keyword) search**                                 |
| --------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **What it matches**         | Meaning and intent                                                                     | Exact words and symbols                                          |
| **Good for questions like** | *"where do we validate JWTs?"* — finds `verifyToken()` even though "JWT" never appears | *"find `RETRY_MAX_ATTEMPTS`"* — finds the exact constant by name |
| **Strength**                | Catches the right code when your words don't match the source                          | Nails exact identifiers, error strings, rare names               |
| **Weakness**                | Can miss an exact literal you typed verbatim                                           | Misses anything phrased differently from the code                |


**6. The two result lists are fused into one.** A step called *RRF fusion* (Reciprocal Rank Fusion) takes both ranked lists and combines them, so a chunk that scored well on either search rises to the top. That's what *hybrid* means: you get the meaning-matching of dense search and the exact-match precision of sparse search in a single ranked, de-duplicated result list. A question like *"how is rate limiting configured?"* benefits from both, dense search finds the throttling logic by concept, while sparse search locks onto the literal `rateLimit` config key. When several repos are in scope, fusion is balanced per repo, so a large codebase can't drown out a small one.

**7. Hits come back as a map, and you ask for the parts you need.** Each top hit is resolved to its enclosing symbol and returned with a copy-pasteable `repo/path:line` anchor, grouped by file. The structural index annotates every block with its callers, its callees (resolved conservatively; ambiguous ones are marked external), other definitions of the same name, and test coverage.

By default that's all you get — an **outline**, no source, typically a half to a fifth the tokens. Survey with it, then pull code only where it's load-bearing: re-run the narrowed query with `--full` to attach each symbol verbatim from disk, or just `Read` an anchor. Under `--full` the output opens with a stricter contract — *treat each block as a Read you have already performed* — so an agent answers from the search result instead of re-opening files it already has.

## Learn more

The full story lives in the **[knowledge base](knowledge/INDEX.md)**: architecture, configuration, the CLI reference, the agent contract, and contributor docs.

- [Getting Started](knowledge/getting-started.md): requirements and your first search
- [Architecture Overview](knowledge/architecture/overview.md): the pipeline end to end
- [CLI Reference](knowledge/usage/cli-reference.md): every command and flag
- [Configuration](knowledge/usage/configuration.md): config files and environment variables
- [Scripting and Agents](knowledge/usage/scripting-and-agents.md): machine-readable output (`status`/`doctor --json`, and `search`'s treat-as-Read blocks) and `doctor` exit codes
- [Claude Code Integration](knowledge/plugin/claude-code-integration.md): how the plugin, MCP server, and hook fit together
- [Building from Source](knowledge/contributing/building-from-source.md): for contributors

