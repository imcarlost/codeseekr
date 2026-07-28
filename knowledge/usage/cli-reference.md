# CLI Reference

The CLI is a committed executable; there is no global install or build step. Throughout this page, `codeseekr` means whatever you aliased the bundled CLI to; without an alias, substitute `node "<plugin-root>/bin/codeseekr.js"`. See [Getting Started](../getting-started.md) and [Distribution & `bin/`](../plugin/distribution-and-bin.md) for how to resolve it.

## Setup

```bash
codeseekr setup
```

One-time provisioning of the embedding runtime (managed venv + model download) and a model warm-up. Subsequent runs reuse it. Safe to run again; it's a no-op once provisioned. See [Embeddings & MLX](../architecture/embeddings-and-mlx.md).

## Indexing

```bash
codeseekr index                          # index the current directory (= `index .`)
codeseekr index ~/work/api               # index one repo
codeseekr index ~/work/api ~/work/web    # index several at once

# Skip file types you don't need (dot prefix optional, case-insensitive)
codeseekr index ~/work/ios-app --skip-ext .swift .m .h
codeseekr index ~/work/ios-app --skip-ext swift m h   # same thing
```

Each path is registered as a repo under its directory basename. Indexing is **incremental** (only changed files are re-processed, deleted files are pruned), so re-running is always safe and cheap. See [Storage & Indexing](../architecture/storage-and-indexing.md).

Indexing runs in **two phases**: a fast structural pass (parse + BM25 + symbol/call tables, no model load), then the embedding pass. If the runtime isn't provisioned, `index` still completes phase 1, warns, and exits `20` — keyword search works from that point; run `setup` then `index` again to embed. The embedding pass is resumable and consults a global embed cache, so `--force`, file renames, and upgrades never re-embed text already embedded under the current model.

| Flag | Meaning |
| ---- | ------- |
| `-n, --name <name>` | repo name to register under (single path only; default: directory basename) |
| `-f, --force` | re-chunk every file even if it hasn't changed (embeddings reuse the cache) |
| `--ignore-gitignore` | index files that would normally be excluded by `.gitignore` |
| `--skip-ext <exts...>` | exclude files with these extensions; already-indexed files of that type are pruned on `reindex` |
| `--structural-only` | phase 1 only: parse + BM25 + symbols, skip embedding entirely (exit 0) |
| `--no-cache` | skip embed-cache lookups for this run; fresh embeds overwrite suspect cache entries |

Phase 2 drains pending chunks in priority order: `src` files first, then tests, then docs, so the highest-signal code becomes semantically searchable earliest. Interrupting and resuming keeps that order.

## Searching

```bash
codeseekr search "how are dense and sparse results combined"
codeseekr search "validate a json web token" -k 5     # 5 retrieval seeds to grow from
codeseekr search "retry logic" --repo api             # restrict to one repo
codeseekr search "retry logic" --repo api web         # or several repos (balanced per repo)
codeseekr search "what breaks if I change retry" -d 3 # widen the call-graph walk
codeseekr search "retry logic" -d 0                   # no traversal, pure retrieval
codeseekr search "hybrid retriever class" --full      # the assembled subgraph, source everywhere
```

### An assembled subgraph, not a ranked list

Search does not return "the top k chunks". It retrieves seeds, resolves each to its innermost enclosing symbol, then **walks `call_edges` out from every seed** (default 2 hops, `--depth`/`-d` to change) and ranks the whole set by how much seed relevance flows into each symbol. A symbol that several seeds route through outranks one that a single retriever liked, which is how the load-bearing collaborator surfaces even when it is named nothing like the query.

Each parent splits its outflow across its resolved edges rather than handing every neighbour a full copy, so a symbol with many callers cannot win on edge count alone. Without that, hub symbols (`__init__`, `main`, `String`) displaced every seed.

Ask **one question in prose**. Keyword-stuffing a query degrades the seeds, and the identifiers you were trying to name come back on their own. Two unrelated things are two searches; to widen one question raise `-d`, not the word count.

### Two shapes: preview (default) and `--full`

