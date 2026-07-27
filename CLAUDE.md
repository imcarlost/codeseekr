# Codeseekr — Claude Instructions

## Version bumping

The version is single-sourced in `.env` (`CODESEEKR_VERSION`). Never hand-edit `"version"` in any manifest directly.

Exact workflow:
1. Edit `CODESEEKR_VERSION` in `.env`
2. Run `npm run version:sync` — propagates to `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, and `bin/package.json`
3. Run `npm run build`
4. Commit `.env` and any changed manifests, then push
5. Ask the user whether to open a PR on the marketplace to bump the entry there

## Web GUI (`codeseekr serve`)

The GUI lives in `web/` (React + Vite + shadcn/ui, its own `package.json` and `node_modules`). It is a separate build from the engine's `tsc`:

- `npm run build` runs `tsc` **and** `npm run build:web`. Vite emits into `dist/serve/web/`, a sibling of the compiled `src/serve/server.ts`, which is how the server resolves its assets (`new URL("./web/", import.meta.url)`).
- `scripts/sync-bin.mjs` copies that directory to **`bin/web/`**, which is committed like the rest of `bin/`. The pre-commit hook rebuilds `bin/` when anything under `web/` is staged — a UI change committed with `--no-verify` ships the previously committed bundle.
- The app imports engine types with `import type ... from "@core/..."` (aliased to `../src`). Type-only, so nothing from `src/` is bundled; it exists so the UI stops compiling when a payload shape changes. Note this means `web/`'s `noUnusedLocals` also applies to any `src/` file it pulls in.
- For UI work: `codeseekr serve` in one terminal, `npm run dev:web` in another (Vite proxies `/api` to port 7337).

The server is read-only on purpose — GET only, loopback only, `Host` checked, file reads confined to registered repo roots. Keep it that way unless the user asks otherwise; `tests/serve.test.ts` covers each of those.

## Marketplace

Codeseekr is published in the org marketplace at [`bcilabs/mach-marketplace`](https://github.com/bcilabs/mach-marketplace) as an externally-sourced entry in `.claude-plugin/marketplace.json` (`{"source": "github", "repo": "bcilabs/codeseekr"}`). Nothing is vendored there — the marketplace only holds a catalog entry that points back at this repo.

That entry carries its own `"version"` field, which does **not** update itself when this repo's version changes. After every version bump, ask the user whether they want a PR opened against `mach-marketplace` to update it. Don't open one unprompted.

Notes for when you do:
- Branch `fix/codeseekr`, PR title `fix: update codeseekr`, base branch **`master`** (the repo's `docs/PUBLISHING.md` says `main`, which is wrong)
- The only change should be the `version` field on the `codeseekr` entry
- Run `npm run validate` and `claude plugin validate .` in the marketplace clone before pushing
- CI on that repo has two failures unrelated to any catalog change (ajv `format: "uri"` in `schemas/plugin-schema.json`, and drifted mach-ios hook smoke tests). They fail on `master` too — don't chase them, just note them in the PR
- At install time the upstream `.claude-plugin/plugin.json` version wins over the catalog entry, so a stale entry is cosmetic rather than breaking, but `claude plugin validate` warns about the drift
