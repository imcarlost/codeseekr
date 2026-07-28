import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as httpRequest, type Server } from "node:http";
import { Codeseekr } from "../src/index.js";
import { createServer, listen } from "../src/serve/server.js";
import type { FusedResult } from "../src/search/fused.js";

/*
 * The serve layer is exercised over a real socket against a real index. The
 * index is built structural-only and every search runs in keyword mode, so the
 * whole file runs without provisioning MLX — the Codeseekr constructor only
 * *describes* an embedder, it never spawns one.
 */

const FN_A = `export function alpha(x: number): number {
  let total = 0;
  for (let i = 0; i < x; i++) total += beta(i);
  return total;
}
`;
const FN_B = `export function beta(name: number): number {
  return name * 2;
}
`;
// A distinct third symbol. It must NOT be another `beta`: callee resolution is
// deliberately conservative, and a second definition of the same leaf name in
// another module would make `beta` ambiguous and correctly leave it external —
// which would make the resolution assertion below test the wrong thing.
const FN_C = `export function gamma(name: number): number {
  return name + 1;
}
`;
// A second language, so the language breakdown is exercised on more than one
// row. Comfortably over chunking.minChars (24), or it would never be chunked
// and the file would carry no language at all.
const DOC = `# Demo

This fixture exists so the language breakdown has a non-TypeScript row to
attribute lines to.
`;

let server: Server;
let base: string;
let repoDir: string;
let dataDir: string;
let seekr: Codeseekr;

