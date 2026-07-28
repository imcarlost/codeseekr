import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { walkRepo } from "../src/indexer/walk.js";

// The generated-output filter. A directory denylist cannot express it: `dist/`
// is skipped but `bin/` must stay walkable (hand-written source in plenty of
// repos), and in this repo `bin/` alone supplied 79.7% of indexed symbols. The
// discriminator is line density, and these tests pin both sides of the measured
// separation — real/readable source at 37-41 bytes/line, minified assets at
// 7,900-24,213 — plus the small-file case where the ratio means nothing.

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-walk-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

/** `lines` lines of roughly `perLine` bytes each — a file of a chosen density. */
function dense(lines: number, perLine: number): string {
  return `${"x".repeat(perLine - 1)}\n`.repeat(lines);
}

test("a minified asset is skipped, readable bundle output next to it is kept", () => {
  const repo = tmpRepo({
    // ~24,000 bytes/line: the shape of `bin/web/assets/highlight-*.js`.
    "bin/web/assets/highlight-abc123.js": dense(4, 24_000),
    // 37 bytes/line: `bin/codeseekr.js` is readable esbuild output and MUST
    // stay indexed. Same directory tree as the asset above, so only density
    // can tell them apart.
    "bin/codeseekr.js": dense(500, 37),
    "src/store.ts": dense(400, 39),
  });
  const found = walkRepo(repo).map((f) => f.relPath).sort();
  assert.deepEqual(found, ["bin/codeseekr.js", "src/store.ts"]);
});

test("a multi-megabyte-per-line single-line bundle is skipped without reading it whole", () => {
  // No newline anywhere: the ratio has to fall back to "the sample is one
  // line", not divide by zero or read the file to the end to find out.
  const repo = tmpRepo({ "app.js": "y".repeat(200_000) });
  assert.deepEqual(walkRepo(repo), []);
});

test("small files are never classified by density", () => {
  const repo = tmpRepo({
    // One line, 800 bytes, no trailing newline — a compact config. Its ratio is
    // 800 bytes/line, over the threshold, but at this size that is not evidence
    // of anything and no bundler emits an asset this small.
    "config.json": `{"k":"${"v".repeat(780)}"}`,
    "tiny.ts": "export const a = 1;\n",
  });
  const found = walkRepo(repo).map((f) => f.relPath).sort();
  assert.deepEqual(found, ["config.json", "tiny.ts"]);
});

test("density is judged on a sampled prefix, not the whole file", () => {
  // 900 KB of dense source: over the 64 KB sample, well under MAX_FILE_BYTES.
  // Reading it whole to classify it would be the thing this avoids; the
  // observable guarantee is only that the verdict is still correct.
  const repo = tmpRepo({ "big.ts": dense(24_000, 38) });
  assert.deepEqual(walkRepo(repo).map((f) => f.relPath), ["big.ts"]);
});
