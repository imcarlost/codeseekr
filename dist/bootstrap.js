// Must run before any tree-sitter WASM is compiled. The tree-sitter grammars
// are multi-MB wasm modules whose parse tables compile to a few enormous
// functions; V8 tiers them up to its optimizing wasm compiler (Turboshaft) on a
// background thread and blows the compiler's Zone allocator, OOMing the process.
//
// Pinning to Liftoff (--liftoff-only) avoids the ruinous tier-up, but V8 latches
// its wasm tier-up config at engine init — before any of our JS runs — so
// v8.setFlagsFromString() at runtime is too late and NODE_OPTIONS can't carry a
// V8 flag. The flag has to be on the node command line at startup, so re-exec
// ourselves with it once.
//
// Imported first in cli.ts: ESM evaluates imports in source order before the
// importer's body, so this runs before anything pulls in tree-sitter.
import { spawnSync } from "node:child_process";
if (!process.execArgv.includes("--liftoff-only")) {
    const r = spawnSync(process.execPath, ["--liftoff-only", ...process.argv.slice(1)], { stdio: "inherit" });
    process.exit(r.status ?? 1);
}
//# sourceMappingURL=bootstrap.js.map