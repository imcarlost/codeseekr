#!/usr/bin/env node
/**
 * Build the `codeseekr serve` GUI from web/ into dist/serve/web.
 *
 * Wrapped in a script rather than inlined as `npm --prefix web run build`
 * because of two things a bare npm script can't handle:
 *
 * 1. web/ has its own node_modules, and a fresh clone doesn't have it. The root
 *    `prepare` hook runs `npm run build` on a git install, so without the
 *    self-heal below that install would fail on a missing vite.
 *
 * 2. That same install path must not hard-fail for someone who only wants the
 *    CLI and the MCP server. With CODESEEKR_WEB_OPTIONAL=1 (set by prepare) a
 *    failure degrades to a warning: `serve` will report its assets missing and
 *    say how to build them, while everything else works. An explicit
 *    `npm run build` still fails loudly, because there the UI is the point.
 */
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const webDir = path.join(root, "web");
const optional = process.env.CODESEEKR_WEB_OPTIONAL === "1";

function run(args) {
  execFileSync("npm", args, { cwd: webDir, stdio: "inherit" });
}

try {
  if (!existsSync(path.join(webDir, "node_modules", "vite"))) {
    console.log("build-web: installing web/ dependencies …");
    run(["install", "--no-audit", "--no-fund"]);
  }
  run(["run", "build"]);
} catch (err) {
  if (!optional) throw err;
  console.warn(
    `build-web: WARNING — the web GUI did not build (${err.message.split("\n")[0]}).\n` +
      "  The CLI and MCP server are unaffected; `codeseekr serve` will refuse to start\n" +
      "  until you run `npm run build:web`.",
  );
}
