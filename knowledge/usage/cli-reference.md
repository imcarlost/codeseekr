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
codeseekr search "validate a json web token" -k 5     # up to 5 fused hits
codeseekr search "retry logic" --repo api             # restrict to one repo
codeseekr search "retry logic" --repo api web         # or several repos (balanced per repo)
codeseekr search "PIN lockout" -q "maximum attempts"  # fuse extra phrasings, one deduped set
codeseekr search "rate limiting"                      # output is agent-ready as-is (see below)
```

Search output is **graph-fused**: every top-k chunk is resolved to its innermost enclosing symbol and returned as a symbol-complete body read verbatim from disk (line-numbered like `Read` output), grouped by file. Each block carries its 1-hop call graph as short bullet lists — production callers, callees resolved to local definitions (same file, then same module; ambiguous stays `(external)`), other definitions of the same name, and test coverage (`covered by …` / `no covering tests found`). Locations in the block's own file collapse to `(this file:N)` so long paths are never repeated. The result opens with an output contract: treat each block as a `Read` already performed. Bodies are capped at `search.maxBlockLines` (default 80); a truncated block carries an exact `Read <absPath> offset=<line>` continuation hint — never whole files. The 1-hop graph is also capped per block (5 callers, 5 callees, 3 also-defined; hyper-common leaves suppress the also-defined list). `--full` lifts all of it — bodies uncapped and the graph caps raised — for an exhaustive view of a few results.

| Flag | Meaning |
| ---- | ------- |
| `-k <n>` | maximum number of hits to fuse |
| `--repo <name...>` | restrict to one or more repos (by folder name); omit to search all — multi-repo scope is rank-balanced per repo so a big repo can't starve a small one |
| `-q, --query <text>` | additional phrasing fused into the same ranked set (repeatable) |
| `-m, --mode <mode>` | `hybrid` (default) \| `semantic` (dense only) \| `keyword` (BM25 only, no model load) |
| `--full` | exhaustive view: uncap block bodies and lift the caller/callee/definition caps (and the common-leaf suppression) |
| `--debug` | raw ranked chunk objects as JSON with internal ranking fields (bypasses graph fusion) |

Search has no JSON output mode: the blocks it prints are the machine contract already (each is a verbatim on-disk `Read`). On a terminal the same output is colorized; piped, it's plain Markdown, byte-for-byte the contract. See [Scripting & Agents](scripting-and-agents.md).

How hits are ranked is covered in [Retrieval](../architecture/retrieval.md).

On an index whose embedding pass hasn't finished, search degrades to BM25-only and prints `mode: keyword-only` to stderr (the result blocks on stdout stay clean).

The structural symbol/call tables written during phase 1 power the graph fusion inside every `search` result — production callers, resolved callees, other definitions of the same name, and test coverage — with no model load. (The former standalone `symbols`, `context`, `callers`, `graph`, `outline`, `similar`, and `dupes` verbs were retired: symbol lookup is a `search --mode keyword` away, and the 1-hop blast radius now ships inside every `search` result.)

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

### Embed cache maintenance

```bash
codeseekr purge --cache            # prune with the configured limits (age, then size), then VACUUM
codeseekr purge --cache --all      # clear the cache entirely (asks first; -y to skip)
```

The cache also self-prunes after every index run, so manual pruning is rarely needed. `status` shows the current entry count and size.
