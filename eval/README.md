# codeseekr agent eval

Agents drive codeseekr through the MCP server, and the tool schemas plus
`INSTRUCTIONS` in `src/mcp/tools.ts` are a prompt — so they can't be unit-tested.
Their only real test is whether an agent following them uses the tool
efficiently. This harness makes that measurable and repeatable so guidance
changes don't silently regress.

It exists because of a concrete failure: in a benchmark, the **with-codeseekr**
agent was *slower and more expensive* than a **grep-only** agent (11m38s /
114k tokens vs 7m27s / 100k). codeseekr had become an orientation step layered on
top of the normal grep→read sweep instead of replacing it.

That regression has since recurred: on a two-repo design-system comparison,
codeseekr cost 167k tokens / 258s against grep's 129k / 202s for a
statistically indistinguishable answer. The response was structural rather than
prompt-only — `search` now returns an **outline** by default (symbol, anchor,
call graph, no source) and only attaches bodies under `full`. This harness
guards the behavior half of that.

## What's here

- `tasks.json` — a small, stable set of fixed tasks (multi-repo, single-repo
  conceptual, exact-symbol guardrail). A regression baseline, not a coverage sweep.
  Two sets: `tasks` against proprietary repos, and `pinned` against
  `bench/repos.json`'s SHA-pinned public checkouts, which anyone can reproduce.
- `score.mjs` — the deterministic scorer. Parses a run transcript and computes
  headline cost (duration / tokens / tool uses) plus the **discipline counters**
  that explain cost and move when the guidance lands.
- `arms.mjs` — call recorder for the three-arm surface comparison. Runs one CLI
  call against the pinned index, measures it exactly, and (with `--emit`) turns
  the recorded calls into a transcript `score.mjs` parses.
- `three-arm-findings.md` — the phase-4 comparison of the graph default against
  `--preview` + `inspect` and against `--preview` alone, with the decision.

## Three-arm surface comparison

**Result: preview+inspect passes the gate (quality unchanged, 0.72× the tokens
of the default across three tasks) so it stays available and documented; the
default does not change. Preview alone answers none of the three tasks.** Read
[`three-arm-findings.md`](./three-arm-findings.md) before reaching for
`--preview` — the saving is per-candidate-you-discard and shrinks to nothing as
a task needs more of the bundle (0.41× → 0.73× → 0.89× as facet count rose).

## The metrics that matter

| Metric | What it catches | Target |
|---|---|---|
| `reverify` | grep/cat/Read that re-opens a file a **`full`** search already returned in full — the search→re-read loop that caused the regression. Reading an anchor the bundle returned is correct and is not counted. | → ~0 (gate ≤ 2) |
| `pctChained` | searches whose query quotes an identifier the **previous** result already surfaced — the agent hand-walking the call graph, one round trip per hop. The behavior traversal exists to delete. | ≤ 20% |
| `pctFull` | asking for source everywhere when the default already ships it on the top hits | ≤ 20% |
| `maxSerialRun` | back-to-back searches — traversal should have made the follow-ups unnecessary | ≤ 2 |
| `csInspects` | batched `inspect` follow-ups on preview handles. **Not gated** — an inspect is the documented next step for the preview surface, never a re-verification. Reported so the preview arm's real cost is visible: a preview that is cheap only because its follow-up is billed elsewhere has not saved anything. | — |
| duration / tokens | headline cost; must beat the grep-only baseline | ≤ baseline |

`reverify` is the one to guard hardest: it's the single counter that explains the
benchmark loss and it's cheap to compute from the paths in the transcript.

## Protocol

1. **Pin the environment.** Record the codeseekr version, the embedding model, and
   the index state (commit). Embeddings must be reproducible across runs.
2. **Run each task under two variants:**
   - `grep-only` — the floor codeseekr must beat.
   - `codeseekr` via MCP — the shipped agent surface (tool schemas + `INSTRUCTIONS`).

   When comparing a guidance change, run the current and revised `INSTRUCTIONS`
   as separate `codeseekr` arms.
3. **Three trials each**, since LLM runs are noisy. Take the median.
4. **Capture each run** as a transcript in the benchmark markdown format — a header
   with `**Duration:**`, `**Tokens used:**`, `**Tool uses:**`, and a `## SEARCH LOG`
   of `[CALL n] Tool: …` / `Input: …` / `Result summary: …` blocks. (The Desktop
   benchmark files are reference examples of this format.)
5. **Keep your quality judge.** A cheaper run only counts if the answer is still
   correct and complete — score cost only on runs that pass the judge.

## Scoring

```bash
# Scoreboard for one or more runs (absolute gates)
node eval/score.mjs runs/pin-blocking.cs-revised.md

# Gated comparison: candidate must not be more expensive than the baseline,
# and must pass the absolute discipline gates. Exit 0 = pass, 1 = fail.
node eval/score.mjs --baseline runs/pin-blocking.grep.md \
                    --candidate runs/pin-blocking.cs-revised.md

# Machine-readable for CI dashboards
node eval/score.mjs --json runs/*.md
```

## Token buckets

The scorer also reports chars/4 tokens decomposed into buckets:

| Bucket | What it tracks |
|---|---|
| `searchTokens` | Input + result of cs-search calls |
| `adminTokens` | Input + result of cs-admin calls (index, status, doctor, symbols) |
| `reverifyTokens` | Input + result of reverifying calls (re-reading surfaced files) |
| `otherTokens` | Everything else |

Headline session totals from the transcript header remain authoritative; buckets explain the total.

## Pass criteria (regression gate)

Revised guidance passes a task when, on the median trial:

- answer quality ≥ current (judge), **and**
- duration and tokens ≤ the grep-only baseline, **and**
- `reverify` ≤ 2, `pctFull` ≤ 34%, `maxSerialRun` ≤ 2.

Gate on medians with a margin (`BASELINE_MARGIN` in `score.mjs`) rather than exact numbers — LLM sampling noise will otherwise read as regressions. Pin the model.

Losing to the grep-only baseline on cost is a **hard fail**, not a soft target. That
is the exact regression this harness was built for, and it has recurred since —
most recently on a cross-repo comparison task, the question shape where codeseekr
should be furthest ahead. Keep at least one multi-repo synthesis task in the set.

**MCP TOOL_CONSTRAINT template:**
```
You may use ONLY the codeseekr MCP tools (search, index, status, doctor, symbols)
plus `Read`. The index is already built — do not call index/setup. Forbidden:
`grep`, `rg`, `Grep`, `Glob`, `Bash` search. The search tool auto-refreshes;
no `--no-refresh` needed.
```

The scorer classifies `mcp__codeseekr__search` as `cs-search` and
`mcp__codeseekr__{index,status,doctor,symbols}` as `cs-admin` — a bucket for
readiness detours. The `pctChained` counter compares each search's query against
the identifiers in the *immediately preceding* result: a hit means the agent read
a name off one answer and spent a whole round trip asking about it. Only the last
result counts, since reusing a term from four calls ago is ordinary vocabulary.
Readiness detours count the admin-call + failed-search pair.
