#!/usr/bin/env node
/**
 * `prepare` safety net (see PLAN.md, Section D).
 *
 * dist/ is committed so a `npm install -g git+ssh://…/codeseekr` install runs
 * without a build step. But a stale or missing dist/ would ship broken code.
 * npm runs `prepare` after installing dependencies on git/local installs (not
 * on `npm ci`), so this is the place to self-heal: build only when dist/cli.js
 * is missing or older than any source file.
 */
import { existsSync, statSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = path.join(root, "dist", "cli.js");

/** Newest mtime under a directory (recursively), or 0 if absent. */
function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const mtime = entry.isDirectory() ? newestMtime(full) : statSync(full).mtimeMs;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

const distMtime = existsSync(out) ? statSync(out).mtimeMs : 0;
const srcMtime = newestMtime(path.join(root, "src"));

if (distMtime === 0) {
  console.log("codeseekr prepare: dist/ missing — building …");
} else if (srcMtime > distMtime) {
  console.log("codeseekr prepare: src/ newer than dist/ — rebuilding …");
} else {
  console.log("codeseekr prepare: dist/ is up to date — skipping build.");
  process.exit(0);
}

execSync("npm run build", { cwd: root, stdio: "inherit" });
