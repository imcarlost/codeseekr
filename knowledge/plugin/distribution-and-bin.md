# Distribution & `bin/`

Codeseekr's defining distribution choice: **the prebuilt CLI is committed to the repo under `bin/`.** That's what makes installing the plugin require no `npm install`, no build, and no native compilation. This page explains the artifact and the one constraint it imposes.

## The committed artifact

`bin/` contains a self-contained CLI:

- `codeseekr.js`: the bundled entry point (esbuild output of `src/`).
- `warmServer.js`: the warm embedding daemon, bundled.
- `mlx_embed.py`: the Python MLX worker.
- `node_modules/`: the **vendored** runtime dependencies, including the prebuilt native addon `better-sqlite3`.

Because all of this is committed, cloning the repo or installing the plugin yields a ready-to-run CLI on disk. **`bin/` is the distribution artifact**, and end users never build anything. (Contributors regenerate it with `sync-bin`; see [Building from Source](../contributing/building-from-source.md).)

## The Node ABI constraint

The one catch: `bin/node_modules/better-sqlite3` is a **prebuilt native addon locked to the Node major version it was vendored under**. Native addons are compiled against a specific Node ABI, so the addon vendored for one major won't load on another.

Consequences:

- **`bin/` is vendored on Node 24**, the `engines.node` floor in `package.json`.
- **Users must run codeseekr on the same Node major (24).** This is why Node 24 is a hard [requirement](../getting-started.md#requirements).
- When re-vendoring, `sync-bin` warns if your local Node major differs from the target (override with `CODESEEKR_BIN_NODE_MAJOR`). The native binary is only re-vendored when `bin/node_modules` is missing or you pass `FORCE_DEPS=1`, so a one-time vendor under the target major is what counts.

## Why this design

- **Zero-friction install.** No npm, no compiler toolchain, no `node-gyp`, no waiting on a build; the plugin clones and runs.
- **Reproducible.** Every user runs the exact bytes that were committed and reviewed, not a fresh resolve of a dependency tree.
- **Agent-friendly.** A Claude Code session can use codeseekr immediately after install, without a provisioning step it would have to babysit.

The trade-off is the Node-major lock above and the discipline of keeping `bin/` in sync with `src/`, which a husky pre-commit hook automates (see [Building from Source](../contributing/building-from-source.md)).
