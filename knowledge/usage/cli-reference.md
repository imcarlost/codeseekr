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

Each path is registered as a repo under its directory basename. Indexing is **incremental** (only changed files are re-embedded, deleted files are pruned), so re-running is always safe and cheap. See [Storage & Indexing](../architecture/storage-and-indexing.md).

| Flag | Meaning |
| ---- | ------- |
| `-n, --name <name>` | repo name to register under (single path only; default: directory basename) |
| `-f, --force` | re-embed every file even if it hasn't changed |
| `--ignore-gitignore` | index files that would normally be excluded by `.gitignore` |
| `--skip-ext <exts...>` | exclude files with these extensions; already-indexed files of that type are pruned on `reindex` |

## Searching

```bash
codeseekr search "how are dense and sparse results combined"
codeseekr search "validate a json web token" -k 5     # return up to 5 hits
codeseekr search "retry logic" --repo api             # restrict to one repo
codeseekr search "retry logic" --repo api web         # or several repos
codeseekr search "Store.denseSearch" --full           # full chunk bodies
codeseekr search "rate limiting" --json               # machine-readable output
```

| Flag | Meaning |
| ---- | ------- |
| `-k <n>` | maximum number of hits to return |
| `--repo <name...>` | restrict to one or more repos (by folder name); omit to search all |
| `--full` | return the full body of every hit, not just top hits |
| `--json` | emit machine-readable JSON (see [Scripting & Agents](scripting-and-agents.md)) |

By default, top hits carry their full source (an AST chunk is usually the whole answer) and lower hits are previewed. How hits are ranked is covered in [Retrieval](../architecture/retrieval.md).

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
codeseekr reindex --force                   # re-embed everything
codeseekr reindex --skip-ext .swift .m      # exclude extensions and prune any already indexed
```

`status`, `doctor`, and `reindex --dry-run` are the building blocks for automated callers; their JSON contracts and `doctor`'s exit codes are documented in [Scripting & Agents](scripting-and-agents.md). None of those three load the embedding model, so they're fast.

`--skip-ext` on `reindex` does two things at once: it excludes matching files from the walk, and removes any files of that type that are already stored in the index — same mechanism as deleted-file pruning.
