# Codeseekr

**Semantic code search that runs entirely on your Mac.** Point it at one repo or many, ask in plain English (*"where do we validate JWTs?"*), and get back a ranked map of what matched — then pull complete, current source for the parts you want: the whole enclosing function or class, with its callers, callees, and test coverage attached.

No cloud. No code ever leaves your laptop. The chunking, embeddings, vector store, and search all run locally; the only "server" is a tiny embedding daemon that manages itself.

Codeseekr is built to be **fleet-level**: one index across every repo you work on, **cross-platform** (find the iOS counterpart of an Android class) and **cross-lingual** (Kotlin and Swift share almost no tokens — embeddings bridge them; queries work in 100+ languages, Spanish included). Deep single-repo intelligence tools go further inside one codebase; codeseekr complements them by seeing across the fleet.

```bash
codeseekr index ~/work/api
codeseekr search "where do we validate JWTs?"
```

![Web screenshot](assets/web.jpeg)

## Why it's nice

- 🔒 **Local-first.** Everything runs on-device via Apple's [MLX](https://github.com/ml-explore/mlx) on Apple Silicon. No network at query time.
- 🧠 **Understands meaning.** It finds the right code even when your words don't match the source, by combining semantic (vector) and keyword (BM25) search.
- 🕸️ **Assembled, not ranked.** A search seeds on your question, then walks the call graph out from those seeds and ranks every symbol by how many seeds converge on it. You get the symbol that matched *and* the machinery around it — what it calls, what calls it, which tests cover it — in one call.
- 🔎 **Scan, then read.** The default answer is a scannable list of matches with confidence bands and durable handles; hand a batch of handles to `inspect` and get exactly those blocks in full. No paying for every candidate's call graph up front.
- 🔗 **Sees across repos.** Matches from different repos whose embeddings sit unusually close are flagged as likely counterparts, and `codeseekr flows` bridges repos through the contracts they share — OpenAPI routes, `.proto` RPCs, GraphQL operations.
- 📦 **Zero setup.** No `npm install`, no build, no native compiling. Install and go.
- 🤖 **Built for agents.** Ships as a Claude Code plugin with an MCP server — the single agent interface. Typed tool schemas, structured readiness, and a warm persistent process. Every result states in-band which of its blocks are real source and which are anchors, so an agent never explains code it was never given.
- ⚡ **Fast.** A warm model daemon keeps searches sub-second.
- 🖥️ **Readable by humans too.** `codeseekr serve` hosts a local, read-only web GUI over the same index: the call subgraph drawn as a graph, a symbol browser, index health, and a file viewer.

## Get started

You need an **Apple Silicon Mac**, **Node.js 24**, and **Python 3**. That's it.

### As a Claude Code plugin

```text
/plugin marketplace add imcarlost/codeseekr      # one time
/plugin install codeseekr@mach-marketplace
```

Then just ask the agent to find something. It indexes the project on first use and searches it for you.

### As a CLI

```bash
git clone git@github.com:imcarlost/codeseekr.git
alias codeseekr='node "$PWD/codeseekr/bin/codeseekr.js"'

codeseekr setup                          # one-time: provision the model
codeseekr index ~/work/api               # index a repo (incremental on re-run)
codeseekr search "retry logic" --repo api        # ranked matches + handles, no source yet
codeseekr inspect '<handle>' '<handle>'          # pull those specific blocks in full
codeseekr search "retry logic" --repo api --full # or skip ahead: the whole subgraph with source
codeseekr search "what breaks if I change retry" -d 3   # widen the walk for blast-radius questions
codeseekr symbols retryWithBackoff --repo api    # name you already know: no model load
codeseekr flows --repo api ios-app               # routes/RPCs one repo declares and another uses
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


**6. The two result lists are fused into one.** A step called *RRF fusion* (Reciprocal Rank Fusion) takes both ranked lists and combines them. The trick is that it throws the *scores* away and keeps only the *positions* — a cosine similarity and a BM25 score are different units, so adding them would be meaningless, but "near the top of both lists" is a signal either way. Each list contributes `1 / (60 + position)`, and a chunk that placed well in both accumulates from both. That's what *hybrid* means: the meaning-matching of dense search and the exact-match precision of sparse search in one de-duplicated list. A few common-sense adjustments follow — docs and tests are damped so prose and fixtures can't outrank implementation, and searching a bare identifier boosts its *definition* over its forty usages. When several repos are in scope, both the candidate pools and the final picks are balanced per repo, so a large codebase can't drown out a small one.

**7. Those hits are only the starting points.** This is the part that makes codeseekr different from a search box. The top few hits become **seeds**, and codeseekr walks the call graph outward from each one — two hops, in both directions — collecting everything it reaches. Every symbol accumulates score from every seed that routes through it, so:

> the code that the most paths run through is what surfaces.

That's *convergence*, and it finds the function that actually does the work even when it's named nothing like your question and neither search arm ranked it at all. Seeds no longer have to be right; they only have to land in the right neighbourhood. Two rules keep it honest: a symbol **splits** its score among its neighbours instead of copying it (otherwise anything with many callers wins on popularity alone — hub methods like `__init__` used to displace every real match), and an ambiguous call edge is **never** followed, because a confidently wrong edge is worse than a missing one.

```mermaid
flowchart LR
    subgraph up2["hop 2 · callers of callers"]
        LP["LoginPresenter.submit"]
        BF["BiometricFlow.unlock"]
    end
    subgraph up1["hop 1 · callers"]
        AS["AuthService.login<br/>reached by 2 seeds"]
    end
    subgraph h0["hop 0 · seeds (what matched)"]
        VJ(["verifyJwt"])
        TS(["TokenStore.read"])
    end
    subgraph down1["hop 1 · callees"]
        CN["Clock.now"]
    end

    LP --> AS
    BF --> AS
    AS --> VJ
    AS --> TS
    VJ --> CN

    classDef converge stroke-width:3px
    class AS converge
