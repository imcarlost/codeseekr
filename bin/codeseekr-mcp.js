#!/usr/bin/env node
// Launcher for the codeseekr MCP server.
//
// The plugin runs straight from its bundled build (no npm registry). Before
// handing off to the server this checks the two things that can be missing in a
// bad install and would otherwise surface as a cryptic crash in the MCP log:
//   1. the compiled server in dist/ (missing build)
//   2. the runtime dependencies in node_modules/ (deps never installed)
// In either case it fails fast with an actionable message instead of a raw
// "Cannot find module" stack.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const server = resolve(root, "dist/mcp/server.js");

function fail(lines) {
  for (const line of lines) console.error(`[codeseekr] ${line}`);
  process.exit(1);
}

if (!existsSync(server)) {
  fail([
    "Built server not found at dist/mcp/server.js.",
    "This plugin ships its build in dist/. If you are running from a source",
    "checkout, run `npm install && npm run build` first.",
  ]);
}

// Resolve runtime deps the server imports at module load (before its own
// error handling runs). better-sqlite3 is a native module, so a present-but-
// unbuilt copy still throws here — which is exactly what we want to catch.
const require = createRequire(server);
const missing = [];
for (const dep of [
  "@modelcontextprotocol/sdk/server/mcp.js",
  "better-sqlite3",
  "sqlite-vec",
  "web-tree-sitter",
]) {
  try {
    require.resolve(dep);
  } catch {
    missing.push(dep);
  }
}
if (missing.length > 0) {
  fail([
    `Missing runtime dependencies: ${missing.join(", ")}.`,
    "The plugin's node_modules/ is incomplete. Run `npm install` (or",
    "`npm install --omit=dev`) in the plugin directory to install them.",
  ]);
}

// server.js only starts the stdio server when it is the process entry point
// (it compares import.meta.url against process.argv[1]). Point argv[1] at it so
// that guard passes and main() runs in this process.
process.argv[1] = server;
await import(server);
