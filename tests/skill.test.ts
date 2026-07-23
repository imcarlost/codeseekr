import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// You can't unit-test the skill's prose (that needs an agent following it), but
// you CAN test the contract the prose depends on: that every concrete command,
// flag, exit code, JSON field, and the launcher flow in SKILL.md still match the
// real CLI. This is the drift these tests catch — the skill telling an agent to
// run something the tool no longer does.

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SKILL = fs.readFileSync(path.join(root, "skills/codeseekr/SKILL.md"), "utf8");
const CLI = path.join(root, "bin/codeseekr.js");

// The committed CLI is an arm64-darwin native bundle, so only spawn it there;
// the static (parsing) checks run everywhere.
const nativeOK = process.platform === "darwin" && process.arch === "arm64" && fs.existsSync(CLI);

const bashBlocks = (md: string): string[] => [...md.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
const freshDataDir = (): string => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-skill-")), ".codeseekr");

function cli(args: string[], dataDir: string) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, CODESEEKR_DATA_DIR: dataDir },
  });
}

test("SKILL.md: every fenced bash snippet is valid shell", () => {
  const blocks = bashBlocks(SKILL);
  assert.ok(blocks.length >= 4, `expected several bash snippets, found ${blocks.length}`);
  for (const code of blocks) {
    const r = spawnSync("bash", ["-n"], { input: code, encoding: "utf8" });
    assert.equal(r.status, 0, `invalid shell in snippet:\n${code}\n${r.stderr}`);
  }
});

test("SKILL.md: every `codeseekr <subcommand>` it drives is a real CLI command", () => {
  const codeContent = bashBlocks(SKILL).join("\n");
  const referenced = new Set([...codeContent.matchAll(/codeseekr\s+([a-z][a-z-]*)/g)].map((m) => m[1]));
  assert.ok(referenced.size > 0, "skill references no codeseekr subcommands in bash blocks");
  const cliSrc = fs.readFileSync(path.join(root, "src/cli.ts"), "utf8");
  const defined = new Set([...cliSrc.matchAll(/\.command\("([a-z]+)"/g)].map((m) => m[1]));
  for (const cmd of referenced) {
    assert.ok(defined.has(cmd), `SKILL.md uses "codeseekr ${cmd}" but cli.ts defines no such command`);
  }
});

test("SKILL.md: new commands (outline, link) and flags (-q, --debug) are in cli.ts", () => {
  const cliSrc = fs.readFileSync(path.join(root, "src/cli.ts"), "utf8");
  assert.ok(cliSrc.includes('.command("outline"'), 'cli.ts missing "outline" command');
  assert.ok(cliSrc.includes('.command("link"'), 'cli.ts missing "link" command');
  assert.ok(cliSrc.includes("--debug"), 'cli.ts missing --debug flag');
  assert.ok(cliSrc.includes('"-q, --query'), 'cli.ts missing -q/--query flag');
  assert.ok(cliSrc.includes('"-m, --mode'), 'cli.ts missing -m/--mode flag');
});

test("verb surface: callers/outline stay, context/symbols are retired (PLAN phase 1)", () => {
  const cliSrc = fs.readFileSync(path.join(root, "src/cli.ts"), "utf8");
  for (const cmd of ["callers", "outline"]) {
    assert.ok(cliSrc.includes(`.command("${cmd}"`), `cli.ts missing "${cmd}" command`);
    assert.ok(SKILL.includes(`codeseekr ${cmd}`), `SKILL.md should document "codeseekr ${cmd}"`);
  }
  for (const cmd of ["context", "symbols"]) {
    assert.ok(!cliSrc.includes(`.command("${cmd}"`), `retired verb "${cmd}" is still a CLI command`);
  }
  assert.ok(cliSrc.includes("--structural-only"), "cli.ts missing --structural-only flag");
  // The one degrade token, everywhere (never "bm25-only").
  assert.ok(SKILL.includes("keyword-only"), "SKILL should use the keyword-only token");
  assert.ok(!SKILL.includes("bm25-only"), "the degrade token is keyword-only, never bm25-only");
});

test("fused search: output contract + coverage annotations ship in the pipeline", () => {
  const fusedSrc = fs.readFileSync(path.join(root, "src/search/fused.ts"), "utf8");
  assert.ok(/treat each block as a read/i.test(fusedSrc), "output contract text missing");
  assert.ok(fusedSrc.includes("coverage"), "test-coverage annotation missing");
  const fmtSrc = fs.readFileSync(path.join(root, "src/format.ts"), "utf8");
  assert.ok(fmtSrc.includes("no covering tests found"), "formatter missing the no-coverage annotation");
});

test("SKILL.md: documents --mode and the CLI accepts the three modes it advertises", () => {
  assert.ok(/--mode/.test(SKILL), "SKILL should document --mode");
  const cliSrc = fs.readFileSync(path.join(root, "src/cli.ts"), "utf8");
  for (const mode of ["hybrid", "semantic", "keyword"]) {
    assert.ok(SKILL.includes(mode), `SKILL should mention the "${mode}" mode`);
    assert.ok(cliSrc.includes(`"${mode}"`), `cli.ts should validate the "${mode}" mode`);
  }
});

test("SKILL.md: JSON shape documents slim fields (no score/denseRank/bm25Rank/repoId)", () => {
  assert.ok(SKILL.includes("relPath"), "SKILL should document relPath");
  assert.ok(SKILL.includes("absPath"), "SKILL should document absPath");
  assert.ok(!SKILL.includes("denseRank"), "SKILL should not advertise denseRank (debug only)");
  assert.ok(!SKILL.includes("bm25Rank"), "SKILL should not advertise bm25Rank (debug only)");
  assert.ok(!SKILL.includes('"score"'), 'SKILL should not advertise raw score field');
});

test("SKILL.md: doctor exit-code table matches the CLI (fresh dir → 20 → setup)", { skip: !nativeOK }, () => {
  const r = cli(["doctor", "--json"], freshDataDir());
  const j = JSON.parse(r.stdout);
  assert.equal(j.code, 20, `expected code 20 on a fresh data dir, got ${j.code}`);
  assert.equal(j.next, "codeseekr setup");
  const row20 = SKILL.split("\n").find((l) => /^\|\s*`20`/.test(l));
  assert.ok(row20 && /setup/.test(row20), "SKILL table row for code 20 should point at setup");
});

test("search --json self-reports readiness with a structured error + matching exit code", { skip: !nativeOK }, () => {
  const r = cli(["search", "anything", "--json"], freshDataDir());
  const j = JSON.parse(r.stdout);
  // Fresh data dir → runtime not provisioned takes precedence over not-indexed.
  assert.equal(j.code, 20, `expected readiness code 20 on a fresh data dir, got ${j.code}`);
  assert.equal(r.status, 20, `exit code should mirror the readiness code, got ${r.status}`);
  assert.equal(j.next, "codeseekr setup");
  assert.ok("error" in j, "structured search error should carry an `error` field");
});

test("index without a runtime runs phase 1, exits 20, and leaves a keyword-searchable index", { skip: !nativeOK }, () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "cs-proj-"));
  fs.writeFileSync(path.join(proj, "a.ts"), "export function alphaOmega(x: number) {\n  return x * 2;\n}\n");
  const dataDir = freshDataDir();
  const r = cli(["index", proj], dataDir);
  assert.equal(r.status, 20, `index on an unprovisioned runtime should exit 20, got ${r.status}`);
  assert.match(r.stderr, /codeseekr setup/, "index should point the user at `codeseekr setup`");
  // The relaxed contract: phase 1 ran, so keyword search and callers work NOW.
  const search = cli(["search", "alphaOmega", "--mode", "keyword", "--json"], dataDir);
  assert.equal(search.status, 0, `keyword search should work on the structural index: ${search.stdout}${search.stderr}`);
  const fused = JSON.parse(search.stdout);
  assert.ok(fused.files.length > 0, "keyword search returns the indexed function");
  assert.ok(fused.contract, "fused output carries the treat-as-Read contract");
  const callers = cli(["callers", "alphaOmega", "--json"], dataDir);
  assert.equal(callers.status, 0, `callers should exit 0: ${callers.stdout}${callers.stderr}`);
  assert.equal(JSON.parse(callers.stdout).definitions[0]?.name, "alphaOmega");
});

