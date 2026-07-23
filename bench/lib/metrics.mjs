/**
 * Retrieval metrics and the regression-gate comparison logic for the speed
 * bench. Kept pure and dependency-free so tests/bench-metrics.test.ts can unit
 * them without any network, model, or store.
 *
 * An `expected` entry is either a repo-relative path ("src/click/core.py") or a
 * path:leafSymbol pair ("src/click/core.py:invoke"). A result "matches" an
 * expected entry when the result's relPath equals the path AND, when a symbol
 * is specified, the result's symbol's leaf segment equals it. Any one expected
 * match in the top-k counts as a hit.
 */

/** Parse an expected entry into { path, symbol? }. */
export function parseExpected(entry) {
  const idx = entry.lastIndexOf(":");
  // A ":" that's part of a Windows-style drive or a line range would be
  // unusual for repo-relative paths; treat the last ":" as the symbol sep only
  // when what follows looks like an identifier.
  if (idx > 0) {
    const tail = entry.slice(idx + 1);
    if (/^[A-Za-z_$][\w$]*$/.test(tail)) {
      return { path: entry.slice(0, idx), symbol: tail };
    }
  }
  return { path: entry };
}

/** Leaf segment of a dotted symbol path ("A.b.c" -> "c"); undefined stays undefined. */
export function leafSymbol(symbol) {
  if (!symbol) return undefined;
  const parts = symbol.split(".");
  return parts[parts.length - 1];
}

/** True if a single result satisfies a single expected entry. */
export function resultMatches(result, expected) {
  const { path, symbol } = parseExpected(expected);
  if (result.relPath !== path) return false;
  if (!symbol) return true;
  return leafSymbol(result.symbol) === symbol;
}

/**
 * Rank (1-based) of the first result matching ANY expected entry, or 0 if none
 * of the top results match. `results` is an ordered array of {relPath, symbol}.
 */
export function firstMatchRank(results, expected) {
  for (let i = 0; i < results.length; i++) {
    if (expected.some((e) => resultMatches(results[i], e))) return i + 1;
  }
  return 0;
}

/** recall@k for one query: 1 if any expected entry is in the top-k, else 0. */
export function recallAtK(results, expected, k) {
  const rank = firstMatchRank(results.slice(0, k), expected);
  return rank > 0 ? 1 : 0;
}

/** Reciprocal rank for one query: 1/rank of the first match, or 0 if none. */
export function reciprocalRank(results, expected) {
  const rank = firstMatchRank(results, expected);
  return rank > 0 ? 1 / rank : 0;
}

/** Mean over an array of per-query scores (0 for empty). */
export function mean(xs) {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Aggregate per-query outcomes into recall@k + MRR, overall and grouped by a
 * key extractor (category or repo). Each outcome is
 * { key, recall, rr } where recall is 0/1 at the query's own k.
 */
export function aggregate(outcomes) {
  const overall = { recallAtK: mean(outcomes.map((o) => o.recall)), mrr: mean(outcomes.map((o) => o.rr)), n: outcomes.length };
  const byKey = (extract) => {
    const groups = new Map();
    for (const o of outcomes) {
      const key = extract(o);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    const out = {};
    for (const [key, list] of groups) {
      out[key] = { recallAtK: mean(list.map((o) => o.recall)), mrr: mean(list.map((o) => o.rr)), n: list.length };
    }
    return out;
  };
  return {
    overall,
    byCategory: byKey((o) => o.category),
    byRepo: byKey((o) => o.repo),
  };
}

/** Regression tolerances for the gate. */
export const TOLERANCE = {
  metric: 0.05, // recall@k / MRR absolute drop allowed
  phase1TimePct: 0.3, // phase-1 time regression allowed (fraction)
};

/**
 * Compare a run's metrics against a committed baseline section and produce a
 * list of regressions. A regression is:
 *   - recall@k or MRR (overall) dropped by more than TOLERANCE.metric absolute
 *   - any structural golden went from pass to fail
 *   - phase-1 time regressed by more than TOLERANCE.phase1TimePct
 * Returns { ok, regressions: string[] }. Missing baseline fields are skipped
 * (a brand-new metric can't regress).
 */
export function compareToBaseline(run, baseline) {
  const regressions = [];
  if (!baseline) return { ok: true, regressions };

  const m = TOLERANCE.metric;
  if (baseline.overall && run.overall) {
    if (run.overall.recallAtK < baseline.overall.recallAtK - m) {
      regressions.push(
        `recall@k dropped ${fmt(baseline.overall.recallAtK)} → ${fmt(run.overall.recallAtK)} (> ${m})`,
      );
    }
    if (run.overall.mrr < baseline.overall.mrr - m) {
      regressions.push(`MRR dropped ${fmt(baseline.overall.mrr)} → ${fmt(run.overall.mrr)} (> ${m})`);
    }
  }

  // Structural goldens: any pass→fail is an automatic regression.
  if (baseline.golden && run.golden) {
    for (const [id, wasPass] of Object.entries(baseline.golden)) {
      if (wasPass && run.golden[id] === false) {
        regressions.push(`structural golden "${id}" regressed pass → fail`);
      }
    }
  }

  // Phase-1 timing: wide tolerance (laptops are noisy).
  if (typeof baseline.phase1Ms === "number" && typeof run.phase1Ms === "number" && baseline.phase1Ms > 0) {
    const limit = baseline.phase1Ms * (1 + TOLERANCE.phase1TimePct);
    if (run.phase1Ms > limit) {
      regressions.push(
        `phase-1 time regressed ${Math.round(baseline.phase1Ms)}ms → ${Math.round(run.phase1Ms)}ms (> ${Math.round(TOLERANCE.phase1TimePct * 100)}%)`,
      );
    }
  }

  return { ok: regressions.length === 0, regressions };
}

function fmt(n) {
  return n.toFixed(3);
}
