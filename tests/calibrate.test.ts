import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cosineSimilarity,
  percentileRank,
  toPValue,
  bandFor,
  estimatePi0,
  localFdr,
  localFdrDistinctiveness,
} from "../src/search/calibrate.js";

// Pure math, tested against synthetic distributions rather than a live index
// (per the Phase 2 gate: these functions must be verifiable without store
// access at all).

test("cosineSimilarity: identical, orthogonal, and opposite vectors", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0, "zero vector yields 0, not NaN");
});

test("percentileRank: exact fraction at/below the observed value", () => {
  const sample = [0.1, 0.2, 0.3, 0.4, 0.5];
  assert.equal(percentileRank(0.35, sample), 0.6); // 0.1,0.2,0.3 <= 0.35
  assert.equal(percentileRank(0.5, sample), 1.0); // beats/ties every sample point
  assert.equal(percentileRank(0.05, sample), 0.0); // beats none
  assert.equal(percentileRank(0.3, []), 0, "empty sample never claims distinctiveness");
});

test("toPValue is the complement of percentileRank", () => {
  const sample = [0.1, 0.2, 0.3, 0.4, 0.5];
  assert.equal(toPValue(0.35, sample), 1 - percentileRank(0.35, sample));
});

test("bandFor applies high/medium/low thresholds inclusively at the boundary", () => {
  const t = { high: 0.9, medium: 0.6 };
  assert.equal(bandFor(0.95, t), "high");
  assert.equal(bandFor(0.9, t), "high");
  assert.equal(bandFor(0.89, t), "medium");
  assert.equal(bandFor(0.6, t), "medium");
  assert.equal(bandFor(0.1, t), "low");
});

/** n evenly spaced points covering (0, 1) — a deterministic stand-in for "uniform on [0,1]". */
function linspaceUniform(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (i + 0.5) / n);
}

test("estimatePi0 recovers the true null proportion from a null+signal mixture", () => {
  // 800 uniform (null) p-values + 200 clustered near 0 (signal) = 1000, true pi0 = 0.8.
  const nullPart = linspaceUniform(800);
  const signalPart = Array.from({ length: 200 }, () => 0.01);
  const pValues = [...nullPart, ...signalPart];
  assert.ok(Math.abs(estimatePi0(pValues, 0.5) - 0.8) < 1e-9);
});

test("estimatePi0 on pure uniform p-values reads close to 1", () => {
  assert.ok(Math.abs(estimatePi0(linspaceUniform(1000), 0.5) - 1.0) < 1e-9);
});

test("estimatePi0 on an empty set defaults to 1 (assume everything is null)", () => {
  assert.equal(estimatePi0([]), 1);
});

test("localFdr gives high posterior to a p-value sitting in a real signal cluster", () => {
  const nullPart = linspaceUniform(800);
  const signalPart = Array.from({ length: 200 }, () => 0.01);
  const corpus = [...nullPart, ...signalPart];
  const result = localFdr(0.01, corpus, { bins: 20 });
  assert.ok(Math.abs(result.pi0 - 0.8) < 1e-9);
  assert.equal(result.fallback, false);
  assert.ok(result.posterior > 0.8, `expected a high posterior, got ${result.posterior}`);
});

test("localFdr gives a near-zero posterior to a p-value from a pure-null region", () => {
  const nullPart = linspaceUniform(800);
  const signalPart = Array.from({ length: 200 }, () => 0.01);
  const corpus = [...nullPart, ...signalPart];
  // 0.6 sits well away from the signal cluster at 0.01.
  const result = localFdr(0.6, corpus, { bins: 20 });
  assert.ok(result.posterior < 0.05, `expected a near-zero posterior, got ${result.posterior}`);
});

test("localFdr flags fallback when pi0 is low (a broad query where most hits look like signal)", () => {
  // Every p-value near 0: pi0 estimate collapses toward 0.
  const corpus = Array.from({ length: 200 }, () => 0.01);
  const result = localFdr(0.01, corpus, { bins: 20 });
  assert.equal(result.fallback, true);
});

test("localFdr flags fallback on a too-thin corpus even with a healthy pi0", () => {
  const corpus = linspaceUniform(10); // well under the default minCorpus (bins*5)
  const result = localFdr(0.5, corpus, { bins: 20 });
  assert.equal(result.fallback, true);
});

test("localFdrDistinctiveness matches localFdr computed from p-values by hand", () => {
  const sample = linspaceUniform(100); // stand-in null sample of cosine similarities
  const corpusCosines = [...linspaceUniform(80), ...Array.from({ length: 20 }, () => 0.99)];
  const hitCosine = 0.99;

  const viaWrapper = localFdrDistinctiveness(hitCosine, corpusCosines, sample, { bins: 20 });

  const p = toPValue(hitCosine, sample);
  const corpusP = corpusCosines.map((c) => toPValue(c, sample));
  const viaManual = localFdr(p, corpusP, { bins: 20 });

  assert.deepEqual(viaWrapper, viaManual);
});
