# Codeseekr — Claude Instructions

## Version bumping

The version is single-sourced in `.env` (`CODESEEKR_VERSION`). Never hand-edit `"version"` in any manifest directly.

Exact workflow:
1. Edit `CODESEEKR_VERSION` in `.env`
2. Run `npm run version:sync` — propagates to `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, and `bin/package.json`
3. Run `npm run build`
4. Commit `.env` and any changed manifests, then push
