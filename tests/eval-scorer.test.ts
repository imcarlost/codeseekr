import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error — plain ESM script, no types
import { parseTranscript, classify, metrics, gate, compare, MCP_TOKEN_MARGIN } from "../eval/score.mjs";

// The scorer is the deterministic half of the agent eval, so it needs its own
// guard: these tests pin parsing + the discipline counters against small synthetic
// transcripts that reproduce the exact patterns the MCP guidance targets.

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

// MCP transcript: one search, then a targeted Read. No chained follow-up.
const MCP_GOOD = `# Agent — MCP good
**Duration:** 180,000 ms (3m 0s)
**Tokens used:** 45,000
**Tool uses:** 4

## SEARCH LOG
\`\`\`
[CALL 1] Tool: mcp__codeseekr__search
Input: {"query": "how PIN blocking works", "repos": ["android-mach"]}
Result summary: Found Constants.kt, SPConstants.kt, PINKeyboardCV.java, BaseActivityKT.kt

[CALL 2] Tool: Read
Input: /android-mach/BaseActivityKT.kt (lines 196-223)
Result summary: forgetPIN resets attempts and logs out
\`\`\`
`;

// MCP transcript with readiness detour: failed search → doctor → re-search
const MCP_DETOUR = `# Agent — MCP detour
**Duration:** 300,000 ms (5m 0s)
**Tokens used:** 70,000
**Tool uses:** 10

## SEARCH LOG
\`\`\`
[CALL 1] Tool: mcp__codeseekr__search
Input: {"query": "PIN max attempts", "repos": ["android-mach"]}
Result summary: isError: true, code: 20, next: codeseekr setup

[CALL 2] Tool: mcp__codeseekr__doctor
Input: {"repos": ["android-mach"]}
Result summary: code: 20, runtime not provisioned

[CALL 3] Tool: mcp__codeseekr__search
Input: {"query": "PIN max attempts", "mode": "keyword", "repos": ["android-mach"]}
Result summary: Found Constants.kt
\`\`\`
`;

// MCP transcript with serial unfused searches
const MCP_SERIAL = `# Agent — MCP serial
**Duration:** 400,000 ms (6m 40s)
**Tokens used:** 90,000
**Tool uses:** 12

## SEARCH LOG
\`\`\`
[CALL 1] Tool: mcp__codeseekr__search
Input: {"query": "PIN max attempts", "repos": ["android-mach"]}
Result summary: Found Constants.kt

[CALL 2] Tool: mcp__codeseekr__search
Input: {"query": "blocked storage", "repos": ["android-mach"]}
Result summary: Found SPConstants.kt

[CALL 3] Tool: mcp__codeseekr__search
Input: {"query": "blocked UI", "repos": ["android-mach"]}
Result summary: Found PINKeyboardCV.java

[CALL 4] Tool: mcp__codeseekr__status
Input: {}
Result summary: search mode: keyword-only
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

test("classify recognises mcp__codeseekr__search as cs-search", () => {
  const p = parseTranscript(MCP_GOOD);
  const kinds = p.calls.map(classify);
  assert.equal(kinds[0], "cs-search");
});

test("classify recognises mcp__codeseekr__index/status/doctor/symbols as cs-admin", () => {
  const p = parseTranscript(MCP_DETOUR);
  const kinds = p.calls.map(classify);
  assert.equal(kinds[0], "cs-search");
  assert.equal(kinds[1], "cs-admin"); // doctor
  assert.equal(kinds[2], "cs-search");
});

const PREVIEW_ARM = `# preview arm
**Duration:** 12,000 ms
**Tokens used:** 9,000
**Tool uses:** 4

