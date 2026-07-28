Codeseekr vs grep test-bench protocol

A reusable strategy for benchmarking **codeseekr** (hybrid BM25 + dense search) against a

**grep/Glob/Read baseline**, measuring **token consumption**, **answer quality**, and **time /**

**tool calls**. 

The protocol is parameterized: you choose **how many questions**, **what type**, and **what**

**language**, then follow the same fixed procedure so runs stay comparable.

---

## 1. Parameters (define these before each run)


| Param          | Symbol  | Description                               | Example                         |
| -------------- | ------- | ----------------------------------------- | ------------------------------- |
| Question count | `N`     | Number of questions in the set            | `4`                             |
| Question types | `TYPES` | Category mix (see §2)                     | `3 semantic + 1 grep-favorable` |
| Language       | `LANG`  | Language the questions are written in     | `Spanish` (code is English)     |
| Repetitions    | `R`     | Runs per (question × arm) cell            | `1` (pilot) … `3–5` (rigorous)  |
| Arms           | —       | Fixed: `baseline` (grep) vs `codeseekr`   | —                               |
| Judge model    | —       | Model used for blind scoring              | same family, separate agent     |
| Index state    | —       | codeseekr index must be built &amp; fresh | `codeseekr status` to confirm   |


> **Total task agents = `N × 2 × R`**, plus **1 judge agent**. Budget accordingly — agents are
>
> the expensive path. Run in **pairs** (one question, both arms in parallel) to avoid hammering
>
> the machine.

---

## 2. Question taxonomy (`TYPES`)

Pick a mix that matches what you want to learn. A *fair* set is not all-semantic — include at

least one grep-favorable question so the benchmark shows where each tool wins.


| Type                              | What it stresses                                                               | Who it favors                          |
| --------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------- |
| **Cross-lingual concept**         | Question in `LANG`, code in another language; naming never matches literally   | codeseekr (semantic bridge)            |
| **Naming-divergent concept**      | The concept is real but rarely a literal keyword (limits, thresholds, retries) | codeseekr                              |
| **Architectural flow**            | Answer spans many modules / multiple implementations                           | codeseekr (recall/coverage)            |
| **Grep-favorable (exact symbol)** | A distinct identifier/constant/string that exists verbatim                     | grep (lexical exactness) — **control** |
| **Needle (single file)**          | Answer lives in one obscure file                                               | either; tests precision                |
| **Lexical decoy**                 | A term that appears literally in many *irrelevant* places                      | codeseekr (semantics filters noise)    |
| **Find all call sites**           | Enumerate every usage of a symbol                                              | grep (completeness of exact match)     |


**Picking a good grep-favorable target:** find a distinctive constant/enum that appears in a few

files, e.g.:

```bash
grep -rhoE 'const val [A-Z][A-Z0-9_]{14,}' --include='*.kt' . | sort | uniq -c | sort -n | head
```

Then craft the question around that exact symbol (we used `ACCESS_TOKEN_CONTINGENCY`).

**Writing the questions:** phrase each in `LANG` as a developer would actually ask ("¿Dónde…?",

"¿Cómo se implementa…?"). Keep each answerable from the code, with a verifiable file/line answer.

---

## 3. Procedure

### Step 0 — Preconditions

1. Confirm the index exists and is current: `codeseekr status` (note files/chunks/embedding model).
2. Create a working dir for artifacts: `/tmp/codeseekr-bench/` (answers, `metrics.csv`, `judge/`).
3. Write the `N` questions and their type labels.

### Step 1 — Run the arms (in pairs, per question, ×`R`)

For each question, spawn **two fresh subagents** with **identical prompts except the toolset**

**clause** (templates in §4). Capture each agent's returned `subagent_tokens`, `tool_uses`,

`duration_ms` (the runtime reports these — they are *measured*, not self-estimated). Append to

`metrics.csv`:

```
question,arm,run,subagent_tokens,tool_uses,duration_ms
```

Persist each answer to `/tmp/codeseekr-bench/q<N>_<arm>[_r<run>].md`.

### Step 2 — Build the blind-test packet

For each question, write a packet file with both answers under shuffled, anonymous labels

(**Answer A / Answer B**), stripping any text that reveals which arm produced it. Keep a **secret**

**mapping** (label → arm) for yourself — do **not** give it to the judge.

### Step 3 — Blind judge

Spawn **one** judge agent (template in §4) with read access to the repo. It scores each answer

on a 0–5 rubric (Correctness / Completeness / Citation quality), verifying citations against the

actual source. It must not know which arm is which.

### Step 4 — Decode &amp; aggregate

Decode the secret mapping. Aggregate per arm: total tokens, tool calls, wall time, quality.

Report per-question deltas and an overall summary. With `R > 1`, report **mean ± spread** per cell.

---

## 4. Agent prompt templates  


- Use SONNET model for agents
- Use OPUS for the judge

Substitute `{{QUESTION}}`, `{{LANG}}`, and the repo path. The **only** difference between arms is

the TOOL CONSTRAINT block.

### Task agent — shared frame

```
You are answering a developer's question about the codebase at {{REPO_PATH}}.
Code/identifiers are in {{CODE_LANG}}; the question is in {{LANG}}.

QUESTION: "{{QUESTION}}"

Produce a precise, well-cited technical answer in {{LANG}}. Cite concrete file paths and line
numbers for every claim. Explain the actual mechanism (key classes/flow).

{{TOOL_CONSTRAINT}}

When done, output EXACTLY:
ANSWER:
<cited answer in {{LANG}}>
TELEMETRY:
- search_rounds: <n>
- tool_calls_total: <n>
- files_read: <n>
- approx_lines_ingested: <n>
- search_wall_seconds: <sum of `time`-wrapped searches>
- key_files: <bullet list of most important files cited>
```

**Baseline TOOL_CONSTRAINT:**

```
To locate code you may use ONLY `Grep`, `Glob`, and `Read`. `Bash` only for non-search ops.
You are FORBIDDEN from using `codeseekr` in any form. Wrap search Bash commands in `time`.
```

**codeseekr TOOL_CONSTRAINT:**

```
To locate code you may use ONLY the codeseekr CLI via Bash plus `Read`:
`codeseekr search "<query>"` (flags: -k <n>, --full, -r <repo>). The repo is ALREADY
indexed — do not run index/setup/status. You are FORBIDDEN from `grep`, `rg`, `find -name`,
the `Grep` tool, or `Glob` for searching. Wrap each search in `time codeseekr search "..."`.
```

**MCP TOOL_CONSTRAINT (for MCP eval arm):**

```
You may use ONLY the codeseekr MCP tools (search, index, status, doctor, symbols)
plus `Read`. The repo is ALREADY indexed — do not call index/setup. You are
FORBIDDEN from `grep`, `rg`, `find -name`, the `Grep` tool, `Glob`, or `Bash`
for searching.
```

The `codeseekr` arm drives the MCP server — the shipped agent surface. The scorer
classifies `mcp__codeseekr__search` as `cs-search` and
`mcp__codeseekr__{index,status,doctor,symbols}` as `cs-admin`, with a token-bucket
decomposition per call.

### Judge agent (blind test)

```
You are an impartial judge. For each of N questions, two answers (A and B) are provided in
/tmp/codeseekr-bench/judge/Q<i>.md. You do NOT know who produced each — judge on merit only.
You have full repo read access: VERIFY the most important citations (open cited files, confirm
the claim). Penalize wrong/hallucinated citations heavily, penalize not getting the whole context (important for refactoring jobs); reward complete coverage.

Score EACH answer 0–5 (integers) on:
1. CORRECTNESS  2. COMPLETENESS  3. CITATION_QUALITY
Use the full range; do not give everything 5s. Tie is allowed.

Output: per question, a table (rows A/B; cols Correctness/Completeness/Citation/Total /15) + a
1–2 sentence justification citing at least one verification you performed + a verdict
(A better / B better / Tie). End with an aggregate table per label and the winner per question.
```

---

## 5. Metrics &amp; how to read them

- **Tokens** (`subagent_tokens`) — primary cost metric. Lower is better.
- **Tool calls** (`tool_uses`) — round-trips / search efficiency. Lower is better.
- **Wall time** (`duration_ms`) — end-to-end latency. Noisy; report but don't over-weight.
- **Quality** — blind judge total (/15 per answer, summed per arm). The only quality signal that

  matters; everything else is cost.

Read the **shape**, not just the totals: codeseekr's edge grows with conceptual / cross-lingual /

cross-module questions and shrinks toward zero on exact-symbol lookups. A run that doesn't include

a grep-favorable control can't show this.

---

## 6. Fairness &amp; validity rules

- **Identical prompts** across arms except the tool clause. No hints about where code lives.
- **Fresh agents** per cell (no shared context between arms or questions).
- **Blind judge** — never reveal arm identity; shuffle A/B per question independently.
- **Disclose `R`.** `n=1` is a pilot only; LLM nondeterminism can swing tokens 20%+. Use `R=3–5`

  for any claim you want to defend.
- **Log non-search reads** (README/CLAUDE.md) to confirm neither arm "cheated" with free context.
- **Exclude index build time** from per-query metrics, but **report it separately** for a true TCO

  picture (codeseekr has an upfront/staleness cost grep does not).
- Optional rigor: a **second judge model** + report inter-judge agreement; a fixed **ground-truth**

  **key** per question to reduce judge variance.

---

## 7. Quick-start checklist

```
[ ] codeseekr status        # index present & fresh
[ ] choose N, TYPES, LANG, R
[ ] write N questions (+ at least 1 grep-favorable control)
[ ] mkdir -p /tmp/codeseekr-bench/judge
[ ] per question: spawn baseline + codeseekr agents (×R), record metrics.csv, save answers
[ ] build anonymized A/B judge packets (keep secret mapping)
[ ] spawn 1 blind judge, collect rubric scores
[ ] decode mapping, aggregate, write report (mean ± spread if R>1)
```

8. Clean up
  - after the run delete all the helper files so the next benchmark can run on a clean slate.

---

## 9. Automated agent eval (`eval/`)

The protocol above measures **codeseekr vs grep**. A second, lighter-weight harness
under `eval/` measures something different: **how disciplined an agent is when it
uses codeseekr** — the regression guard for the MCP tool schemas and `INSTRUCTIONS`
in `src/mcp/tools.ts`. Where §1–8 need fresh agents and a blind judge, this scores a
single agent run transcript deterministically, so it can gate guidance changes in CI.

**Why it exists.** A benchmark once showed the with-codeseekr agent running *slower
and more expensive* than grep-only — codeseekr had become an orientation step layered
on top of the usual grep+read sweep (search → grep → re-read the same files), plus
reflex `--full` and serial unfused searches. The headline cost numbers said *that* it
was bad; these counters say *why*, and they move when the guidance lands.

That regression recurred on a two-repo comparison task (167k tokens / 258s vs grep's
129k / 202s for an equivalent answer), which is what drove `search` away from
returning source by default — first to an **outline**, and now to a **preview** whose
handles make the follow-up a batched `inspect` rather than a second search. Note the
counter semantics that follow from it: `reverify` only fires against files a
**`--full`** search already returned in full — reading an anchor a preview or outline
handed back is the documented next step, not a loop.

**What it scores** (`eval/score.mjs`, from a transcript's `[CALL n]` log + the
`Duration`/`Tokens`/`Tool uses` header):

| Metric | Catches | Gate |
| --- | --- | --- |
| `reverify` | grep/cat/Read that re-opens a file codeseekr already returned (the search→re-read loop). A *targeted* line-range Read is allowed; only wholesale re-reads/greps count. | ≤ 2 |
| `pctFull` | reflex `--full` inflating result tokens | ≤ 34% |
| `maxSerialRun` | back-to-back searches that should have been one call — one scoped search per question, widened with `depth`, or one batched `inspect` over several handles | ≤ 2 |
| duration / tokens | headline cost; must beat the grep-only baseline | ≤ baseline |

(`maxSerialRun` originally counted searches that should have been one fused `-q`/`queries[]`
call. That parameter was removed in 0.13.0 — RRF fused every phrasing into one pool, so a
multi-facet call spent most of its budget on dilution. The counter still measures the same
failure, just against the replacements.)

**Run it:**

```bash
node eval/score.mjs runs/<task>.md                                  # absolute gates
node eval/score.mjs --baseline runs/grep.md --candidate runs/cs.md  # gated comparison (exit 0/1)
npm run eval -- --json runs/*.md                                     # machine-readable
```

`eval/tasks.json` holds the fixed task set (multi-repo, single-repo conceptual,
exact-symbol control); `eval/README.md` has the full A/B/variant protocol;
`tests/eval-scorer.test.ts` and `tests/hybridMultiRepo.test.ts` pin the scorer and
the cross-repo balancing it surfaced. Gate on **medians with a margin** (`BASELINE_MARGIN`)
and pin the model — LLM sampling noise otherwise reads as a regression.

`eval/three-arm-findings.md` records the surface comparison that set the default output
shape (graph vs preview+inspect vs preview alone).

---

## 10. Calibration (`bench/lib/calibration.mjs`)

A third question, separate from both of the above: does the per-result
[distinctiveness](../architecture/retrieval.md#distinctiveness-per-seed) signal mean
what a reader will assume it means? `npm run bench` runs this automatically, scoring
weighted Brier, expected calibration error, equal-mass reliability bins, ROC AUC,
out-of-fold isotonic recalibration, and cross-corpus transfer. `--telemetry <path>`
points it at a `telemetry.jsonl` log instead of the default `<dataDir>` one; those
points are IPS-weighted against the `interleave()` swap so a result that was only
examined because a coin flip bumped it up a slot can't inflate high-band precision.

The order of checks matters: **discrimination before calibration error**. A percentile
rank against a random-chunk null saturates near 1.0, so judging it directly on Brier/ECE
measures its *scale* and returns a bad number regardless of how well it works — and a
transferred calibrator can post a respectable ECE while being worse than useless (it
collapses to a near-constant that happens to sit near the base rate). The verdict and
full numbers are in [bench/README.md](../../bench/README.md#phase-6-calibration--bands-stay).

