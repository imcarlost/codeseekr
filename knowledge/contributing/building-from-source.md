# Building from Source

End users never need this; the plugin ships the prebuilt CLI in committed `bin/` (see [Distribution & `bin/`](../plugin/distribution-and-bin.md)). You only need npm if you're hacking on codeseekr itself.

## Dev loop

```bash
npm install          # installs deps and the husky git hooks
npm run build        # tsc → dist/ (run `node dist/cli.js` during dev)
npm test             # run the unit tests
npm run sync-bin     # rebuild the committed bin/ from src/ (esbuild + vendored deps)
```

Other scripts: `npm run dev` (tsc watch), `npm run cli` (`node dist/cli.js`), `npm run clean` (`rm -rf dist`), `npm run version:sync` (propagate the version across files).

## `bin/` stays in sync automatically

**The committed `bin/` is the distribution artifact**, so it must never drift from `src/`. A husky **`pre-commit`** hook runs `sync-bin` and `git add bin` whenever you stage changes under `src/` (or `package.json`), so you don't rebuild `bin/` by hand, and you can't accidentally commit source without the matching bundle. Bypass with `git commit --no-verify` if you must.

## The Node ABI rule when re-vendoring

`bin/node_modules/better-sqlite3` is a prebuilt native addon locked to the Node **major** it was vendored under. Vendor `bin/` on the major the plugin targets, **Node 24** (the `engines.node` floor in `package.json`). `sync-bin` warns if your Node major differs (override with `CODESEEKR_BIN_NODE_MAJOR`). The native binary is only re-vendored when `bin/node_modules` is missing or you pass `FORCE_DEPS=1`, so a one-time vendor under the target major is what counts. See [Distribution & `bin/`](../plugin/distribution-and-bin.md) for the full rationale.

## Version syncing

The plugin version lives in two files that must stay in lockstep: `package.json` and `.claude-plugin/plugin.json` (Machina reads the latter). Always bump both when releasing; `npm run version:sync` propagates the version so they don't diverge.
