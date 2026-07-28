/**
 * Pure functions behind the per-result distinctiveness signal. No store
 * access here — everything takes plain vectors/numbers so it is directly
 * testable against synthetic distributions.
 *
 * `distinctiveness(q, hit) = position of cos(q, hit) within null(q)`, where
 * `null(q)` is the distribution of cosine similarities between the query and
 * a fixed random sample of stored chunks. This is a p-value-shaped quantity
 * (how unusual is this similarity), NOT a posterior probability that the hit
 * is relevant — that additionally requires a base rate this repository has
 * no way to estimate. Treat it as "how much does this stand out from a
 * random chunk", never as "how likely is this the answer".
 *
 * Two estimators are exposed. `sampleTailDistinctiveness` is the primary,
 * well-defined one: a percentile rank against the fixed null sample, cheap
 * and always available once the sample exists. `localFdr` is an optional
 * upgrade (Efron's two-groups model) that trades the sample tail's ~0.2pp
 * resolution ceiling for a full-corpus scan; it self-reports when its
 * estimate is unstable so the caller can fall back.
 */

/** Cosine similarity between two equal-length vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Fraction of `sample` at or below `observed`, in [0, 1]. 1.0 means `observed`
 * is at least as similar as every sampled chunk; 0.0 means less similar than
 * all of them. This IS the sample-tail distinctiveness score.
 */
export function percentileRank(observed: number, sample: number[]): number {
  if (sample.length === 0) return 0;
  let atOrBelow = 0;
  for (const v of sample) if (v <= observed) atOrBelow++;
  return atOrBelow / sample.length;
}

/** p-value-style flip of percentileRank: smaller = more unusual (more significant). */
export function toPValue(observed: number, sample: number[]): number {
  return 1 - percentileRank(observed, sample);
}

/**
 * How many standard deviations `observed` sits above the sample's mean.
 *
 * Where `percentileRank` saturates, this keeps resolving. Comparing two hits
 * from the same query against a random-chunk baseline puts both far past every
 * sampled value — percentile pins at 1.0 and a genuine counterpart becomes
 * indistinguishable from a coincidence that merely shares a word. Measured in
 * sd units the two separate cleanly, and because the scale comes from the
 * sample itself it does not need retuning per embedding model.
 *
 * Returns 0 for a degenerate (empty or zero-variance) sample rather than
 * dividing by zero — no sample means no evidence, not infinite evidence.
 */
export function zScore(observed: number, sample: number[]): number {
  if (sample.length === 0) return 0;
  const mean = sample.reduce((s, v) => s + v, 0) / sample.length;
  const variance = sample.reduce((s, v) => s + (v - mean) ** 2, 0) / sample.length;
  const sd = Math.sqrt(variance);
  return sd === 0 ? 0 : (observed - mean) / sd;
}

export type Band = "high" | "medium" | "low";

export interface BandThresholds {
  /** Distinctiveness at/above this bands "high". */
  high: number;
  /** Distinctiveness at/above this (and below `high`) bands "medium"; below it, "low". */
  medium: number;
}

export function bandFor(distinctiveness: number, thresholds: BandThresholds): Band {
  if (distinctiveness >= thresholds.high) return "high";
  if (distinctiveness >= thresholds.medium) return "medium";
  return "low";
}

/**
 * Storey's pi0 estimator: the null proportion among `pValues`. Under the
 * null, p is uniform on [0, 1], so a `(1 - lambda)` share is expected above
 * `lambda` regardless of sample size; the actual share above `lambda`, scaled
 * back up, estimates how much of the whole set is null. Excess mass below
 * `lambda` (real signal clustering near 0) pulls pi0 down. Clamped to [0, 1].
 */
export function estimatePi0(pValues: number[], lambda = 0.5): number {
  if (pValues.length === 0) return 1;
  const above = pValues.filter((p) => p > lambda).length;
  const pi0 = above / (pValues.length * (1 - lambda));
  return Math.max(0, Math.min(1, pi0));
}

export interface LocalFdrResult {
  /** 1 - local fdr, in [0, 1]. Higher is more distinctive, same direction as the sample-tail score. */
  posterior: number;
  pi0: number;
  /**
   * True when pi0 is low or the corpus sample is thin enough that the
   * estimate is unreliable (a broad query where most of the corpus looks
   * like signal, or too few points to estimate a density). Callers should
   * prefer the sample-tail score when this is set.
   */
  fallback: boolean;
}

/** Density of `values` (assumed supported on [0, 1]) at `x`, via a fixed-width histogram, normalized so uniform data reads ~1 everywhere. */
function histogramDensity(x: number, values: number[], bins: number): number {
  if (values.length === 0) return 0;
  const clamp = (v: number) => Math.min(bins - 1, Math.max(0, Math.floor(v * bins)));
  const target = clamp(x);
  let count = 0;
  for (const v of values) if (clamp(v) === target) count++;
  return (count / values.length) * bins;
}

/**
 * Local FDR via Efron's two-groups model, specialized to p-values: under the
 * null f0(p) = 1 (uniform), so fdr(p) = pi0 * f0(p) / f(p) = pi0 / f(p), where
 * `f` is the marginal density of `corpusPValues` (every corpus point's
 * p-value against the same null sample `p` was computed from). Posterior is
 * `1 - fdr`.
 */
export function localFdr(
  p: number,
  corpusPValues: number[],
  opts: { lambda?: number; bins?: number; pi0FallbackThreshold?: number; minCorpus?: number } = {},
): LocalFdrResult {
  const lambda = opts.lambda ?? 0.5;
  const bins = opts.bins ?? 20;
  const pi0FallbackThreshold = opts.pi0FallbackThreshold ?? 0.5;
  const minCorpus = opts.minCorpus ?? bins * 5;

  const pi0 = estimatePi0(corpusPValues, lambda);
  const fallback = pi0 < pi0FallbackThreshold || corpusPValues.length < minCorpus;
  const density = histogramDensity(p, corpusPValues, bins);
  const fdr = density > 0 ? Math.min(1, pi0 / density) : 1;
  return { posterior: Math.max(0, Math.min(1, 1 - fdr)), pi0, fallback };
}

/**
 * Local-FDR distinctiveness computed directly from cosine similarities: turns
 * `hitCosine` and every `corpusCosines` entry into p-values against `sample`
 * (the same fixed null sample throughout), then runs `localFdr` over them.
 */
export function localFdrDistinctiveness(
  hitCosine: number,
  corpusCosines: number[],
  sample: number[],
  opts?: Parameters<typeof localFdr>[2],
): LocalFdrResult {
  const p = toPValue(hitCosine, sample);
  const corpusP = corpusCosines.map((c) => toPValue(c, sample));
  return localFdr(p, corpusP, opts);
}
