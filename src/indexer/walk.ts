import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { Ignore } from "ignore";
import { isIndexableExt } from "../chunking/languages.js";

// `ignore` is a CommonJS module whose default export isn't seen as callable
// under NodeNext; require it directly to get the factory function.
const ignore = createRequire(import.meta.url)("ignore") as (opts?: unknown) => Ignore;

/** Directories never worth walking, regardless of .gitignore. */
const ALWAYS_SKIP = new Set([
  ".git",
  "node_modules",
  ".codeseekr",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  "vendor",
  ".gradle",
  ".idea",
  ".vscode",
  "coverage",
]);

/** Specific filenames to skip — lockfiles and other generated artifacts. */
const SKIP_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "npm-shrinkwrap.json",
  "composer.lock",
  "Cargo.lock",
  "poetry.lock",
  "Gemfile.lock",
  "go.sum",
]);

/** Skip files larger than this (bytes) — likely generated or binary. */
const MAX_FILE_BYTES = 1_000_000;

/**
 * Bundled/minified-file detection, by average bytes per line over a sampled
 * prefix.
 *
 * A directory denylist cannot express this: `dist/` is skipped but `bin/` is
 * not, and `bin/` must stay walkable because it is hand-written source in
 * plenty of repos (Ruby, shell). In this repo alone `bin/` supplied 79.7% of
 * indexed symbols and 65.3% of call edges — the engine was mostly searching
 * its own build output, under Vite content-hashed paths that churn on every
 * build.
 *
 * Line density separates the two cases language-agnostically and with a wide
 * margin. Measured here: real source runs 37-41 bytes/line (`src/storage/
 * store.ts` 39, `bench/run.mjs` 41) and so does readable esbuild output
 * (`bin/codeseekr.js` 37, which MUST stay indexed), while minified assets run
 * 7,900 and 24,213. 500 leaves ~200x headroom in both directions.
 */
const MAX_BYTES_PER_LINE = 500;
/** Prefix sampled for the density check — never read a whole file to classify it. */
const DENSITY_SAMPLE_BYTES = 64 * 1024;
/**
 * Below this, the ratio is not evidence of anything: a 600-byte single-line
 * JSON config is normal, and no bundler emits an asset this small. Skipping
 * the check keeps tiny files from being classified on a one-line accident.
 */
const DENSITY_MIN_BYTES = 2048;

/**
 * True if `absPath` reads like generated/minified output rather than source.
 * Unreadable files answer false: the walker's job is to list candidates, and
 * the reader downstream already tolerates a file it cannot open.
 */
function looksMinified(absPath: string, size: number): boolean {
  if (size < DENSITY_MIN_BYTES) return false;
  let fd: number;
  try {
    fd = fs.openSync(absPath, "r");
  } catch {
    return false;
  }
  try {
    const want = Math.min(size, DENSITY_SAMPLE_BYTES);
    const buf = Buffer.allocUnsafe(want);
    const read = fs.readSync(fd, buf, 0, want, 0);
    if (read <= 0) return false;
    let newlines = 0;
    for (let i = 0; i < read; i++) if (buf[i] === 0x0a) newlines++;
    // +1 for the trailing line (or, with no newline at all, the single line the
    // whole sample is). Counting it biases the ratio downward, i.e. toward
    // keeping the file, which is the safe direction.
    return read / (newlines + 1) > MAX_BYTES_PER_LINE;
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

export interface WalkedFile {
  absPath: string;
  relPath: string;
  size: number;
  mtimeMs: number;
}

export interface WalkOptions {
  /** When true, skip loading any .gitignore files. Default: false (gitignore rules are applied). */
  ignoreGitignore?: boolean;
  /** Extensions to exclude, each with a leading dot and lowercased (e.g. ".swift", ".m"). */
  skipExts?: Set<string>;
  /**
   * Gitignore-style path patterns to exclude (e.g. "docs", "spec/", "**\/*.md").
   * Applied to both files and directories, on top of .gitignore rules.
   */
  excludes?: string[];
}

/**
 * Recursively list indexable files under `root`, honoring .gitignore files at
 * every level and a set of always-skipped directories. Paths are returned
 * repo-relative with forward slashes.
 */
export function walkRepo(root: string, opts: WalkOptions = {}): WalkedFile[] {
  const useGitignore = !opts.ignoreGitignore;
  const ig = ignore();
  const results: WalkedFile[] = [];

  if (useGitignore) {
    loadGitignoreInto(ig, root, "");
  }

  // User-supplied excludes are matched with the same gitignore semantics, but
  // kept in their own matcher so they apply even when .gitignore is disabled.
  const ex = opts.excludes && opts.excludes.length ? ignore().add(opts.excludes) : null;
  const excluded = (rel: string, isDir: boolean): boolean =>
    ex !== null && (ex.ignores(rel) || (isDir && ex.ignores(`${rel}/`)));

  const recurse = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = toPosix(path.relative(root, abs));
      if (entry.isDirectory()) {
        if (ALWAYS_SKIP.has(entry.name)) continue;
        if (excluded(rel, true)) continue;
        if (ig.ignores(`${rel}/`)) continue;
        if (useGitignore) loadGitignoreInto(ig, abs, rel);
        recurse(abs);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!isIndexableExt(ext)) continue;
        if (opts.skipExts?.has(ext)) continue;
        if (excluded(rel, false)) continue;
        if (ig.ignores(rel)) continue;
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE_BYTES || st.size === 0) continue;
        if (looksMinified(abs, st.size)) continue;
        results.push({ absPath: abs, relPath: rel, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };

  recurse(root);
  return results;
}

/**
 * Load a .gitignore file from `dir` into `ig`. For the root (relDir === ""),
 * patterns are added as-is. For nested gitignores, patterns are prefixed so
 * they remain scoped to their directory when tested against root-relative paths.
 */
function loadGitignoreInto(ig: Ignore, dir: string, relDir: string): void {
  const file = path.join(dir, ".gitignore");
  if (!fs.existsSync(file)) return;
  try {
    const content = fs.readFileSync(file, "utf8");
    if (!relDir) {
      ig.add(content);
      return;
    }
    for (const rawLine of content.split("\n")) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith("#")) continue;
      const negated = line.startsWith("!");
      const pattern = negated ? line.slice(1) : line;
      const prefixed = prefixPattern(relDir, pattern);
      ig.add(negated ? `!${prefixed}` : prefixed);
    }
  } catch {
    /* ignore unreadable .gitignore */
  }
}

/**
 * Prefix a gitignore pattern with a directory path so it applies only to
 * files under that directory when tested against root-relative paths.
 */
function prefixPattern(relDir: string, pattern: string): string {
  if (pattern.startsWith("/")) {
    // Anchored to the gitignore's directory: /foo → relDir/foo
    return `${relDir}${pattern}`;
  }
  // Strip trailing slash to check for interior slashes
  const withoutTrailing = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  if (withoutTrailing.includes("/")) {
    // Has an interior slash: pattern is relative to the gitignore's directory
    return `${relDir}/${pattern}`;
  }
  // No slash: should match at any depth under relDir (mirrors git behavior)
  return `${relDir}/**/${pattern}`;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}
