# Retrieval

A query is answered by **two retrievers running in parallel**, fused into one ranked list, re-ranked by path, and de-duplicated per file. The implementation is `HybridSearch` in `src/search/hybrid.ts`.

## Why hybrid

Neither retriever alone is enough:

- **Dense** (vector / cosine) captures *meaning*: "validate a json web token" finds JWT verification code even when the words don't match. But it can miss exact identifiers.
- **Sparse** (BM25 keyword) nails exact tokens (`Store.denseSearch`, an error code, a config key) but is blind to paraphrase.

Running both and merging gets the best of each.

## The flow

1. **Resolve repos.** If `--repo` names are given, they're resolved to repo IDs (by name, then by path). If named repos match nothing, the search returns empty rather than silently searching everything.
2. **Embed the query.** The query is wrapped in Qwen3-Embedding's instruction format (see below) and embedded once.
3. **Pull candidates.** Each retriever returns up to `k = max(search.candidates, limit)` hits: dense via `Store.denseSearch` (cosine over sqlite-vec), sparse via `Store.bm25Search` (FTS5 BM25).
4. **Fuse with RRF.** The two ranked lists are merged with Reciprocal Rank Fusion.
5. **Re-rank by path.** Each fused score is multiplied by a path weight that demotes docs and tests.
6. **Dedup per file.** Cap how many chunks any one file may contribute, then take the top `limit`.

## Reciprocal Rank Fusion (RRF)

RRF fuses **ranks, not raw scores**, which is what makes it robust: the dense retriever's cosine distances and BM25's scores live on incomparable scales, so adding them directly would be meaningless. Instead each retriever contributes `1 / (rrfK + rank)` for every hit, summed per chunk:

```
score(chunk) = Σ  1 / (rrfK + rank_in_that_retriever)
            retrievers
```

A chunk that ranks well in *both* retrievers accumulates from both and rises to the top. `search.rrfK` (default `60`) is the damping constant; larger values flatten the contribution of top ranks.

## Path-aware re-ranking

The whole fused candidate pool is hydrated (not just the top `limit`) so re-ranking can reshuffle everything. Each chunk's score is multiplied by a weight based on its path:

- **Docs** (`.md`, `.mdx`, `.markdown`, `.txt`, `.rst`, `.adoc`) get `search.docPenalty` (default `0.55`).
- **Tests** (paths under `tests/`, `__tests__/`, `spec/`, or `*.test.*` / `*.spec.*`) get `search.testPenalty` (default `0.7`).
- **Everything else** gets `1.0`.

This ensures a query like *"how is rate limiting done"* surfaces the implementation, not the doc that mentions it or the test that exercises it.

## Per-file dedup

Finally, results walk the re-ranked list keeping per-file counters: a file may contribute at most `search.maxPerFile` **gap chunks** (symbol-less fragments like headers and imports, default `2`) and at most **2× `search.maxPerFile`** symbol-bearing chunks. The looser cap for definitions stops a file's own prose fragments from evicting the symbols they describe. This keeps one large or repetitive file from flooding the results, then the first `limit` survivors are returned.

## Cross-repo balancing

When `--repo` names **several** repositories, fusing all of their chunks into one
candidate pool would let a dominant repo (more matching chunks, or a closer lexical
/ semantic fit) fill every slot and **starve** the others — nothing in the score
fusion, path re-rank, or per-*file* dedup guarantees each named repo appears.

To prevent that, a multi-repo search runs **one independent RRF pass per named
repo** and returns the results grouped by repo (`RepoResults[]`), each with its own
`limit` budget. `searchPerRepo` returns that grouped shape; the flat `search` path
applies the same per-repo pools internally, so batching repos into one call always
returns a balanced set instead of forcing a follow-up per-repo search.

A single repo (or the all-repos case, when `--repo` is omitted) still uses the flat
path, where there is nothing to starve.

> Multi-query fusion (`queries[]`, CLI `-q`) used to live here and is **gone**.
> It was sold as "one call for a multi-facet question", but RRF fuses ranks into
> a single pool: five unrelated facets sharing eight slots meant each got a hit
> or two and the rest of the budget was dilution. Traversal covers the real need
> (one question, the machinery around it) without that failure mode, and `depth`
> is the dial for widening.

> This starvation was caught by the agent eval's `maxSerialRun` counter: a fused
> `--repo android-mach iOS-mach` search returned android-only hits, forcing a
> separate iOS search. See [benchmarking](../tools/benchmarking.md).

## Traversal

Retrieval stops here, and it only has to land *somewhere in the neighbourhood*.
`search/traverse.ts` takes the ranked hits as **seeds**, resolves each to its
enclosing symbol, and runs a level-synchronous BFS over `call_edges` in both
directions (`search.traversal.depth`, default 2 hops):

- **Downstream** via `getCallEdgesInRange`, resolved through `resolveCallee`
  (same file → same module → repo-unique). An unresolvable callee stays external
  and is **not** followed: a confidently wrong edge is worse than a missing one.
- **Upstream** via `getCallersOf`, with each `caller_name_path` mapped back to a
  real enclosing symbol; an ambiguous name yields nothing rather than a guess.

Each node's score is the seed relevance flowing into it, and scores **accumulate**
rather than max — that is what makes convergence beat rank. A parent's outflow is
`score × decay`, **split across its resolved edges** (out-degree normalization, as
in PageRank). Skipping that split lets a symbol with sixteen edges inject sixteen
times its own weight into the graph; on the bench that put three `__init__`
methods above every seed and cut the share of answers arriving with source from
97% to 78%.

Cycles terminate because a node is expanded at most once, and the whole set is cut
to `search.traversal.budget` (default 12) in score order. That budget is calibrated
for the default depth and scales with `--depth`, so asking for a wider walk does not
throw the extra ring away at the same cap. It never falls below `limit`.

## Result shape

Each retrieval hit carries `repoName`, `relPath`, `startLine`/`endLine`, `symbol`, `kind`, `score`, the `content`, and the `denseRank`/`bm25Rank` it held in each retriever. After traversal each block additionally carries `hop`, `reachedBy` (distinct seeds converging on it) and `via` (the edge it arrived on). Bodies are symbol-complete but capped at `search.maxBlockLines` (default 80) with a continuation hint, and go to the top `search.traversal.bodies` symbols only; `--full` lifts both. See the [CLI Reference](../usage/cli-reference.md) and [Scripting &amp; Agents](../usage/scripting-and-agents.md).