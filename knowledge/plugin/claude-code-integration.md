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

Claude Code does **not** put `codeseekr` on `PATH` by default, and it does **not** export `${CLAUDE_PLUGIN_ROOT}` into the shell. The MCP server doesn't care — the plugin manifest launches it by absolute path — but a human who wants to run `codeseekr setup` or `status` by hand does. The `SessionStart` hook installs a tiny launcher at a predictable location, **`~/.codeseekr/bin/codeseekr`**, and symlinks it into the first writable `PATH` dir it finds (`~/.local/bin`, then `~/bin`), so a bare **`codeseekr`** command works in the shell.

The bare command matters for permissions: with `codeseekr` on `PATH`, the user can auto-approve every call by allowlisting **`Bash(codeseekr:*)`** once, instead of approving each invocation.

### Why the launcher holds no path

The plugin's install dir **moves when the plugin updates**, so any absolute path to a bundle goes stale the moment an update lands. Launchers before `codeseekr-launcher-v2` baked that path into the shim, which meant every update broke the shell command with `Cannot find module` until the hook rewrote it — and since the hook fires at the *start* of a session, an update landing mid-session left it broken until the next restart.

The shim is now identical in every version and resolves the bundle through a sibling pointer file, **`~/.codeseekr/bin/bundle-path`**. Three things keep that pointer honest, so no single one has to be reliable:

- the `SessionStart` hook rewrites it from `${CLAUDE_PLUGIN_ROOT}` every session (pure `sh`, no node spawn, so a fresh install never depends on the bundle running);
- the **MCP server** rewrites it on startup — the host launches it by absolute path, so reaching that line is proof of where the current bundle lives, and it happens on every session the plugin loads;
- failing both, the shim **repairs itself**: if the pointer names a bundle that is gone, it searches `~/.claude/plugins` and `~/.machina/marketplace` for the newest `bin/codeseekr.js`, execs it, and persists the fix so the search happens once rather than per call. With nothing to find it exits 127 with a message naming the fix.

`src/launcher.ts` owns the shim's contents; `scripts/install-launcher.sh` carries a second copy so installing never depends on node, and `tests/launcher.test.ts` asserts the two are byte-identical. Edit either and the parity test fails.

**`codeseekr link`** remains the manual repair, and is now a complete one: it installs the shim, points it at the bundle it is itself running from, and re-creates the `PATH` symlink.

If the launcher is missing, the plugin isn't installed correctly and the fix is to reinstall it, never to `npm install` or build anything.

## Conventions

- **One global index for all projects.** The CLI defaults its data dir to `$HOME/.codeseekr`, so every project is a repo under a single index, provisioning the venv + model once rather than per project. No `CODESEEKR_DATA_DIR` export is needed.
- **One repo per project, named by its folder.** `index .` registers under the directory basename; searches scope to it with `repos`/`--repo <basename>` so results don't bleed across projects.
- **Machine-readable output:** `--json` on `status`, `doctor`, `symbols`, and `reindex --dry-run`. `search` needs no such flag — its default output is already the agent contract.

The runbook is documented in [Scripting & Agents](../usage/scripting-and-agents.md).

## Not using Claude Code?

The same capabilities are available directly through the [CLI](../usage/cli-reference.md) and the machine-readable [scripting commands](../usage/scripting-and-agents.md).