## SEARCH LOG
\`\`\`
[CALL 1] Tool: Bash (codeseekr CLI)
Input: codeseekr search "how are panics recovered" -r gin --preview
Result summary: Recovery, CustomRecoveryWithWriter, handle gin#recovery.go@51:CustomRecoveryWithWriter:abcd1234

[CALL 2] Tool: Bash (codeseekr CLI)
Input: codeseekr inspect gin#recovery.go@51:CustomRecoveryWithWriter:abcd1234
Result summary: full body of recovery.go CustomRecoveryWithWriter with callers

[CALL 3] Tool: mcp__codeseekr__inspect
Input: {"handles":["gin#tree.go@75:longestCommonPrefix:beef0001"]}
Result summary: full body of tree.go longestCommonPrefix

[CALL 4] Tool: Bash (codeseekr CLI)
Input: codeseekr search "how is the radix tree searched" -r gin --preview
Result summary: node, findCaseInsensitivePathRec
\`\`\`
`;

test("classify recognises inspect on both the CLI and MCP surfaces", () => {
  const kinds = parseTranscript(PREVIEW_ARM).calls.map(classify);
  assert.deepEqual(kinds, ["cs-search", "cs-inspect", "cs-inspect", "cs-search"]);
});

test("inspect is counted and billed, but never as a search or a reverify", () => {
  const m = metrics(parseTranscript(PREVIEW_ARM));
  assert.equal(m.csSearches, 2, "an inspect is not a search");
  assert.equal(m.csInspects, 2);
  assert.equal(m.reverify, 0, "the documented follow-up is not a re-derivation");
  assert.ok(m.inspectTokens > 0, "inspect's own cost is billed to its own bucket");
  assert.equal(m.maxSerialRun, 1, "an inspect between two searches breaks the serial run");
  assert.equal(gate(m).pass, true);
});