test("structural verbs exit 30 with the reindex hint when no symbols are indexed", { skip: !nativeOK }, () => {
  const r = cli(["callers", "anything", "--json"], freshDataDir());
  assert.equal(r.status, 30, `expected 30 on an empty index, got ${r.status}`);
  const j = JSON.parse(r.stdout);
  assert.equal(j.error, "structural data missing");
  assert.equal(j.next, "codeseekr reindex");
});

test("SKILL.md: status --json exposes the fields it tells agents to parse", { skip: !nativeOK }, () => {
  const j = JSON.parse(cli(["status", "--json"], freshDataDir()).stdout);
  for (const k of ["runtimeReady", "isIndexed", "repos", "dataDir"]) {
    assert.ok(k in j, `status --json is missing documented field: ${k}`);
  }
});

test("SessionStart launcher installs a runnable codeseekr at ~/.codeseekr/bin", { skip: !nativeOK }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cs-home-"));
  const install = spawnSync("sh", [path.join(root, "scripts/install-launcher.sh"), root], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_ROOT: root },
  });
  assert.equal(install.status, 0, install.stderr);
  const launcher = path.join(home, ".codeseekr/bin/codeseekr");
  assert.ok(fs.existsSync(launcher), "launcher not created at ~/.codeseekr/bin/codeseekr");
  const v = spawnSync("sh", [launcher, "--version"], { encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.match(v.stdout, /^\d+\.\d+\.\d+/, `launcher --version output: ${v.stdout}${v.stderr}`);
});

test("reset erases the index database and is safe to re-run", { skip: !nativeOK }, () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "cs-reset-proj-"));
  fs.writeFileSync(path.join(proj, "a.ts"), "export function omegaAlpha(x: number) {\n  return x + 1;\n}\n");
  const dataDir = freshDataDir();
  cli(["index", proj], dataDir); // exit 0 or 20 depending on runtime; either way the db exists
  const db = path.join(dataDir, "seekr.db");
  assert.ok(fs.existsSync(db), "index created a database");
  const r = cli(["reset", "-y"], dataDir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /erased/);
  assert.ok(!fs.existsSync(db), "database erased");
  assert.ok(!fs.existsSync(`${db}-wal`) && !fs.existsSync(`${db}-shm`), "wal/shm gone too");
  const again = cli(["reset", "-y"], dataDir);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Nothing to erase/);
});
