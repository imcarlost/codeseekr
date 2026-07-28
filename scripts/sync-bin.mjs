#!/usr/bin/env node
/**
 * Rebuild the committed, self-contained CLI at ./bin so it always matches src/.
 *
 * Distribution model: this repo IS the Claude Code plugin (the marketplace entry
 * uses `"source": "."`). Installing the plugin clones this repo, so whatever is
 * committed here is what the user runs. The plugin manifest starts the MCP
 * server with `node ${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js mcp`, so bin/ must be
 * present and current. The husky pre-commit hook runs this script and
 * `git add bin` so the committed bin/ can never drift from src/.
 *
 * Layout produced (relative to repo root):
 *   bin/codeseekr.js     esbuild output (CLI entry, shebang)
 *   bin/warmServer.js    esbuild output (warm daemon, spawned by the CLI)
 *   bin/mlx_embed.py     Python MLX worker (resolved as a sibling of the module)
 *   bin/package.json     { type: module } + the vendored native/wasm deps
 *   bin/node_modules/    only the packages that can't be inlined (see EXTERNAL)
 *
 * The CLI reads ../package.json for its version and walks up for
 * requirements.lock, so both stay at the repo root (already committed) — they
 * are NOT duplicated into bin/.
 *
 * Pure-JS deps (commander, ignore) are inlined by esbuild. The four packages
 * below stay external because they resolve on-disk assets at runtime (a prebuilt
 * native addon, a loadable extension, or .wasm grammars) that a single JS file
 * can't contain. They are vendored into bin/node_modules and resolve from there.
 *
 * Apple-Silicon only: run this on a macos-arm64 host so the vendored
 * better-sqlite3 prebuilt binary matches the target.
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const binDir = path.join(root, "bin");

/**
 * Packages resolved from bin/node_modules at runtime instead of being inlined.
 * The first four resolve on-disk assets (native addon / loadable extension /
 * .wasm grammars). `ignore` is pure JS but src/indexer/walk.ts loads it via
 * `createRequire(...)("ignore")` (a CJS callable-interop workaround), which
 * esbuild can't inline — so it must be vendored too, or the CLI throws
 * "Cannot find module 'ignore'" when run from a clean clone.
 */
const EXTERNAL = ["better-sqlite3", "sqlite-vec", "web-tree-sitter", "tree-sitter-wasms", "ignore"];

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// The vendored better-sqlite3 is a prebuilt native addon locked to the Node ABI
// it was installed under. Whoever rebuilds bin/ stamps it with their Node major;
// a user on a different major can't load it. Warn so a mismatch is visible. The
// target major is the engines.node floor in package.json (Node 24); override it
// with CODESEEKR_BIN_NODE_MAJOR.
const TARGET_NODE_MAJOR = process.env.CODESEEKR_BIN_NODE_MAJOR || "24";
const thisMajor = process.version.slice(1).split(".")[0];
if (thisMajor !== TARGET_NODE_MAJOR) {
  console.warn(
    `sync-bin: WARNING — building bin/ under Node ${thisMajor}, but the plugin targets Node ${TARGET_NODE_MAJOR}.\n` +
      `  The vendored better-sqlite3 binary will be Node-${thisMajor} ABI; users on Node ${TARGET_NODE_MAJOR} will fail to load it.\n` +
      `  Rebuild under Node ${TARGET_NODE_MAJOR} before release (CI does), or set CODESEEKR_BIN_NODE_MAJOR.`,
  );
}

fs.mkdirSync(binDir, { recursive: true });

// 1. Bundle the CLI + warm daemon from src/ (fast; no network).
await build({
  entryPoints: {
    codeseekr: path.join(root, "src/cli.ts"),
    warmServer: path.join(root, "src/embedding/warmServer.ts"),
  },
  outdir: binDir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: EXTERNAL,
  // esbuild preserves the shebang from src/cli.ts. The shim makes
  // require/require.resolve available for CJS interop in the ESM output (the
  // chunker resolves .wasm via require.resolve at runtime).
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';\nif (typeof globalThis.require === 'undefined') globalThis.require = __createRequire(import.meta.url);",
  },
});

// 2. Copy the Python MLX worker next to the bundled JS.
fs.copyFileSync(path.join(root, "src/embedding/mlx_embed.py"), path.join(binDir, "mlx_embed.py"));

// 2b. Vendor the built web GUI at bin/web, the sibling position
//     src/serve/server.ts resolves ("./web/" relative to the module). esbuild
//     flattens the CLI to bin/codeseekr.js, so a sibling of the bundle is a
//     sibling of the module. Built here when missing rather than skipped: bin/
//     is committed and served straight from this repo, so a stale or absent UI
//     would ship to every plugin user.
const webSrc = path.join(root, "dist/serve/web");
const webDest = path.join(binDir, "web");
if (!fs.existsSync(path.join(webSrc, "index.html"))) {
  console.log("sync-bin: building the web GUI (dist/serve/web is missing) …");
  execFileSync("npm", ["--prefix", path.join(root, "web"), "run", "build"], { cwd: root, stdio: "inherit" });
}
fs.rmSync(webDest, { recursive: true, force: true });
fs.cpSync(webSrc, webDest, { recursive: true });

// 3. Write bin/package.json: marks bin/*.js as ESM and pins the vendored deps.
const vendored = Object.fromEntries(EXTERNAL.map((name) => [name, pkg.dependencies[name]]));
fs.writeFileSync(
  path.join(binDir, "package.json"),
  JSON.stringify(
    {
      name: "codeseekr-bin",
      version: pkg.version,
      private: true,
      type: "module",
      description: "Prebuilt, self-contained codeseekr CLI shipped inside the plugin (arm64-darwin).",
      dependencies: vendored,
    },
    null,
    2,
  ) + "\n",
);

// 4. Vendor the native/wasm deps into bin/node_modules. Skip if already present
//    and unchanged, since the install hits the network (prebuilt better-sqlite3)
//    — set FORCE_DEPS=1 to reinstall (e.g. after bumping a dep version).
const depsPresent = EXTERNAL.every((name) => fs.existsSync(path.join(binDir, "node_modules", name)));
if (!depsPresent || process.env.FORCE_DEPS) {
  console.log("sync-bin: vendoring native/wasm deps into bin/node_modules …");
  execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: binDir,
    stdio: "inherit",
  });
}

// 5. Make the entrypoints executable.
fs.chmodSync(path.join(binDir, "codeseekr.js"), 0o755);
fs.chmodSync(path.join(binDir, "mlx_embed.py"), 0o755);

console.log("sync-bin: bin/ is up to date.");
