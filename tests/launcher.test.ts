import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { installLauncher, SHIM_MARKER } from "../src/launcher.js";

const REPO = path.resolve(import.meta.dirname, "..");
const HOOK = path.join(REPO, "scripts/install-launcher.sh");

/**
 * A throwaway HOME with a fake plugin install inside it. The shim searches
 * $HOME/.claude/plugins, so pointing HOME at a temp dir contains the whole
 * exercise — nothing here can touch the developer's real launcher.
 */
function sandbox(): { home: string; pluginRoot: string; shim: string; pointer: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-home-"));
  const pluginRoot = path.join(home, ".claude/plugins/codeseekr");
  fs.mkdirSync(path.join(pluginRoot, "bin"), { recursive: true });
  // Stand-in for the real bundle: the shim only needs something node can run.
  fs.writeFileSync(
    path.join(pluginRoot, "bin/codeseekr.js"),
    `console.log("bundle-at:" + import.meta.filename);\n`,
  );
  return {
    home,
    pluginRoot,
    shim: path.join(home, ".codeseekr/bin/codeseekr"),
    pointer: path.join(home, ".codeseekr/bin/bundle-path"),
  };
}

/** Install the launcher into `home` the way the SessionStart hook does. */
function runHook(home: string, pluginRoot: string) {
  return spawnSync("sh", [HOOK, pluginRoot], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
}

function runShim(home: string, shim: string) {
  return spawnSync("sh", [shim, "--whatever"], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
}

test("the hook installs a launcher that resolves the bundle through the pointer", () => {
  const { home, pluginRoot, shim, pointer } = sandbox();
  const hook = runHook(home, pluginRoot);
  assert.equal(hook.status, 0, hook.stderr);

  assert.match(fs.readFileSync(shim, "utf8"), new RegExp(SHIM_MARKER));
  assert.equal(fs.readFileSync(pointer, "utf8").trim(), path.join(pluginRoot, "bin/codeseekr.js"));

  const run = runShim(home, shim);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /bundle-at:.*\.claude\/plugins\/codeseekr\/bin\/codeseekr\.js/);
});

test("the shim holds no version-specific path, so an update cannot make it stale", () => {
  const { home, pluginRoot, shim } = sandbox();
  runHook(home, pluginRoot);
  assert.doesNotMatch(
    fs.readFileSync(shim, "utf8"),
    new RegExp(pluginRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    "the plugin root leaked into the shim — that is exactly what goes stale on update",
  );
});

test("a pointer left behind by a removed version heals itself on the next run", () => {
  const { home, pluginRoot, shim, pointer } = sandbox();
  runHook(home, pluginRoot);

  // What an update does: the dir the pointer names is gone, a new one exists.
  const updated = path.join(home, ".claude/plugins/codeseekr-0.99.0");
  fs.mkdirSync(path.join(updated, "bin"), { recursive: true });
  fs.copyFileSync(path.join(pluginRoot, "bin/codeseekr.js"), path.join(updated, "bin/codeseekr.js"));
  fs.rmSync(pluginRoot, { recursive: true, force: true });
  assert.equal(fs.readFileSync(pointer, "utf8").trim(), path.join(pluginRoot, "bin/codeseekr.js"));

  const run = runShim(home, shim);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /bundle-at:.*codeseekr-0\.99\.0\/bin\/codeseekr\.js/);
  // and the repair is persisted, so the search happens once rather than per call
  assert.equal(fs.readFileSync(pointer, "utf8").trim(), path.join(updated, "bin/codeseekr.js"));
});

test("with several installs present the newest bundle wins", () => {
  const { home, pluginRoot, shim } = sandbox();
  runHook(home, pluginRoot);

  const newer = path.join(home, ".claude/plugins/codeseekr-next");
  fs.mkdirSync(path.join(newer, "bin"), { recursive: true });
  fs.copyFileSync(path.join(pluginRoot, "bin/codeseekr.js"), path.join(newer, "bin/codeseekr.js"));
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(newer, "bin/codeseekr.js"), future, future);

  fs.writeFileSync(path.join(home, ".codeseekr/bin/bundle-path"), "/gone/old/bin/codeseekr.js\n");
  const run = runShim(home, shim);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /bundle-at:.*codeseekr-next\/bin\/codeseekr\.js/);
});

test("with nothing left to find the shim says so instead of failing obscurely", () => {
  const { home, pluginRoot, shim } = sandbox();
  runHook(home, pluginRoot);
  fs.rmSync(pluginRoot, { recursive: true, force: true });

  const run = runShim(home, shim);
  assert.equal(run.status, 127);
  assert.match(run.stderr, /no plugin bundle found/);
  assert.match(run.stderr, /Reinstall the codeseekr plugin/);
});

test("the hook and src/launcher.ts write byte-identical shims", () => {
  // The shim exists twice on purpose: the hook writes it in pure sh so a fresh
  // install never depends on node, and the CLI writes it so `link` is a full
  // repair. Neither may drift from the other.
  const viaHook = sandbox();
  runHook(viaHook.home, viaHook.pluginRoot);

  const viaCli = sandbox();
  const realHome = process.env.HOME;
  try {
    process.env.HOME = viaCli.home;
    const { launcher, pointer } = installLauncher(path.join(viaCli.pluginRoot, "bin/codeseekr.js"));
    assert.equal(fs.readFileSync(launcher, "utf8"), fs.readFileSync(viaHook.shim, "utf8"));
    assert.equal(fs.readFileSync(pointer, "utf8").trim(), path.join(viaCli.pluginRoot, "bin/codeseekr.js"));
  } finally {
    process.env.HOME = realHome;
  }
});

test("the hook keeps the pointer current without regenerating an up-to-date shim", () => {
  const { home, pluginRoot, shim, pointer } = sandbox();
  runHook(home, pluginRoot);
  const firstWrite = fs.statSync(shim).mtimeMs;

  const moved = path.join(home, ".claude/plugins/codeseekr-moved");
  fs.mkdirSync(path.join(moved, "bin"), { recursive: true });
  fs.copyFileSync(path.join(pluginRoot, "bin/codeseekr.js"), path.join(moved, "bin/codeseekr.js"));

  const again = runHook(home, moved);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.readFileSync(pointer, "utf8").trim(), path.join(moved, "bin/codeseekr.js"));
  assert.equal(fs.statSync(shim).mtimeMs, firstWrite, "shim was rewritten despite being current");
});
