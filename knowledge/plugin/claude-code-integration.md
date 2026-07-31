# Claude Code Integration

Codeseekr ships as a **Claude Code plugin**. Installing it delivers everything; there is no `npm install`, no build step, and no compiling native modules. The agent then indexes and searches on your behalf.

## Installing

From inside Claude Code:

```text
/plugin marketplace add bcilabs/codeseekr      # add the marketplace (one time)
/plugin install codeseekr@mach-marketplace     # install the plugin
```

**The plugin *is* this repository**: the marketplace entry's `source` is `"."`, and the prebuilt CLI is committed under `bin/` (a single JS entry plus its vendored native/WASM dependencies, arm64-darwin). So installing the plugin clones the repo and the CLI is immediately on disk; the only thing provisioned on first use is the Python MLX runtime + model, which downloads automatically. See [Distribution & `bin/`](distribution-and-bin.md).

> The marketplace **name** comes from `.claude-plugin/marketplace.json` (`mach-marketplace`), which is why the install target is `codeseekr@mach-marketplace`. If you serve the catalog from a different repo, adjust the `marketplace add` argument accordingly.

## What's in the plugin

- **An MCP server**: declared inline in `plugin.json`, exposes codeseekr tools via the Model Context Protocol. Typed schemas (no flag parsing), structured errors (no exit codes), persistent process (warm store + parsers). The server launches automatically via `node ${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js mcp`. See [MCP Server](../usage/scripting-and-agents.md#mcp-server) for the full tool surface.
- **The committed CLI** (`bin/codeseekr.js` and friends): the same binary you'd run standalone, for humans and scripts.
- **A `SessionStart` hook** (`hooks/hooks.json`): exposes the CLI at a stable path on every session.

## MCP is the agent interface

Agents talk to codeseekr through the MCP server, and only through it. There is no
bundled skill: the tool schemas and the `INSTRUCTIONS` string in
`src/mcp/tools.ts` carry all the guidance an agent needs, so there is exactly one
place to change behavior and nothing to keep in sync.

This also means the guidance is paid for once per session as the MCP fixed tax
(schemas + instructions, ~1.8k tokens by the chars/4 estimator) rather than
re-read per invocation. `npm run bench:transport` reports that number.

## The `SessionStart` hook and stable launcher

Claude Code does **not** put `codeseekr` on `PATH` by default, and it does **not** export `${CLAUDE_PLUGIN_ROOT}` into the shell. The MCP server doesn't care — the plugin manifest launches it by absolute path — but a human who wants to run `codeseekr setup` or `status` by hand does. The `SessionStart` hook installs a tiny launcher at a predictable location, **`~/.codeseekr/bin/codeseekr`**, that execs the bundled `bin/codeseekr.js`. It then symlinks that launcher into the first writable `PATH` dir it finds (`~/.local/bin`, then `~/bin`), so a bare **`codeseekr`** command works in the shell. Every session refreshes both, so the launcher always points at the current plugin version.

The bare command matters for permissions: with `codeseekr` on `PATH`, the user can auto-approve every call by allowlisting **`Bash(codeseekr:*)`** once, instead of approving each invocation.

The launcher bakes in an absolute path to the bundle, and the plugin's install dir moves when the plugin updates — so a launcher written by the previous version execs a path that no longer exists. The hook repairs that, but only at the *start* of a session, so an update that lands mid-session leaves the shell command broken until the next one. **`codeseekr link`** is the manual repair: it rewrites the launcher to point at the bundle it is itself running from and re-creates the `PATH` symlink, so it fixes both hops without waiting for a restart.

If the launcher is missing, the plugin isn't installed correctly and the fix is to reinstall it, never to `npm install` or build anything.

## Conventions

- **One global index for all projects.** The CLI defaults its data dir to `$HOME/.codeseekr`, so every project is a repo under a single index, provisioning the venv + model once rather than per project. No `CODESEEKR_DATA_DIR` export is needed.
- **One repo per project, named by its folder.** `index .` registers under the directory basename; searches scope to it with `repos`/`--repo <basename>` so results don't bleed across projects.
- **Machine-readable output:** `--json` on `status`, `doctor`, `symbols`, and `reindex --dry-run`. `search` needs no such flag — its default output is already the agent contract.

The runbook is documented in [Scripting & Agents](../usage/scripting-and-agents.md).

## Not using Claude Code?

The same capabilities are available directly through the [CLI](../usage/cli-reference.md) and the machine-readable [scripting commands](../usage/scripting-and-agents.md).