**Preview is what `search` prints by default.** One entry per matched symbol: the `repo/path:line` anchor, the [distinctiveness band](../architecture/retrieval.md#distinctiveness-per-seed), which retriever(s) found it (`evidence: dense, sparse`), the signature (or first couple of lines), and a **handle**. No source and no call-graph refs — that is the trade. It is the shape for scanning many candidates before committing to reading any of them; follow up on the ones that matter with `codeseekr inspect <handles...>`, which returns those specific blocks in full in one round trip.

**`--full`** returns the assembled subgraph instead: verbatim on-disk source on every block, line-numbered like `Read` output, with the 1-hop graph attached and the per-block caps lifted. Bodies still respect `search.maxBlockLines` (default 80) and end in an exact `Read <absPath> offset=<line>` continuation hint — never whole files.

> The MCP `search` tool defaults the other way (assembled subgraph, source on the top few, `[outline]` on the rest) and takes `detail: "preview"` to opt in. An agent usually wants the machinery in one call; a human at a terminal usually wants to scan first.

Whichever shape you get, the result **opens with a `contract` line stating what it contains**, and each block re-declares individually. A fenced block is a `Read` already performed; an `[outline]` block is a location you have not read. Describing what an `[outline]` symbol does from its name alone is the one error the format is built to prevent — so the contract reflects what actually shipped, not which flag you passed.

Output is sectioned per repo: **matches** first, then **callers** (code that transitively calls them) and **calls** (code they transitively call). Every traversed symbol states the edge that pulled it in (`via: calls X` / `via: called by X`), so the bundle reads as a chain rather than a pile. When several repos are in scope, a trailing `related:` line pairs matches whose embeddings sit unusually close — likely counterparts across platforms or across a client/server boundary. It is a lead to verify, not a probability.

The 1-hop graph renders as short bullet lists — production callers, callees resolved to local definitions (same file, then same module; ambiguous stays `(external)`), other definitions of the same name, and test coverage (`covered by …` / `no covering tests found`). Locations in the block's own file collapse to `(this file:N)`. Caps: 5 callers, 5 callees, 3 also-defined, with the also-defined list suppressed entirely for hyper-common leaves; `--full` lifts all of them.

| Flag | Meaning |
| ---- | ------- |
| `-k, --limit <n>` | retrieval seeds to grow the subgraph from (default 5) |
| `-r, --repo <name...>` | restrict to one or more repos (by folder name or path); omit to search all — multi-repo scope is balanced per repo so a big repo can't starve a small one |
| `-d, --depth <n>` | call-graph hops expanded from each seed (default 2; `3` for blast-radius questions; `0` for pure retrieval) |
| `-m, --mode <mode>` | `hybrid` (default) \| `semantic` (dense only) \| `keyword` (BM25 only, no model load) |
| `--full` | assembled subgraph instead of the preview: verbatim source on every block, graph refs attached, caps lifted |
| `--debug` | raw ranked chunk objects as JSON with internal ranking fields (bypasses traversal) |
| `--no-refresh` | skip the automatic incremental index refresh before searching |

Search auto-refreshes the index before answering (incremental, near-free when nothing changed), so results are never stale; `--no-refresh` or `search.autoRefresh: false` opts out. A refresh failure degrades to a stderr warning and never blocks the search.

Search has no JSON output mode: what it prints is the machine contract already. On a terminal the same output is colorized; piped, it's plain Markdown, byte-for-byte the contract. See [Scripting & Agents](scripting-and-agents.md).

How results are found and ranked is covered in [How search works](../architecture/how-search-works.md) (plain English) and [Retrieval](../architecture/retrieval.md) (the mechanics).

On an index whose embedding pass hasn't finished, search degrades to BM25-only and prints `mode: keyword-only` to stderr (the result blocks on stdout stay clean).

The structural symbol/call tables written during phase 1 power the graph assembly inside every `search` result with no model load. (The former standalone `context`, `callers`, `graph`, `outline`, `similar`, and `dupes` verbs were retired: the 1-hop blast radius now ships inside every `search` result. Multi-query fusion — `-q`/`queries[]` — was removed in 0.13.0; see [Retrieval](../architecture/retrieval.md#cross-repo-balancing).)

## Inspecting handles

```bash
codeseekr inspect 'api#src/auth.ts@42:AuthService.verifyJwt:a1b2c3d4'
codeseekr inspect "$H1" "$H2" "$H3"        # batch them — one call, not three
codeseekr inspect "$H1" --full             # lift the caller/callee/definition caps
```

The follow-up to a preview search. Each handle resolves independently and comes back as the **same** full block `--full` search would have produced — source plus the 1-hop graph. Nothing else is pulled in: `inspect` answers exactly the handles given, with no traversal or convergence scoring of its own.

A handle is self-describing (`<repo>#<path>@<line>:<symbolPath>:<hash8>`), not a result-set id, so it survives reindexing. Each entry reports how it resolved:

| Status | Meaning |
| ---- | ------- |
| `exact` | found at the recorded location, content unchanged |
| `moved` | found by symbol path — the line or the file moved, content unchanged |
| `changed` | found, but the content differs now (the block is still returned) |
| `gone` | nothing resolves at any tier |

A handle that fails to resolve **does not fail the batch** — it just carries its own status. Full mechanics in [Retrieval](../architecture/retrieval.md#handles-and-inspect).

## Cross-repo flows

```bash
codeseekr flows                       # every cross-repo contract flow, ranked
codeseekr flows -r api ios-app        # scoped to some repos
codeseekr flows -k 5                  # top 5
```

Routes, RPC methods, GraphQL operations and schema types **declared** in one repo (an OpenAPI spec, a `.proto` service, a GraphQL schema) and **used** in another, ranked by how many repos a token spans. This is the "what depends on this API" question that `call_edges` cannot answer, because the two sides never call each other in-process.

The two sides are not equally trustworthy and the output says so: `declares` locations are parsed from the schema; `uses` locations are a **lexical proposal** (a literal match on the route's static segments, or on an rpc/graphql leaf name) — verify before treating one as a proven call site. Returns nothing when no contract sources are indexed. See [Contracts & Flows](../architecture/contracts-and-flows.md).

| Flag | Meaning |
| ---- | ------- |
| `-r, --repo <name...>` | restrict to these repos |
| `-k, --limit <n>` | max flows returned, highest-scoring first (default 20) |

## Looking up symbols

When you can already name the thing, don't spend a semantic search on it. `symbols` queries the structural tables directly — no model load, no embedding round-trip, no ranking. It is the cheapest command here.

```bash
codeseekr symbols verifyJwt                        # exact leaf name or namePath
codeseekr symbols 'handle%'                        # % switches to SQL LIKE
codeseekr symbols Pictogram -r android ios         # the same name across repos
codeseekr symbols -k class -p '*/src/*' -n 100     # by kind and path, no name
codeseekr symbols verifyJwt --json                 # raw rows for scripting
```

Rows lead with a repo-qualified anchor and carry the signature when one was captured:

```text
2 symbols:
  AuthService.verifyJwt (method) — api/src/auth.ts:10-20
    async verifyJwt(token: string)
```

| Flag | Meaning |
| ---- | ------- |
| `[pattern]` | exact leaf name or `namePath`; include `%` for SQL `LIKE`. Omit to list everything. |
| `-r, --repo <name...>` | restrict to these repos |
| `-k, --kind <kind>` | filter by symbol kind (`function`, `method`, `class`, `interface`, …) |
| `-l, --language <lang>` | filter by language |
| `-p, --path-glob <glob>` | GLOB on the repo-relative path — shell wildcards, not SQL (`*/src/*`, `*.kt`) |
| `-n, --limit <n>` | max results (default 50) |
| `--json` | raw symbol rows as JSON |

This is the CLI half of the `symbols` MCP tool; both render identical rows.

## Web GUI

```bash
codeseekr serve                     # http://127.0.0.1:7337
codeseekr serve --open              # …and open it in a browser
codeseekr serve --port 8080
```

| Flag | Meaning |
| ---- | ------- |
| `-p, --port <n>` | port to bind (default 7337; walks forward if taken) |
| `-H, --host <host>` | interface to bind (default `127.0.0.1`) |
| `--open` | open the URL once the server is listening |
| `--refresh` | refresh the index before each search, as the CLI does |

Runs in the foreground until you press `q`, `Esc`, or `Ctrl-C`. The defaults also come from config (`serve.port`, `serve.host`) and the environment (`CODESEEKR_SERVE_PORT`, `CODESEEKR_SERVE_HOST`); see [Configuration](configuration.md).

The server is **read-only and loopback-only**: GET requests only, a validated `Host` header, and file reads confined to registered repository roots. It also skips the pre-search index refresh, because that writes — `--refresh` opts back in. Binding `--host` to anything other than the loopback address exposes your indexed source to anyone who can reach the machine, and the CLI says so on startup.

## Managing the index

```bash
codeseekr repos list              # list registered repos
codeseekr repos remove api        # unregister a repo and drop its chunks

codeseekr status                  # human-readable summary of what's indexed
codeseekr status --json           # machine-readable snapshot

codeseekr doctor                  # health check; exit code signals what's wrong
codeseekr doctor --json           # full diagnostic

codeseekr reindex                           # incremental refresh of all repos
codeseekr reindex --repo api web            # or just some repos
codeseekr reindex --dry-run                 # report drift without re-embedding
codeseekr reindex --force                   # re-chunk everything (embeddings reuse the cache)
codeseekr reindex --skip-ext .swift .m      # exclude extensions and prune any already indexed
codeseekr reset                             # erase the index database and start over
```

`reset` erases the index database entirely — all repos, chunks, embeddings, and the embed cache; the Python runtime and downloaded models are kept. It asks for confirmation (`-y` to skip) and never touches anything else in the data dir. Use it after switching embedding models: indexing against a store embedded with a different model fails fast and names this command (and `doctor` reports the mismatch as exit `50`), so there is no need to delete the database by hand. Afterwards, `codeseekr index <path>` each project again.

`status`, `doctor`, and `reindex --dry-run` are the building blocks for automated callers; their JSON contracts and `doctor`'s exit codes are documented in [Scripting & Agents](scripting-and-agents.md). None of those three load the embedding model, so they're fast.

`--skip-ext` on `reindex` does two things at once: it excludes matching files from the walk, and removes any files of that type that are already stored in the index — same mechanism as deleted-file pruning.

### Purging

```bash
codeseekr purge api                # remove a repo and all of its indexed data
codeseekr purge --cache            # prune the embed cache (age, then size), then VACUUM
codeseekr purge --cache --all      # clear the cache entirely (asks first; -y to skip)
codeseekr purge --telemetry        # delete the local search telemetry log
```

The embed cache also self-prunes after every index run, so manual pruning is rarely needed; `status` shows the current entry count and size. `--telemetry` deletes `<dataDir>/telemetry.jsonl`, which only exists if you opted into [telemetry](../architecture/retrieval.md#optional-telemetry) — it is local-only and off by default.
