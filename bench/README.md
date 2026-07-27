# codeseekr engine bench

Deterministic retrieval + speed benchmark for the **engine** — distinct from
`eval/`, which measures agent *behavior*. This measures ranking quality
(recall@k, MRR), structural correctness (symbols/callers goldens), and index
timing, against a small set of pinned public repos.

```
bench/
  run.mjs            runner (library API, not CLI)
  lib/metrics.mjs    recall@k / MRR / precision / abstention / compare-logic (pure, unit-tested)
  lib/repos.mjs      blobless clone + pinned-SHA checkout
  repos.json         the pinned repo catalog (by SHA)
  queries/<repo>.json  ~15 hand-authored queries per repo
  queries/no-answer.json  queries the pinned repos genuinely do not answer
  golden/<repo>.json   deterministic symbols/callers assertions
  labels/<repo>.json   candidate-level relevance judgments (sampled queries)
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

## Candidate-level labels

`expected` is one bit per query: did the right file show up at all. It says
nothing about how much of the rest of the bundle was worth reading, and it
cannot be joined against a per-result signal like `distinctiveness`, because it
has no opinion about the results it does not name. `labels/<repo>.json` closes
that gap — for a sampled subset of queries, **every** symbol the search
surfaced carries an explicit judgment:

```jsonc
{
  "repo": "click",
  "pin": "b2e30a17…",              // the SHA the judgments were authored against
  "queries": [{
    "id": "click-01",              // must be a query in queries/click.json
    "query": "how are command line options parsed from argv",
    "candidates": [
      { "at": "src/click/parser.py#_OptionParser.parse_args", "label": "relevant",   "rationale": "…" },
      { "at": "src/click/core.py#Argument",                   "label": "irrelevant", "rationale": "…" }
    ]
  }]
}
```

**Locator grammar is deliberately not `expected`'s.** `expected` is loose (any
one of these; leaf symbol optional). A judgment names exactly one symbol —
`NoSuchOption.format_message` and `NoSuchCommand.format_message` are different
candidates with different labels — so a locator is `relPath#symbolPath` against
the **full dotted symbol path**, with a bare `relPath` reserved for a
symbol-less gap block.

**Sample** (12 of 36 queries, ~130 candidates). Selection rule, stated so it is
not cherry-picking: *the first two query ids in each (repo, category) stratum* —
click-01/02/09/10/13/14 and gin-01/02/09/10/13/14. That is balanced across both
repos and all three categories, and it is reproducible from the ids alone.

**Labeling convention.** A candidate is `relevant` when a competent engineer
answering the query would cite that symbol. Two rules do most of the work, and
both follow the convention `expected` already sets per category:

- For `exact` queries the definition is the answer, so call sites, raise sites
  and callee helpers are `irrelevant` even when they are in the same file.
- Members of an answer class (`NoSuchOption.format_message`) are `relevant`;
  tests are not, because they exercise the behavior without explaining it.

**Metrics.** `judgedPrecisionAtK` scores only the judged results — an unlabeled
candidate is excluded from the denominator rather than counted as a miss, so
the number describes retrieval and not the labeling budget. `coverage` is the
drift alarm: it should sit near 1 against the pin, and a fall means search now
returns candidates nobody has judged. `bandAgreement` is the join phase 6 needs:
per distinctiveness band, what share of judged results were relevant. It is a
report, never a gate — `distinctiveness` is not a probability of relevance.

## No-answer queries and abstention

`queries/no-answer.json` holds queries the pinned repos genuinely do not answer
(no websocket handshake in click; no bcrypt in gin), each with a `repo`, an
empty `expected`, and a `rationale` recording the grep that verified the
absence at the pin. Several are deliberate mirrors across the two repos —
"shell tab completion" is `click-08`'s target and a gin no-answer — so the set
catches a system answering from vocabulary rather than from the indexed repo.

They exist because a suppression threshold cannot be validated in the direction
that matters without them. Returning "nothing is relevant" is only safe once
you know how often it would be said about a query that *did* have an answer:

| metric | meaning |
|---|---|
| `coverage` | share of all queries the system still answers |
| `falseAbstentionRate` | answerable queries wrongly suppressed — the dangerous error |
| `trueAbstentionRate` | no-answer queries correctly suppressed |
| `falseAnswerRate` | no-answer queries answered confidently anyway |
| `precision` | of everything answered, the share that was an answerable query we got right |

`pickAbstentionThreshold` maximizes true abstention under a **hard** cap on
false abstention (default 5%) and returns `{ ok: false, reason }` when no
threshold both stays under the cap and suppresses anything. That refusal is the
documented "defer the threshold" outcome, not an error — record it, do not
relax the cap. The whole `abstention` block is pinned into `baseline.json` as a
report; `compareToBaseline` never fails on it, because no threshold has been
validated and so there is nothing to regress from.

Abstention runs in full mode only: the signal is the highest `distinctiveness`
among the bundle's retrieval seeds, and `--no-embed` has no dense arm to score
one from.

## Manual CodeGraph comparison

There is deliberately **no in-harness CodeGraph adapter**: graph queries and
ranked retrieval have different shapes, so any adapter would be an
apples-to-oranges scorer and a maintenance liability. To compare against
CodeGraph, reuse these same pinned repos and the query list by hand, following
the A/B protocol in `knowledge/tools/benchmarking.md`.
