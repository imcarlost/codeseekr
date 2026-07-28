import { test } from "node:test";
import assert from "node:assert/strict";
import { zScore, percentileRank } from "../src/search/calibrate.js";
import { formatFused } from "../src/format.js";
import type { FusedResult, FusedBlock } from "../src/index.js";
import { SUBGRAPH_CONTRACT } from "../src/search/fused.js";

// --- the statistic behind cross-repo relatedness ---------------------------

test("zScore keeps resolving where percentileRank saturates", () => {
  // The null a cross-repo pair is scored against: similarities to random
  // chunks. Two hits of the SAME query both clear it outright, so percentile
  // pins at 1.0 for a real counterpart and a coincidence alike — which is the
  // exact failure that made the first implementation call everything "high".
  const nullSample = Array.from({ length: 200 }, (_, i) => 0.1 + (i / 200) * 0.25);
  const coincidence = 0.5;
  const counterpart = 0.74;

  assert.equal(percentileRank(coincidence, nullSample), 1);
  assert.equal(percentileRank(counterpart, nullSample), 1, "percentile cannot separate these");

  const zCoincidence = zScore(coincidence, nullSample);
  const zCounterpart = zScore(counterpart, nullSample);
  assert.ok(zCounterpart > zCoincidence + 2, `z separates them (${zCoincidence} vs ${zCounterpart})`);
});

test("zScore returns 0 for a degenerate sample rather than dividing by zero", () => {
  assert.equal(zScore(0.9, []), 0, "no sample is no evidence, not infinite evidence");
  assert.equal(zScore(0.9, [0.5, 0.5, 0.5]), 0, "zero-variance sample yields no z");
});

// --- rendering: repo sections, call direction, related pairs ---------------

function block(over: Partial<FusedBlock> & Pick<FusedBlock, "symbol" | "hop">): FusedBlock {
  return {
    kind: "function_declaration",
    language: "swift",
    startLine: 10,
    endLine: 12,
    score: 0.5,
    reachedBy: 1,
    via: [],
    callers: [],
    coverage: { covered: false, tests: [] },
    callees: [],
    definitions: [],
    ...over,
  } as FusedBlock;
}

/** Two repos, each with a match, plus one caller and one callee on the iOS side. */
function twoRepoFixture(): FusedResult {
  return {
    query: "machid",
    contract: SUBGRAPH_CONTRACT,
    outline: true,
    depth: 2,
    seeds: 2,
    files: [
      {
        repo: "iOS-mach",
        relPath: "Sources/Auth.swift",
        absPath: "/ios/Sources/Auth.swift",
        blocks: [
          block({ symbol: "AuthService.registerMachId", hop: 0, band: "high" }),
          block({ symbol: "AuthService.signUp", hop: 1, role: "caller", startLine: 30, endLine: 34 }),
          block({ symbol: "AuthService.persist", hop: 1, role: "callee", startLine: 50, endLine: 52 }),
        ],
      },
      {
        repo: "android-mach",
        relPath: "app/Login.java",
        absPath: "/android/app/Login.java",
        blocks: [block({ symbol: "LoginActivity.setMachId", hop: 0, language: "java" })],
      },
    ],
    related: [
      {
        a: { repo: "iOS-mach", relPath: "Sources/Auth.swift", startLine: 10, symbol: "AuthService.registerMachId" },
        b: { repo: "android-mach", relPath: "app/Login.java", startLine: 10, symbol: "LoginActivity.setMachId" },
        band: "high",
      },
    ],
  } as FusedResult;
}

test("formatFused groups output per repo, not per file", () => {
  const out = formatFused(twoRepoFixture(), { color: false });
  assert.match(out, /^## iOS-mach$/m);
  assert.match(out, /^## android-mach$/m);
  assert.doesNotMatch(out, /^## iOS-mach\/Sources/m, "the repo header must not carry a path anymore");
});

test("formatFused splits traversed blocks by call direction, not hop number", () => {
  const out = formatFused(twoRepoFixture(), { color: false });
  const callersAt = out.indexOf("callers — code that calls these");
  const callsAt = out.indexOf("calls — code these call");
  assert.ok(callersAt > 0 && callsAt > 0, "both direction sections render");

  // Each traversed symbol lands under the section its role names.
  const callersSection = out.slice(callersAt, callsAt);
  assert.match(callersSection, /AuthService\.signUp/);
  assert.doesNotMatch(callersSection, /AuthService\.persist/);
  assert.match(out.slice(callsAt), /AuthService\.persist/);

  // Matches still come first within the repo, and hop stays legible per block.
  assert.ok(out.indexOf("matches") < callersAt);
  assert.match(out, /AuthService\.signUp[\s\S]*?· hop 1/);
});

test("formatFused states cross-repo related pairs without claiming a probability", () => {
  const out = formatFused(twoRepoFixture(), { color: false });
  assert.match(
    out,
    /related: AuthService\.registerMachId \(iOS-mach\/Sources\/Auth\.swift:10\) ≈ LoginActivity\.setMachId \(android-mach\/app\/Login\.java:10\) · strongly related/,
  );
  assert.doesNotMatch(out, /\d+% (related|match)/, "never render relatedness as a percentage");
});

test("formatFused omits the related line when nothing qualified", () => {
  const res = twoRepoFixture();
  delete res.related;
  // Anchored to line start: the contract paragraph mentions "A related: line",
  // which is prose about the format rather than a claim about these results.
  assert.doesNotMatch(formatFused(res, { color: false }), /^related:/m);
  assert.match(formatFused(twoRepoFixture(), { color: false }), /^related:/m);
});

test("the output contract tells the reader how the sections are organized", () => {
  const out = formatFused(twoRepoFixture(), { color: false });
  assert.match(out, /grouped per repo/);
  assert.match(out, /not a probability/);
});
