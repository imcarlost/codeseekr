/**
 * Path classification, shared between search-time ranking (hybrid.ts) and
 * index-time backfill prioritization (indexer.ts). Kept in one place so the
 * doc/test regexes never drift between "which files rank lower" and "which
 * files embed first".
 */

/** Documentation-ish files (prose, not implementation). */
const DOC_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
/**
 * Test/spec files by lower-case convention: a `test/`, `tests/`, `__tests__/`,
 * `spec/` directory, or a `foo.test.ts` / `foo_test.go` filename.
 */
const TEST_RE = /(^|\/)(tests?|__tests__|specs?)(\/|$)|[._/](tests?|spec)\.[a-z]+$/i;
/**
 * Test files named in camelCase, which is how Swift, Kotlin, Java and C# name
 * essentially all of theirs: `HomeTests/`, `androidTest/`, `LoginPresenterTest.kt`,
 * `HomeDataKitMyProductsTests.swift`, `UserSpec.swift`.
 *
 * Case-sensitive on purpose — the capital T is the entire signal. Matching
 * case-insensitively would sweep up `Latest/`, `Greatest.kt` and `contest/` as
 * tests, and a misclassified source file is worse than a missed test file: it
 * gets damped in ranking AND reported as coverage it does not provide. The
 * suffix must also end the segment, so `TestFlightConfig.swift` (source that
 * merely starts with "Test") stays source.
 */
const TEST_CAMEL_RE = /(^|\/)[A-Za-z0-9]+Tests?(\/|$)|[A-Za-z0-9](Tests?|Specs?)\.[A-Za-z0-9]+$/;
/**
 * Vendored third-party code checked into the repo. Most `vendor/` trees are
 * already excluded before this ever runs (walk.ts's ALWAYS_SKIP), so this
 * mainly catches conventions the walker doesn't skip outright, e.g. `third_party/`.
 */
const VENDOR_RE = /(^|\/)(vendor|third_party|thirdparty)(\/|$)/i;
/**
 * Machine-generated code: codegen output directories and the common
 * per-language generated-file suffixes for protobuf/gRPC/GraphQL/OpenAPI
 * clients. Exists so contract-edge extraction (Phase 5) can exclude it —
 * a generated stub duplicated verbatim into every consuming repo would
 * otherwise "bridge" all of them on shared boilerplate, not a real edge.
 */
const GENERATED_RE = /(^|\/)(generated|gen|__generated__)(\/|$)|(\.|_)(pb|pb2|pb2_grpc|generated)\.[a-z]+$|\.g\.dart$/i;

/** Coarse class of a repo-relative path. */
export type PathClass = "src" | "test" | "doc" | "vendor" | "generated";

/**
 * Classify a repo-relative path. Precedence: doc, then vendor/generated (code
 * that should never be mistaken for either hand-written source or a test),
 * then test, else src.
 */
export function pathClass(relPath: string): PathClass {
  if (DOC_RE.test(relPath)) return "doc";
  if (VENDOR_RE.test(relPath)) return "vendor";
  if (GENERATED_RE.test(relPath)) return "generated";
  if (TEST_RE.test(relPath) || TEST_CAMEL_RE.test(relPath)) return "test";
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

/** Backfill priority: src embeds first, then tests, then docs, then vendor/generated last. Lower sorts first. */
export function classRank(relPath: string): number {
  switch (pathClass(relPath)) {
    case "src":
      return 0;
    case "test":
      return 1;
    case "doc":
      return 2;
    case "vendor":
    case "generated":
      return 3;
  }
}
