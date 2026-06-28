import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error — plain ESM script, no types
import { parseTranscript, classify, metrics, gate, compare } from "../eval/score.mjs";

// The scorer is the deterministic half of the skill eval, so it needs its own
// guard: these tests pin parsing + the discipline counters against small synthetic
// transcripts that reproduce the exact patterns the SKILL.md changes target.

// A "bad" run: 4 serial unfused searches, reflex --full, and the search→re-read
// loop (grep + Read of files codeseekr already surfaced).
const BAD = `# Agent — bad
**Duration:** 700,000 ms (11m 40s)
**Tokens used:** 114,000
**Tool uses:** 76

## SEARCH LOG
\`\`\`
[CALL 1] Tool: codeseekr (via Bash)
Input: search "PIN max attempts" --repo android-mach --json --full
Result summary: Found Constants.kt PIN_ATTEMPTS_MAX, RepositoryImpl.kt

[CALL 2] Tool: codeseekr (via Bash)
Input: search "PIN blocked storage" --repo android-mach --json --full
Result summary: Found SPConstants.kt, PIN.kt

[CALL 3] Tool: codeseekr (via Bash)
Input: search "PIN blocked UI" --repo android-mach --json
Result summary: Found PINKeyboardCV.java

[CALL 4] Tool: codeseekr (via Bash)
Input: search "PIN reset unblock" --repo android-mach --json
Result summary: Found BaseActivityKT.kt

[CALL 5] Tool: Bash (grep)
Input: grep -rn "PIN_ATTEMPTS_MAX" /android-mach
Result summary: Found Constants.kt

[CALL 6] Tool: Bash (cat)
Input: cat Constants.kt && cat SPConstants.kt
Result summary: PIN_ATTEMPTS_MAX=5
\`\`\`
`;

// A "good" run: one fused multi-query search, snippet output, no re-verification.
const GOOD = `# Agent — good
**Duration:** 240,000 ms (4m 0s)
**Tokens used:** 60,000
**Tool uses:** 8

## SEARCH LOG
\`\`\`
[CALL 1] Tool: codeseekr (via Bash)
Input: search "PIN max attempts" -q "blocked storage" -q "blocked UI" -q "reset unblock" --repo android-mach --json
Result summary: Found Constants.kt, SPConstants.kt, PINKeyboardCV.java, BaseActivityKT.kt

[CALL 2] Tool: Read
Input: /android-mach/BaseActivityKT.kt (lines 196-223)
Result summary: forgetPIN resets attempts and logs out
\`\`\`
`;

test("parseTranscript extracts header stats", () => {
  const p = parseTranscript(BAD);
  assert.equal(p.durationMs, 700000);
  assert.equal(p.tokens, 114000);
  assert.equal(p.toolUses, 76);
  assert.equal(p.calls.length, 6);
});

test("classify buckets searches, grep, cat, and reads", () => {
  const p = parseTranscript(BAD);
  const kinds = p.calls.map(classify);
  assert.deepEqual(kinds.slice(0, 4), ["cs-search", "cs-search", "cs-search", "cs-search"]);
  assert.equal(kinds[4], "grep");
  assert.equal(kinds[5], "shell"); // cat
});

test("bad run trips every discipline gate", () => {
  const m = metrics(parseTranscript(BAD));
  assert.equal(m.csSearches, 4);
  assert.equal(m.maxSerialRun, 4, "four back-to-back searches");
  assert.equal(m.pctFull, 0.5, "two of four used --full");
  // grep re-finds Constants.kt; cat re-opens Constants.kt + SPConstants.kt — all surfaced earlier.
  assert.ok(m.reverify >= 2, `expected re-verification, got ${m.reverify}`);
  assert.equal(gate(m).pass, false);
});

test("good run passes every discipline gate", () => {
  const m = metrics(parseTranscript(GOOD));
  assert.equal(m.csSearches, 1);
  assert.equal(m.maxSerialRun, 1);
  assert.equal(m.pctFull, 0);
  assert.equal(m.reverify, 0, "the one Read targets a file with no prior cs hit by that basename pattern");
  assert.equal(gate(m).pass, true);
});

test("pre-search greps are not counted as re-verification", () => {
  const pre = `**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 2
[CALL 1] Tool: Bash (grep)
Input: grep -rn "PIN" /android-mach/Constants.kt
Result summary: Found Constants.kt
[CALL 2] Tool: codeseekr (via Bash)
Input: search "PIN max attempts" --repo android-mach --json
Result summary: Found Constants.kt`;
  assert.equal(metrics(parseTranscript(pre)).reverify, 0);
});

test("compare flags a candidate that is more expensive than the baseline", () => {
  const base = metrics(parseTranscript(GOOD));
  const cand = metrics(parseTranscript(BAD));
  assert.equal(compare(cand, base).pass, false, "bad candidate must not beat good baseline");
  assert.equal(compare(base, cand).pass, true, "good candidate beats bad baseline");
});