test("an inspect quoting the previous result does not count as a chained search", () => {
  // CALL 2 quotes CustomRecoveryWithWriter straight out of CALL 1 — that is
  // exactly what handles are for, and it must not read as hand-walking the graph.
  const m = metrics(parseTranscript(PREVIEW_ARM));
  assert.equal(m.pctChained, 0);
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
  assert.equal(m.pctChained, 0, "nothing chased out of a previous result");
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

test("MCP: a lone search chases nothing", () => {
  const m = metrics(parseTranscript(MCP_GOOD));
  assert.equal(m.csSearches, 1);
  assert.equal(m.pctChained, 0, "a first search has no previous result to quote");
});

test("MCP: searching for a name the previous result surfaced counts as chained", () => {
  // The transcript pattern this exists to catch: search, read a symbol name off
  // the result, spend the next whole search asking about that name. One
  // traversal call is supposed to have carried it already.
  const chained = `**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 2
[CALL 1] Tool: mcp__codeseekr__search
Input: {"query": "how biometric enrollment works", "repos": ["android-mach"]}
Result summary: BiometricRegistrationViewModel calls generateAsymmetricKey

[CALL 2] Tool: mcp__codeseekr__search
Input: {"query": "generateAsymmetricKey implementation", "repos": ["android-mach"]}
Result summary: CryptographyLocalDataSourceImpl`;
  const m = metrics(parseTranscript(chained));
  assert.equal(m.csSearches, 2);
  assert.equal(m.pctChained, 0.5, "the second search quotes the first result");
  assert.equal(gate(m).pass, false, "chain-chasing must fail the gate");
});

test("MCP: serial unfused searches detected", () => {
  const m = metrics(parseTranscript(MCP_SERIAL));
  assert.equal(m.csSearches, 3);
  assert.equal(m.maxSerialRun, 3, "three back-to-back searches");
});

test("MCP: readiness detour counts admin call + failed search", () => {
  const m = metrics(parseTranscript(MCP_DETOUR));
  assert.equal(m.csSearches, 2);
  assert.ok(m.readinessDetours > 0, `expected detours > 0, got ${m.readinessDetours}`);
  assert.equal(m.adminTokens > 0, true, "admin call should contribute to adminTokens");
});

test("MCP: token buckets sum roughly to total chars/4", () => {
  const m = metrics(parseTranscript(MCP_GOOD));
  const bucketSum = m.searchTokens + m.adminTokens + m.reverifyTokens + m.otherTokens;
  assert.ok(bucketSum > 0, "should have some token estimate");
  assert.ok(m.searchTokens > 0, "search tokens should be non-zero");
  assert.equal(m.adminTokens, 0, "no admin calls in this transcript");
  assert.equal(m.reverifyTokens, 0, "no reverify calls in this transcript");
  assert.ok(m.otherTokens > 0, "Read call should produce other tokens");
});

test("MCP: compare with token margin (0.05 → candidate must be ≤ baseline × 0.95)", () => {
  const base = metrics(parseTranscript(GOOD)); // 60k tokens
  const cand = metrics(parseTranscript(MCP_GOOD)); // 45k tokens

  // With 0 margin: 45k ≤ 60k → pass
  assert.equal(compare(cand, base, 0).pass, true, "45k vs 60k with no margin should pass");

  // With 0.05 margin: candidate must be ≤ 60k × 0.95 = 57k → 45k passes
  assert.equal(compare(cand, base, MCP_TOKEN_MARGIN).pass, true);

  // A candidate with 59k tokens vs 60k baseline should fail the 0.05 margin
  const tight = { ...base, tokens: 59000 };
  assert.equal(compare(tight, base, MCP_TOKEN_MARGIN).pass, false, "59k should fail 0.95 gate against 60k baseline");
});

test("MCP: cs-admin classifies status, index, doctor, symbols as admin", () => {
  const transcript = `**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 4
[CALL 1] Tool: mcp__codeseekr__status
Input: {}
Result summary: ok
[CALL 2] Tool: mcp__codeseekr__index
Input: {"paths": ["foo"]}
Result summary: indexed
[CALL 3] Tool: mcp__codeseekr__doctor
Input: {}
Result summary: code: 0
[CALL 4] Tool: mcp__codeseekr__symbols
Input: {"pattern": "foo"}
Result summary: found
`;
  const p = parseTranscript(transcript);
  const kinds = p.calls.map(classify);
  assert.deepEqual(kinds, ["cs-admin", "cs-admin", "cs-admin", "cs-admin"]);
});

test("MCP: unknown mcp__codeseekr__ tool classifies as other, not cs-search", () => {
  const p = parseTranscript(`**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 1
[CALL 1] Tool: mcp__codeseekr__frobnicate
Input: {}
Result summary: ok
`);
  assert.equal(classify(p.calls[0]), "other");
});

test("MCP: detour counts each admin call in a chain plus the failed search", () => {
  const m = metrics(parseTranscript(`**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 4
[CALL 1] Tool: mcp__codeseekr__search
Input: {"query": "x"}
Result summary: isError: true, code: 20, next: codeseekr setup
[CALL 2] Tool: mcp__codeseekr__status
Input: {}
Result summary: runtime not provisioned
[CALL 3] Tool: mcp__codeseekr__doctor
Input: {}
Result summary: code: 20
[CALL 4] Tool: mcp__codeseekr__search
Input: {"query": "x", "mode": "keyword"}
Result summary: found it
`));
  assert.equal(m.readinessDetours, 3, "1 failed search + 2 admin calls in the detour chain");
});

test("MCP: no detour when admin calls follow a successful search", () => {
  const m = metrics(parseTranscript(MCP_SERIAL));
  assert.equal(m.readinessDetours, 0, "status after successful searches is not a detour");
});

test("MCP: CLI failed search (readiness text) also counts as detour trigger", () => {
  const m = metrics(parseTranscript(`**Duration:** 1 ms
**Tokens used:** 1
**Tool uses:** 2
[CALL 1] Tool: codeseekr (via Bash)
Input: codeseekr search "PIN attempts"
Result summary: runtime not provisioned. run \`codeseekr setup\`
[CALL 2] Tool: codeseekr (via Bash)
Input: codeseekr doctor
Result summary: code 20
`));
  assert.equal(m.readinessDetours, 2, "CLI readiness failure + doctor = detour");
});
