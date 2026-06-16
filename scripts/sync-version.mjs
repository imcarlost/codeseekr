#!/usr/bin/env node
/**
 * Propagate the plugin version from .env (the single source of truth) into every
 * manifest that carries it, so they can never drift. Edit CODESEEKR_VERSION in
 * .env, then run `npm run version:sync` — the pre-commit hook also runs this when
 * .env is staged.
 *
 * Targets (each carries exactly one "version" field at the point we patch):
 *   package.json                      the CLI reads its version from here
 *   .claude-plugin/plugin.json        what Machina reads
 *   .claude-plugin/marketplace.json   the single codeseekr plugin entry
 *   bin/package.json                  the committed bundle manifest (if present)
 *
 * We patch the first `"version": "..."` in each file with a regex rather than
 * re-serializing, so existing formatting is untouched. (marketplace.json has no
 * top-level version, so its first match is the plugin entry — keep it that way.)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Minimal KEY=VALUE .env parser (ignores comments/blank lines, strips quotes). */
function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    const m = raw.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const version = readEnv(path.join(root, ".env")).CODESEEKR_VERSION;
if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`sync-version: CODESEEKR_VERSION missing or not a semver in .env (got: ${version ?? "<unset>"})`);
  process.exit(1);
}

const targets = [
  "package.json",
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
  "bin/package.json",
];

let changed = 0;
for (const rel of targets) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) continue;
  const before = fs.readFileSync(file, "utf8");
  const after = before.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);
  if (after === before) continue;
  fs.writeFileSync(file, after);
  console.log(`sync-version: ${rel} → ${version}`);
  changed++;
}

console.log(changed ? `sync-version: updated ${changed} file(s) to ${version}.` : `sync-version: all manifests already at ${version}.`);
