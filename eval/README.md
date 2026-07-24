# codeseekr skill eval

The skill is a prompt, so it can't be unit-tested — its only real test is whether
an agent following it uses the tool efficiently. This harness makes that
measurable and repeatable so SKILL.md changes don't silently regress.

It exists because of a concrete failure: in a benchmark, the **with-codeseekr**
agent was *slower and more expensive* than a **grep-only** agent (11m38s /
114k tokens vs 7m27s / 100k). codeseekr had become an orientation step layered on
top of the normal grep→read sweep instead of replacing it. The SKILL.md changes
that followed target that, and this harness guards against it coming back.

## What's here

- `tasks.json` — a small, stable set of fixed tasks (multi-repo, single-repo
  conceptual, exact-symbol guardrail). A regression baseline, not a coverage sweep.
- `score.mjs` — the deterministic scorer. Parses a run transcript and computes
  headline cost (duration / tokens / tool uses) plus the **discipline counters**
  that explain cost and move when the guidance lands.

## The metrics that matter

| Metric | What it catches | Target |
|---|---|---|
| `reverify` | grep/cat/Read that re-opens a file codeseekr already returned — the search→re-read loop that caused the regression | → ~0 (gate ≤ 2) |
| `pctFull` | reflex `--full` inflating result tokens | ≤ 34% |
| `maxSerialRun` | back-to-back searches that should have been one fused multi-query call | ≤ 2 |
| duration / tokens | headline cost; must beat the grep-only baseline | ≤ baseline |

`reverify` is the one to guard hardest: it's the single counter that explains the
benchmark loss and it's cheap to compute from the paths in the transcript.

## Protocol

1. **Pin the environment.** Record the codeseekr version, the embedding model, and
   the index state (commit). Embeddings must be reproducible across runs.
2. **Run each task under three variants:**
   - `grep-only` — the floor the codeseekr variants must beat.
   - `codeseekr + current SKILL`.
   - `codeseekr + revised SKILL`.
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

A revised SKILL passes a task when, on the median trial:

- answer quality ≥ current (judge), **and**
- duration and tokens ≤ the grep-only baseline, **and**
- `reverify` ≤ 2, `pctFull` ≤ 34%, `maxSerialRun` ≤ 2.

Gate on medians with a margin (`BASELINE_MARGIN` in `score.mjs`) rather than exact numbers — LLM sampling noise will otherwise read as regressions. Pin the model.

## MCP eval arm

A third arm, `mcp` (instructions-only, no SKILL.md), tests whether the MCP schema surface alone produces the same quality with fewer tokens (an optional fourth, `mcp-thin-skill`, exists if `mcp` underperforms on discipline counters). The MCP gate is tighter than the general one: `tokens ≤ baseline × 0.95` — pass `--margin 0.05` to the scorer's comparison mode (`MCP_TOKEN_MARGIN` in `score.mjs`).

**MCP TOOL_CONSTRAINT template:**
```
You may use ONLY the codeseekr MCP tools (search, index, status, doctor, symbols)
plus `Read`. The index is already built — do not call index/setup. Forbidden:
`grep`, `rg`, `Grep`, `Glob`, `Bash` search. The search tool auto-refreshes;
no `--no-refresh` needed.
```

The scorer classifies `mcp__codeseekr__search` as `cs-search` and
`mcp__codeseekr__{index,status,doctor,symbols}` as `cs-admin` — a new bucket for
readiness detours. The `pctFused` counter detects MCP `queries[]` (schema-native
fusion) and CLI `-q` (flag fusion). Readiness detours count the admin-call +
failed-search pair.
