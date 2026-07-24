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

- **The committed CLI** (`bin/codeseekr.js` and friends): the same binary you'd run standalone.
- **A skill** (`skills/codeseekr/SKILL.md`): teaches the agent the full runbook: resolve the CLI, keep one global index, then search (which self-reports readiness, so `doctor` is only a fallback).
- **An MCP server**: declared inline in `plugin.json`, exposes codeseekr tools via the Model Context Protocol. Typed schemas (no flag parsing), structured errors (no exit codes), persistent process (warm store + parsers). The server launches automatically via `node ${CLAUDE_PLUGIN_ROOT}/bin/codeseekr.js mcp`. See [MCP Server](../usage/scripting-and-agents.md#mcp-server) for the full tool surface.
- **A `SessionStart` hook** (`hooks/hooks.json`): exposes the CLI at a stable path on every session.

## MCP server and skill coexistence

During the eval period, the MCP server and the skill coexist:

- **MCP tools** are preferred when the host supports MCP (schema-native fusion, warm process, structured readiness).
- **The skill** serves as a fallback for non-MCP hosts and remains the primary guidance for the CLI surface.

## The `SessionStart` hook and stable launcher

Claude Code does **not** put `codeseekr` on `PATH` by default, and it does **not** export `${CLAUDE_PLUGIN_ROOT}` into the shell. So the skill can't rely on the env var to find the CLI. The `SessionStart` hook solves this by installing a tiny launcher at a predictable location, **`~/.codeseekr/bin/codeseekr`**, that execs the bundled `bin/codeseekr.js`. It then symlinks that launcher into the first writable `PATH` dir it finds (`~/.local/bin`, then `~/bin`), so a bare **`codeseekr`** command works in the shell. Every session refreshes both, so the launcher always points at the current plugin version.

The bare command matters for permissions: with `codeseekr` on `PATH`, the user can auto-approve every call by allowlisting **`Bash(codeseekr:*)`** once, instead of approving each invocation.

## How the skill resolves the CLI

The skill resolves the command once, in priority order, and reuses it:

1. **`command -v codeseekr` succeeds**: use the bare `codeseekr`. This is the normal case (the hook symlinked it onto `PATH`) and it matches the `Bash(codeseekr:*)` permission.
2. **`~/.codeseekr/bin/codeseekr` exists**: the shim is present but not on `PATH`; symlink it onto `PATH`, then use it.
3. **The hook hasn't run yet** (e.g. you installed the plugin in this very session): locate the bundled CLI directly, then install the stable launcher and `PATH` symlink for next time.

Step 3 is fiddly for two reasons the skill handles explicitly:

- **Plugin dirs are usually symlinks.** Hosts install the plugin behind a symlinked directory, and a plain `find` won't descend into a symlinked dir, so the skill passes `-L` to follow symlinks.
- **The root differs by host.** Claude Code uses `~/.claude/plugins`; some hosts export `${CLAUDE_PLUGIN_ROOT}` or install elsewhere. The skill probes known roots in order and stops at the first hit.

If nothing is found, the plugin isn't installed correctly and the fix is to reinstall it, never to `npm install` or build anything.

## Conventions the skill follows

- **One global index for all projects.** The CLI defaults its data dir to `$HOME/.codeseekr`, so every project is a repo under a single index, provisioning the venv + model once rather than per project. No `CODESEEKR_DATA_DIR` export is needed.
- **One repo per project, named by its folder.** `index .` registers under the directory basename; searches scope to it with `--repo <basename>` so results don't bleed across projects.
- **Machine-readable output:** `--json` on `status`, `doctor`, and `reindex --dry-run`. `search` needs no such flag — its default output is already the agent contract (each block is a verbatim on-disk Read).

The runbook the skill drives is the same one documented in [Scripting & Agents](../usage/scripting-and-agents.md).

## Not using Claude Code?

The same capabilities are available directly through the [CLI](../usage/cli-reference.md) and the machine-readable [scripting commands](../usage/scripting-and-agents.md).
