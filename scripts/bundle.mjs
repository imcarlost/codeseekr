#!/usr/bin/env node
/**
 * Build the self-contained Option C bundle that ships inside the Claude Code
 * plugin (see PLAN.md, Section B6). Output: ./bundle/, runnable as
 * `node bundle/bin/codeseekr.js` with zero global install.
 *
 *   bundle/
 *     bin/codeseekr.js     ← esbuild output (CLI entry, shebang)
 *     bin/warmServer.js    ← esbuild output (warm daemon, spawned by the CLI)
 *     bin/mlx_embed.py     ← Python MLX worker (resolved relative to the module)
 *     node_modules/        ← only the native/wasm packages that can't be inlined
 *     requirements.lock    ← pinned MLX runtime (found by lockfilePath())
 *     requirements.txt
 *     package.json         ← { type: module } + the vendored deps
 *
 * Pure-JS deps (commander, ignore) are inlined by esbuild. The four packages
 * below stay external because they resolve on-disk assets at runtime — a
 * prebuilt native binary, a loadable extension, or .wasm grammars — that a
 * single JS file can't contain:
 *   better-sqlite3   native .node addon
 *   sqlite-vec       loadable .dylib extension
 *   web-tree-sitter  tree-sitter.wasm (require.resolve)
 *   tree-sitter-wasms  per-language out/*.wasm (require.resolve)
 *
 * Run on a macos-arm64 host (CI) so `npm install` fetches the arm64 prebuilt
 * better-sqlite3 binary matching the pinned Node version. MLX is Apple-Silicon
 * only, so one target is all we need.
 */
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = path.join(root, "bundle");
const binDir = path.join(out, "bin");

/**
 * Packages resolved from the vendored node_modules at runtime. The first four
 * carry on-disk assets (native addon / loadable extension / .wasm). `ignore` is
 * pure JS but src/indexer/walk.ts loads it via `createRequire(...)("ignore")`,
 * which esbuild can't inline — without vendoring it the bundle throws
 * "Cannot find module 'ignore'" on a machine with no repo node_modules.
 */
const EXTERNAL = ["better-sqlite3", "sqlite-vec", "web-tree-sitter", "tree-sitter-wasms", "ignore"];

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

console.log("• cleaning bundle/ …");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(binDir, { recursive: true });

console.log("• bundling CLI + warm daemon with esbuild …");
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
  // esbuild already preserves the shebang from src/cli.ts; don't add another.
  // The shim makes `require`/`require.resolve` available for any CJS interop in
  // the ESM output (chunker resolves .wasm via require.resolve at runtime).
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';\nif (typeof globalThis.require === 'undefined') globalThis.require = __createRequire(import.meta.url);",
  },
});

console.log("• copying the Python MLX worker …");
fs.copyFileSync(path.join(root, "src/embedding/mlx_embed.py"), path.join(binDir, "mlx_embed.py"));

console.log("• copying the pinned requirements …");
for (const f of ["requirements.lock", "requirements.txt"]) {
  fs.copyFileSync(path.join(root, f), path.join(out, f));
}

console.log("• writing bundle/package.json …");
const vendored = Object.fromEntries(EXTERNAL.map((name) => [name, pkg.dependencies[name]]));
fs.writeFileSync(
  path.join(out, "package.json"),
  JSON.stringify(
    {
      name: "codeseekr-bundle",
      version: pkg.version,
      private: true,
      type: "module",
      description: "Prebuilt, self-contained codeseekr CLI for the Claude Code plugin (arm64-darwin).",
      dependencies: vendored,
    },
    null,
    2,
  ) + "\n",
);

console.log("• installing vendored native/wasm deps (fetches arm64 prebuilt better-sqlite3) …");
execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: out, stdio: "inherit" });

fs.chmodSync(path.join(binDir, "codeseekr.js"), 0o755);
fs.chmodSync(path.join(binDir, "mlx_embed.py"), 0o755);

console.log("\n✓ bundle ready at bundle/  →  node bundle/bin/codeseekr.js doctor");
