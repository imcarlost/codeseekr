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

export interface WalkedFile {
  absPath: string;
  relPath: string;
  size: number;
  mtimeMs: number;
}

/**
 * Recursively list indexable files under `root`, honoring the root .gitignore
 * and a set of always-skipped directories. Paths are returned repo-relative
 * with forward slashes.
 */
export function walkRepo(root: string): WalkedFile[] {
  const ig = loadGitignore(root);
  const results: WalkedFile[] = [];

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
        if (ig.ignores(`${rel}/`)) continue;
        recurse(abs);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
        if (!isIndexableExt(path.extname(entry.name))) continue;
        if (ig.ignores(rel)) continue;
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE_BYTES || st.size === 0) continue;
        results.push({ absPath: abs, relPath: rel, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };

  recurse(root);
  return results;
}

function loadGitignore(root: string): Ignore {
  const ig = ignore();
  const file = path.join(root, ".gitignore");
  if (fs.existsSync(file)) {
    try {
      ig.add(fs.readFileSync(file, "utf8"));
    } catch {
      /* ignore unreadable .gitignore */
    }
  }
  return ig;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}
