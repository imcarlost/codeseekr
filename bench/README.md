# codeseekr engine bench

Deterministic retrieval + speed benchmark for the **engine** — distinct from
`eval/`, which measures agent *behavior*. This measures ranking quality
(recall@k, MRR), structural correctness (symbols/callers goldens), and index
timing, against a small set of pinned public repos.

```
bench/
  run.mjs            runner (library API, not CLI)
  lib/metrics.mjs    recall@k / MRR / compare-logic (pure, unit-tested)
  lib/repos.mjs      blobless clone + pinned-SHA checkout
  repos.json         the pinned repo catalog (by SHA)
  queries/<repo>.json  ~15 hand-authored queries per repo
  golden/<repo>.json   deterministic symbols/callers assertions
  baseline.json      committed metrics baseline (sections: full / structural)
  results/           gitignored per-run JSON
```

## Running

```bash
npm run bench        # full: index+embed, hybrid retrieval, timing (Apple Silicon)
npm run bench:ci     # --no-embed: phase-1 only, BM25 retrieval, goldens (any OS)
node bench/run.mjs --update-baseline   # rewrite the matching baseline section
node bench/run.mjs --cli-smoke         # + one real CLI query for wiring realism
```

Full mode needs MLX (Apple Silicon) and downloads the model on first run. The
committed `baseline.json` is the shared artifact; the full section is authored
locally, the `structural` section is CI-reproducible.

The regression gate (exit 1) fires when overall recall@k or MRR drops more than
0.05 absolute, any structural golden regresses pass→fail, or phase-1 time
regresses more than 30% (wide on purpose — laptops are noisy). `full` and
`structural` numbers are never compared against each other.

## Authoring ground truth

`queries/<repo>.json` — array of:

```jsonc
{
  "id": "click-01",
  "category": "semantic",           // semantic | exact | structural-adjacent
  "query": "how are options parsed",
  "expected": ["src/click/parser.py", "src/click/core.py:Option"], // path or path:leafSymbol; any one match counts
  "k": 5,
  "rationale": "why these are correct — makes re-verification against the pin fast"
}
```

`expected` entries are `relPath` or `relPath:leafSymbol` (leaf = last dotted
segment). Ground truth is hand-authored against the pinned SHA; `rationale`
documents the verification so pins never silently rot.

`golden/<repo>.json` — deterministic structural assertions:

```jsonc
{
  "symbols": [{ "id": "...", "name": "Engine", "expectPathContains": "gin.go", "rationale": "..." }],
  "callers": [{ "id": "...", "callee": "Next", "minCallers": 1, "rationale": "..." }]
}
```

Goldens run only once the `symbols`/`callers` library API exists (proposition
1); before then the runner skips them cleanly.

## Manual CodeGraph comparison

There is deliberately **no in-harness CodeGraph adapter**: graph queries and
ranked retrieval have different shapes, so any adapter would be an
apples-to-oranges scorer and a maintenance liability. To compare against
CodeGraph, reuse these same pinned repos and the query list by hand, following
the A/B protocol in `knowledge/tools/benchmarking.md`.
