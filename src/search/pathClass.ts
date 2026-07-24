/**
 * Path classification, shared between search-time ranking (hybrid.ts) and
 * index-time backfill prioritization (indexer.ts). Kept in one place so the
 * doc/test regexes never drift between "which files rank lower" and "which
 * files embed first".
 */

/** Documentation-ish files (prose, not implementation). */
const DOC_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
/** Test/spec files, by directory convention or filename suffix (incl. Go's `_test.go`). */
const TEST_RE = /(^|\/)(tests?|__tests__|spec)(\/|$)|[._/](tests?|spec)\.[a-z]+$/i;

/** Coarse class of a repo-relative path: source, test, or documentation. */
export type PathClass = "src" | "test" | "doc";

/** Classify a repo-relative path. Doc wins over test when both match. */
export function pathClass(relPath: string): PathClass {
  if (DOC_RE.test(relPath)) return "doc";
  if (TEST_RE.test(relPath)) return "test";
  return "src";
}

/**
 * Score multiplier applied to a hit by path class: docs and tests are damped so
 * prose and fixtures don't outrank implementation. `docPenalty`/`testPenalty` of
 * 1 disable the respective penalty.
 */
export function pathWeight(relPath: string, docPenalty: number, testPenalty: number): number {
  switch (pathClass(relPath)) {
    case "doc":
      return docPenalty;
    case "test":
      return testPenalty;
    default:
      return 1;
  }
}

/** Backfill priority: src embeds first, then tests, then docs. Lower sorts first. */
export function classRank(relPath: string): number {
  switch (pathClass(relPath)) {
    case "src":
      return 0;
    case "test":
      return 1;
    case "doc":
      return 2;
  }
}