before(async () => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-serve-repo-"));
  fs.writeFileSync(path.join(repoDir, "a.ts"), FN_A);
  fs.writeFileSync(path.join(repoDir, "b.ts"), FN_B);
  fs.mkdirSync(path.join(repoDir, "nested"));
  fs.writeFileSync(path.join(repoDir, "nested", "c.ts"), FN_C);
  fs.writeFileSync(path.join(repoDir, "README.md"), DOC);

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-serve-data-"));
  seekr = new Codeseekr({ dataDir });
  await seekr.indexRepo(repoDir, { name: "demo", embed: false });

  server = createServer(seekr, { host: "127.0.0.1", port: 0, refresh: false });
  const addr = await listen(server, { host: "127.0.0.1", port: 0, refresh: false });
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  seekr.store.close();
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("status reports the indexed repo and a readiness code", async () => {
  const res = await fetch(`${base}/api/status`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.repos.length, 1);
  assert.equal(body.repos[0].name, "demo");
  assert.equal(body.repos[0].files, 4);
  assert.equal(body.autoRefresh, false);
  assert.equal(typeof body.readiness.code, "number");
});

test("repos reports drift against what is on disk", async () => {
  const res = await fetch(`${base}/api/repos`);
  const body = await res.json();
  assert.equal(body.length, 1);
  assert.equal(body[0].stale, false);
  assert.equal(body[0].changed, 0);
});

test("languages reports a breakdown whose shares sum to one", async () => {
  const res = await fetch(`${base}/api/languages`);
  assert.equal(res.status, 200);
  const body = await res.json();

  const langs: { language: string; files: number; lines: number; share: number }[] = body.languages;
  assert.deepEqual(
    langs.map((l) => l.language).sort(),
    ["md", "typescript"],
  );
  assert.equal(langs.find((l) => l.language === "typescript")!.files, 3);
  assert.equal(langs.find((l) => l.language === "md")!.files, 1);

  // Sorted by size, so the fixture's three code files must outweigh one doc.
  assert.equal(langs[0].language, "typescript");
  assert.equal(body.totalLines, langs.reduce((n, l) => n + l.lines, 0));
  assert.ok(Math.abs(langs.reduce((n, l) => n + l.share, 0) - 1) < 1e-9);
});

test("languages scopes to the named repo and rejects an unknown one", async () => {
  const scoped = await (await fetch(`${base}/api/languages?repo=demo`)).json();
  const all = await (await fetch(`${base}/api/languages`)).json();
  assert.equal(scoped.totalLines, all.totalLines);

  // A silent empty breakdown would read as "this repo has no code", which is a
  // different claim from "there is no such repo".
  const missing = await fetch(`${base}/api/languages?repo=nope`);
  assert.equal(missing.status, 404);
});

test("symbols filters by name and flags truncation", async () => {
  const res = await fetch(`${base}/api/symbols?q=alpha`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.symbols.length >= 1);
  assert.ok(body.symbols.every((s: { name: string }) => s.name === "alpha"));
  assert.equal(body.truncated, false);

  const capped = await (await fetch(`${base}/api/symbols?limit=1`)).json();
  assert.equal(capped.symbols.length, 1);
  assert.equal(capped.truncated, true);
});

test("symbols rejects an out-of-range limit rather than silently clamping", async () => {
  const res = await fetch(`${base}/api/symbols?limit=99999`);
  assert.equal(res.status, 400);
});

test("keyword search assembles a subgraph with the call edge attached", async () => {
  const res = await fetch(`${base}/api/search?q=alpha&mode=keyword`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as FusedResult;
  assert.ok(body.files.length > 0, "expected at least one file group");
  const blocks = body.files.flatMap((f) => f.blocks);
  const alpha = blocks.find((b) => b.symbol?.includes("alpha"));
  assert.ok(alpha, "expected the alpha symbol in the subgraph");
  // alpha calls beta, and beta is defined in the same repo, so the callee must
  // resolve to a local definition rather than being written off as external.
  assert.ok(alpha.callees.some((c) => c.name === "beta" && c.definition));
});

test("search requires a query", async () => {
  const res = await fetch(`${base}/api/search`);
  assert.equal(res.status, 400);
});

test("concurrent searches all resolve, serialized behind one another", async () => {
  const results = await Promise.all(
    ["alpha", "beta", "total"].map((q) => fetch(`${base}/api/search?q=${q}&mode=keyword`)),
  );
  assert.ok(results.every((r) => r.status === 200));
});

test("callers walks one level up the call chain", async () => {
  const res = await fetch(`${base}/api/callers?symbol=beta&repo=demo`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.symbol, "beta");
  assert.equal(body.callers.length, 1);
  assert.deepEqual(body.callers[0], {
    repo: "demo",
    callerNamePath: "alpha",
    relPath: "a.ts",
    line: 3,
    count: 1,
    test: false,
  });

  // A dotted path resolves by its leaf, the same way a search block's own
  // caller list does — the GUI hands back whatever `callerNamePath` it was given.
  const dotted = await (await fetch(`${base}/api/callers?symbol=Mod.beta&repo=demo`)).json();
  assert.equal(dotted.callers.length, 1);

  // Nothing calls the top of the chain; that is an answer, not an error.
  const top = await (await fetch(`${base}/api/callers?symbol=alpha&repo=demo`)).json();
  assert.deepEqual(top.callers, []);
});

test("callers requires a symbol and rejects an unknown repo", async () => {
  assert.equal((await fetch(`${base}/api/callers`)).status, 400);
  assert.equal((await fetch(`${base}/api/callers?symbol=beta&repo=nope`)).status, 404);
  assert.equal((await fetch(`${base}/api/callers?symbol=beta&limit=0`)).status, 400);
});

test("flows on a single-repo store is empty and bounds its limit", async () => {
  const res = await fetch(`${base}/api/flows`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { flows: [] });

  const bad = await fetch(`${base}/api/flows?limit=0`);
  assert.equal(bad.status, 400);
});

test("flows reports a cross-repo contract bridge over HTTP", async () => {
  // The shared fixture is single-repo by design (several tests assert its
  // exact counts), so the cross-repo case gets its own index and server.
  const serverRepo = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-flows-server-"));
  const clientRepo = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-flows-client-"));
  const flowsData = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-flows-data-"));
  fs.writeFileSync(
    path.join(serverRepo, "openapi.yaml"),
    `openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get a user\n`,
  );
  fs.writeFileSync(
    path.join(clientRepo, "api.ts"),
    `export function getUser(id: string) {\n  return fetch("/users/" + id);\n}\n`,
  );

  const flowsSeekr = new Codeseekr({ dataDir: flowsData });
  let flowsServer: Server | undefined;
  try {
    await flowsSeekr.indexRepo(serverRepo, { name: "server", embed: false });
    await flowsSeekr.indexRepo(clientRepo, { name: "client", embed: false });
    flowsServer = createServer(flowsSeekr, { host: "127.0.0.1", port: 0, refresh: false });
    const addr = await listen(flowsServer, { host: "127.0.0.1", port: 0, refresh: false });

    const res = await fetch(`http://127.0.0.1:${addr.port}/api/flows`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.flows.length, 1);
    const flow = body.flows[0];
    assert.equal(flow.handle, "GET /users/{}");
    assert.deepEqual(flow.repos, ["client", "server"]);
    assert.equal(flow.declares[0].relPath, "openapi.yaml");
    assert.ok(flow.declares[0].line >= 1);
    assert.equal(flow.uses[0].relPath, "api.ts");

    const scoped = await fetch(`http://127.0.0.1:${addr.port}/api/flows?repo=server`);
    assert.deepEqual(await scoped.json(), { flows: [] });
  } finally {
    if (flowsServer) await new Promise<void>((resolve) => flowsServer!.close(() => resolve()));
    flowsSeekr.store.close();
    for (const dir of [serverRepo, clientRepo, flowsData]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("file returns source for a path inside the repo", async () => {
  const res = await fetch(`${base}/api/file?repo=demo&path=a.ts`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.relPath, "a.ts");
  assert.equal(body.language, "typescript");
  assert.ok(body.lines[0].includes("alpha"));
  assert.equal(body.truncated, false);
});

test("file refuses to escape the repository root", async () => {
  for (const attempt of [
    "../../../etc/passwd",
    "nested/../../..%2Fetc/passwd",
    "/etc/passwd",
    "nested/../../outside.ts",
  ]) {
    const res = await fetch(`${base}/api/file?repo=demo&path=${encodeURIComponent(attempt)}`);
    assert.ok(res.status === 403 || res.status === 404, `${attempt} returned ${res.status}`);
  }
});

test("file refuses a symlink pointing outside the repository", async () => {
  const link = path.join(repoDir, "escape.ts");
  fs.symlinkSync("/etc/passwd", link);
  try {
    const res = await fetch(`${base}/api/file?repo=demo&path=escape.ts`);
    assert.equal(res.status, 403);
  } finally {
    fs.rmSync(link, { force: true });
  }
});

test("file rejects an unregistered repo", async () => {
  const res = await fetch(`${base}/api/file?repo=not-a-repo&path=a.ts`);
  assert.equal(res.status, 404);
});

test("the server is read-only and refuses writes", async () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = await fetch(`${base}/api/status`, { method });
    assert.equal(res.status, 405);
  }
});

test("requests carrying a foreign Host are refused", async () => {
  // Host is a forbidden header for fetch(), which drops it silently — so this
  // has to go through the raw client to exercise the rebinding guard at all.
  const status = await rawGet("/api/status", "evil.example.com");
  assert.equal(status, 403);
  assert.equal(await rawGet("/api/status", "localhost"), 200);
});

/** A GET with an arbitrary Host header, which fetch() will not let us send. */
function rawGet(reqPath: string, host: string): Promise<number> {
  const { port } = server.address() as { port: number };
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: reqPath, method: "GET", headers: { Host: host } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("unknown API routes 404 instead of falling through to the UI", async () => {
  const res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
});