```

Arrows point the way calls actually run; the *walk* goes both ways out from the rounded seed nodes. `AuthService.login` is the payoff: neither retriever ranked it, but it sits on the path from **two** separate seeds, so it scores above either of them.

**8. You get a map first, then the code you actually want.** By default a search prints one line per match: the `repo/path:line` anchor, a confidence band, which retriever found it, the signature, and a **handle**. No source yet — that's the point, it's cheap to scan. Then `codeseekr inspect <handles...>` pulls exactly the blocks you chose, in full: verbatim source read fresh from disk, plus callers, callees, test coverage, and other definitions of the same name. `--full` skips the two-step and returns the whole assembled subgraph with source everywhere.

Handles are self-describing, not session ids, so they survive a reindex — if a symbol moved, `inspect` still finds it and tells you it moved.

(The MCP tool defaults the other way, returning the assembled subgraph with source on the top-ranked few, because an agent usually wants the machinery in one call. A human at a terminal usually wants to scan first.)

Every result opens by stating **exactly what it contains** — which blocks are real source and which are anchors you have not read. That line is not decoration: an agent told it holds source it was never given will confidently explain code from a filename.

**9. Two numbers hint at confidence, and neither is a probability.** Matches can carry a `high`/`medium`/`low` **distinctiveness** band: how far this hit stands out from a baseline of 512 random chunks. It says "this is unusual", not "this is the answer" — and on large codebases it was *measured* to carry no per-result signal at all (the band's ability to sort relevant above irrelevant came out at chance on two ~78k-chunk repos). What holds up is the whole-result reading: if nothing bands high, there's probably no answer in the index. Separately, when you search several repos, matches from *different* repos whose embeddings sit unusually close are flagged as likely **counterparts** — the same feature on iOS and Android, a client and its server. Those thresholds were measured too, and held (at the confident band: 0 false positives out of 18 deliberately mismatched repo pairs). Both are leads to verify, never conclusions.

The full walkthrough, in the same plain-English register, is in **[How search works](knowledge/architecture/how-search-works.md)**.

## Learn more

The full story lives in the **[knowledge base](knowledge/INDEX.md)**: architecture, configuration, the CLI reference, the agent contract, and contributor docs.

- [Getting Started](knowledge/getting-started.md): requirements and your first search
- **[How search works](knowledge/architecture/how-search-works.md)**: search and ranking explained from scratch, no jargon assumed
- [Retrieval](knowledge/architecture/retrieval.md): the same thing with the exact formulas, constants, and why each was chosen
- [Architecture Overview](knowledge/architecture/overview.md): the pipeline end to end
- [Contracts & Flows](knowledge/architecture/contracts-and-flows.md): how repos are bridged through the APIs they share
- [CLI Reference](knowledge/usage/cli-reference.md): every command and flag
- [Configuration](knowledge/usage/configuration.md): config files and environment variables
- [Scripting and Agents](knowledge/usage/scripting-and-agents.md): machine-readable output, the four search contracts, `doctor` exit codes, and the MCP surface
- [Claude Code Integration](knowledge/plugin/claude-code-integration.md): how the plugin, MCP server, and hook fit together
- [Building from Source](knowledge/contributing/building-from-source.md): for contributors

