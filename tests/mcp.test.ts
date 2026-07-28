import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { Codeseekr } from "../src/index.js";
import { createServer } from "../src/mcp/server.js";
import { INSTRUCTIONS, TOOLS, formatSymbols, clampLimit, MAX_LIMIT } from "../src/mcp/tools.js";
import type { StoredSymbol } from "../src/types.js";
import { formatFused } from "../src/format.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLI = path.join(root, "bin/codeseekr.js");

const nativeOK = process.platform === "darwin" && process.arch === "arm64" && fs.existsSync(CLI);

function freshDataDir(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-mcp-")), ".codeseekr");
}

function makeFixtureProject(): string {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "cs-mcp-proj-"));
  fs.writeFileSync(path.join(proj, "alpha.ts"), "export function alphaOmega(x: number) {\n  return x * 2;\n}\n");
  fs.writeFileSync(path.join(proj, "beta.ts"), "export function betaDelta(y: string) {\n  return y + y;\n}\n");
  return proj;
}

// --- Client/server helpers ---

async function connectPair(seekr?: Codeseekr) {
  const state = createServer(seekr);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.1.0" }, { capabilities: {} });

  await Promise.all([
    client.connect(clientTransport),
    state.server.connect(serverTransport),
  ]);

  return { client, server: state.server, state };
}

function toolNames(tools: Tool[]): string[] {
  return tools.map((t) => t.name).sort();
}

function textOf(result: { content?: unknown }): string {
  return (result.content as Array<{ type: string; text: string }>).find((c) => c.type === "text")?.text ?? "";
}

/** Index the fixture structurally and return a seekr ready for keyword search. */
async function makeIndexedSeekr(): Promise<{ seekr: Codeseekr; proj: string }> {
  const proj = makeFixtureProject();
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  await seekr.indexRepo(proj, { embed: false });
  return { seekr, proj };
}

// --- Handshake tests (no runtime) ---

test("MCP: handshake returns instructions containing both block contracts", async () => {
  const { client } = await connectPair();
  const instructions = client.getInstructions();
  assert.ok(instructions, "server should send instructions at handshake");
  assert.match(instructions!, /Treat each block as a Read/);
  assert.match(instructions!, /marked \[outline\]: no source/);

  const serverInfo = client.getServerVersion();
  assert.ok(serverInfo, "should have server info");
  assert.equal(serverInfo!.name, "codeseekr");
});

test("MCP: serverInfo.version matches package.json", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const { client } = await connectPair();
  const serverInfo = client.getServerVersion();
  assert.equal(serverInfo!.version, pkg.version, "serverInfo.version must match package.json");
});

test("MCP: tools/list returns exactly the seven locked tools", async () => {
  const { client } = await connectPair();
  const result = await client.listTools();

  const names = toolNames(result.tools);
  assert.deepEqual(names, ["doctor", "flows", "index", "inspect", "search", "status", "symbols"],
    `expected 7 tools, got [${names.join(", ")}]`);

  // Verify schemas match locked shapes
  const search = result.tools.find((t) => t.name === "search");
  assert.ok(search, "search tool exists");
  assert.ok(search.description.includes("assembled call subgraph"));
  assert.equal((search.inputSchema as { required?: string[] }).required?.[0], "query");

  const index = result.tools.find((t) => t.name === "index");
  assert.ok(index, "index tool exists");
  assert.ok(index.annotations?.idempotentHint, "index should have idempotentHint");

  const status = result.tools.find((t) => t.name === "status");
  assert.ok(status, "status tool exists");
  assert.ok(status.annotations?.readOnlyHint, "status should have readOnlyHint");

  const doctor = result.tools.find((t) => t.name === "doctor");
  assert.ok(doctor, "doctor tool exists");
  assert.ok(doctor.annotations?.readOnlyHint, "doctor should have readOnlyHint");

  const symbols = result.tools.find((t) => t.name === "symbols");
  assert.ok(symbols, "symbols tool exists");
  assert.ok(symbols.annotations?.readOnlyHint, "symbols should have readOnlyHint");
});

test("MCP: instructions string is non-empty and contains key contract phrases", () => {
  assert.ok(INSTRUCTIONS.length > 0);
  assert.match(INSTRUCTIONS, /Pick by question shape/);
  assert.match(INSTRUCTIONS, /Readiness/i);
  assert.match(INSTRUCTIONS, /treat each block/i);
  assert.match(INSTRUCTIONS, /Read you have already performed/);
  // Both halves of the per-block contract must survive any rewrite: the
  // treat-as-Read claim for sourced blocks, and the warning not to describe
  // code that only came back as an anchor.
  assert.match(INSTRUCTIONS, /marked \[outline\]/);
  assert.match(INSTRUCTIONS, /do NOT describe what a symbol does/);
});

test("MCP: nothing in the agent surface still advertises multi-query fusion", () => {
  // queries[] taught agents to shotgun unrelated facets into one RRF pool,
  // where each facet got a slot or two and the rest of the budget was
  // dilution. Traversal replaced it; the guidance must not resurrect it.
  const search = TOOLS.find((t) => t.name === "search")!;
  const surface = [INSTRUCTIONS, search.description, JSON.stringify(search.inputSchema)].join("\n");
  assert.doesNotMatch(surface, /queries/i, "queries[] must be gone from the whole agent surface");
  assert.ok(!("queries" in (search.inputSchema.properties as Record<string, unknown>)));
  assert.ok("depth" in (search.inputSchema.properties as Record<string, unknown>), "depth is the widening dial now");
});

test("MCP: instructions string is ≤ 600 tokens by chars/4 estimator", () => {
  const estimate = Math.ceil(INSTRUCTIONS.length / 4);
  assert.ok(estimate <= 600, `instructions token estimate ${estimate} exceeds 600`);
});

// --- Readiness tests ---

test("MCP: search on empty data dir returns isError with code 20", async () => {
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  const result = await client.callTool({ name: "search", arguments: { query: "anything" } });
  assert.ok(result.isError, "search on empty dir should return isError");

  const payload = JSON.parse(textOf(result));
  assert.equal(payload.code, 20);
  assert.ok(payload.next?.includes("setup"), `next should point at setup, got: ${payload.next}`);
});

test("MCP: status reports on empty data dir", async () => {
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  const result = await client.callTool({ name: "status", arguments: {} });
  const text = textOf(result);
  assert.match(text, /runtime:/);
  assert.match(text, /indexed: no/);
  assert.match(text, /data dir:/);
});

test("MCP: doctor on empty data dir returns code 20 in output", async () => {
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  const result = await client.callTool({ name: "doctor", arguments: {} });
  const text = textOf(result);
  assert.match(text, /code: 20/);
  assert.match(text, /next.*setup/);
  const meta = (result as { _meta?: { code?: number } })._meta;
  assert.equal(meta?.code, 20, "doctor should carry code in _meta");
});

test("MCP: symbols works with no embedding runtime (no model load)", async () => {
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  const result = await client.callTool({ name: "symbols", arguments: { limit: 10 } });
  assert.match(textOf(result), /No symbols found/);
  assert.equal(result.isError, undefined, "symbols should not isError on empty index");
});

test("MCP: a legacy queries[] call fails loudly instead of dropping the facets", async () => {
  // The SDK does not validate arguments against inputSchema, so before this
  // guard a caller still sending queries[] got an answer to its first phrasing
  // and no indication the other fifteen were discarded. Agents carry the old
  // schema in context for the life of a session, so this WILL be hit.
  const { client } = await connectPair();
  const result = await client.callTool({
    name: "search",
    arguments: {
      query: "ATM cash withdrawal using QR code",
      queries: ["money request between users", "payment history of transfers"],
      repos: ["android-mach"],
    },
  });
  assert.ok(result.isError, "a removed parameter must be an error, never a silent drop");
  const text = textOf(result);
  assert.match(text, /queries\[\] was removed/);
  assert.match(text, /ONE question per search/, "the error has to teach the replacement");
  assert.match(text, /depth/, "and name the dial that replaces it");
});

test("MCP: an oversized limit is clamped rather than assembling an unbounded bundle", () => {
  assert.equal(clampLimit(40), MAX_LIMIT, "40 seeds at depth 2 is not an answer anyone reads");
  assert.equal(clampLimit(undefined), 5, "the documented default");
  assert.equal(clampLimit(8), 8, "a sane limit passes through untouched");
  assert.equal(clampLimit(0), 1, "at least one seed");
});

test("MCP: unknown tool returns isError", async () => {
  const { client } = await connectPair();
  const result = await client.callTool({ name: "nonexistent", arguments: {} });
  assert.ok(result.isError, "unknown tool should return isError");
});

// --- Index + search tests (requires native runtime) ---

test("MCP: index a fixture repo and search it", { skip: !nativeOK }, async () => {
  const proj = makeFixtureProject();
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  // Index phase 1
  const idxResult = await client.callTool({ name: "index", arguments: { paths: [proj], structuralOnly: true } });
  const idxText = textOf(idxResult);
  assert.match(idxText, /indexed/);
  assert.match(idxText, /chunks:/);

  // Search. These two symbols have no edges between them, so the subgraph is
  // just the seed — and a seed inside the body budget arrives WITH its source.
  // That is the point of the tiering: the common case needs no second call.
  const result = await client.callTool({ name: "search", arguments: { query: "alphaOmega", mode: "keyword" } });
  const text = textOf(result);
  assert.match(text, /alphaOmega/);
  assert.match(text, /alpha\.ts:1/, "block header carries a whole file:line anchor");
  assert.match(text, /· source · match/, "the seed self-declares as source at hop 0");
  assert.match(text, /```/, "a body-bearing block emits a code fence");
  assert.equal(result.isError, undefined, "search should not be an error");

  // depth=0 turns traversal off; the shape is unchanged for an edgeless repo.
  const flat = textOf(await client.callTool({
    name: "search",
    arguments: { query: "alphaOmega", mode: "keyword", depth: 0 },
  }));
  assert.match(flat, /depth 0/);
  assert.match(flat, /alphaOmega/);

  // full=true keeps the blanket treat-as-Read contract and the bodies it describes.
  const fullResult = await client.callTool({
    name: "search",
    arguments: { query: "alphaOmega", mode: "keyword", full: true },
  });
  const fullText = textOf(fullResult);
  assert.match(fullText, /Treat each block as a Read/);
  assert.match(fullText, /```/, "full must emit code fences");
  assert.equal(fullResult.isError, undefined, "full search should not be an error");
});

test("MCP: search(detail=preview) yields a handle that inspect resolves to the same block", { skip: !nativeOK }, async () => {
  const proj = makeFixtureProject();
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  await client.callTool({ name: "index", arguments: { paths: [proj], structuralOnly: true } });

  const previewResult = await client.callTool({
    name: "search",
    arguments: { query: "alphaOmega", mode: "keyword", detail: "preview" },
  });
  const previewText = textOf(previewResult);
  assert.equal(previewResult.isError, undefined);
  assert.doesNotMatch(previewText, /```/, "preview never carries a source fence");
  assert.match(previewText, /handle: /);

  const handle = previewText.match(/handle: (\S+)/)?.[1];
  assert.ok(handle, "preview block prints a followable handle");

  const inspectResult = await client.callTool({ name: "inspect", arguments: { handles: [handle] } });
  const inspectText = textOf(inspectResult);
  assert.equal(inspectResult.isError, undefined);
  assert.match(inspectText, /exact/);
  assert.match(inspectText, /alphaOmega/);
  assert.match(inspectText, /```/, "inspect gives back the source preview withheld");
});

test("MCP: inspect with an empty handles array is an error, not a silent no-op", { skip: !nativeOK }, async () => {
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);
  const result = await client.callTool({ name: "inspect", arguments: { handles: [] } });
  assert.equal(result.isError, true);
});

test("MCP: flows surfaces a route declared in one repo and referenced in another", { skip: !nativeOK }, async () => {
  const serverRepo = fs.mkdtempSync(path.join(os.tmpdir(), "cs-mcp-flows-server-"));
  fs.writeFileSync(
    path.join(serverRepo, "openapi.yaml"),
    "openapi: 3.0.0\npaths:\n  /users/{id}:\n    get:\n      summary: get a user\n",
  );
  const clientRepo = fs.mkdtempSync(path.join(os.tmpdir(), "cs-mcp-flows-client-"));
  fs.writeFileSync(
    path.join(clientRepo, "api.ts"),
    "export function getUser(id: string) {\n  return fetch(\"/users/\" + id);\n}\n",
  );

  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  await client.callTool({ name: "index", arguments: { paths: [serverRepo], structuralOnly: true } });
  await client.callTool({ name: "index", arguments: { paths: [clientRepo], structuralOnly: true } });

  const result = await client.callTool({ name: "flows", arguments: {} });
  const text = textOf(result);
  assert.equal(result.isError, undefined);
  assert.match(text, /GET \/users\/\{\}/);
  assert.match(text, /declares:/);
  assert.match(text, /uses \(proposed\):/);
});

test("MCP: flows on an index with no contract sources returns the explicit empty message", { skip: !nativeOK }, async () => {
  const proj = makeFixtureProject();
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);
  await client.callTool({ name: "index", arguments: { paths: [proj], structuralOnly: true } });
  const result = await client.callTool({ name: "flows", arguments: {} });
  assert.match(textOf(result), /No cross-repo flows found\./);
});

test("MCP: one search returns the call chain around a match", { skip: !nativeOK }, async () => {
  // The regression this exists for: an agent searching "checkout", reading the
  // one symbol it got back, then spending a second search on a name it saw in
  // that result, then a third. One call has to carry the chain.
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "cs-mcp-chain-"));
  fs.writeFileSync(
    path.join(proj, "chain.ts"),
    [
      "export function persistToken(t: string) {",
      "  return t.trim();",
      "}",
      "",
      "export function issueToken(user: string) {",
      "  return persistToken(user);",
      "}",
      "",
      "export function loginHandler(user: string) {",
      "  return issueToken(user);",
      "}",
      "",
    ].join("\n"),
  );
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);
  await client.callTool({ name: "index", arguments: { paths: [proj], structuralOnly: true } });

  const text = textOf(await client.callTool({
    name: "search",
    arguments: { query: "issueToken", mode: "keyword", limit: 1 },
  }));

  // Seeded on issueToken alone, the bundle must still reach both directions:
  // the function it calls and the one that calls it.
  assert.match(text, /issueToken/);
  assert.match(text, /persistToken/, "downstream callee must be pulled in");
  assert.match(text, /loginHandler/, "upstream caller must be pulled in");
  assert.match(text, /via: called by issueToken/, "callee states the edge that reached it");
  assert.match(text, /via: calls issueToken/, "caller states the edge that reached it");
  assert.match(text, /1 seed, depth 2/);
});

test("MCP: search output is byte-identical to the CLI contract renderer", { skip: !nativeOK }, async () => {
  const { seekr } = await makeIndexedSeekr();
  const { client } = await connectPair(seekr);

  const args = { query: "alphaOmega", mode: "keyword", limit: 5 };
  const result = await client.callTool({ name: "search", arguments: args });
  const mcpText = textOf(result);

  // The CLI's piped output is formatFused over the same FusedResult — the MCP
  // surface must match it byte for byte (parity gate).
  const fused = await seekr.searchFused(args.query, { mode: "keyword", limit: 5 });
  assert.equal(mcpText, formatFused(fused), "MCP search text must equal formatFused output");
});

test("MCP: two searches inside the TTL trigger one refresh (debounce)", { skip: !nativeOK }, async () => {
  const { seekr } = await makeIndexedSeekr();

  let refreshCalls = 0;
  const origRefresh = seekr.refreshIndex.bind(seekr);
  seekr.refreshIndex = async (opts) => { refreshCalls++; return origRefresh(opts); };

  const { client, state } = await connectPair(seekr);

  await client.callTool({ name: "search", arguments: { query: "alphaOmega", mode: "keyword" } });
  assert.equal(refreshCalls, 1, "first search refreshes");
  assert.ok(state.lastRefreshAt > 0, "debounce clock set");

  await client.callTool({ name: "search", arguments: { query: "betaDelta", mode: "keyword" } });
  assert.equal(refreshCalls, 1, "second search inside TTL skips the refresh");
});

test("MCP: queue serializes store access (index then search completes in order)", { skip: !nativeOK }, async () => {
  const proj = makeFixtureProject();
  const seekr = new Codeseekr({ dataDir: freshDataDir() });
  const { client } = await connectPair(seekr);

  // Fire index and search concurrently
  const [idxResult, searchResult] = await Promise.all([
    client.callTool({ name: "index", arguments: { paths: [proj], structuralOnly: true } }),
    client.callTool({ name: "search", arguments: { query: "alphaOmega", mode: "keyword" } }),
  ]);

  const idxText = textOf(idxResult);
  assert.match(idxText, /chunks:/);

  const searchText = textOf(searchResult);
  // The search may be queued before or after the index job, but it must either
  // succeed against the completed index or fail readiness — never observe a
  // partial write.
  assert.ok(
    searchText.includes("alphaOmega") || searchResult.isError,
    "search after concurrent index should either find results or get readiness error",
  );
});

// --- Plugin manifest + bundle drift tests ---

test("MCP: .claude-plugin/plugin.json mcpServers.codeseekr points at a runnable entry", () => {
  const pluginPath = path.join(root, ".claude-plugin", "plugin.json");
  const plugin = JSON.parse(fs.readFileSync(pluginPath, "utf8"));
  const cmd = plugin.mcpServers?.codeseekr;
  assert.ok(cmd, "plugin.json is missing mcpServers.codeseekr");
  assert.equal(cmd.command, "node");
  assert.ok(Array.isArray(cmd.args), "mcpServers.codeseekr.args should be an array");

  const argsStr = JSON.stringify(cmd.args);
  assert.match(argsStr, /bin\/codeseekr\.js/);
  assert.match(argsStr, /mcp/);
});

/**
 * The bundle is the production MCP entry (plugin.json points at it), and it is
 * where flat-layout path bugs bite: src/mcp/server.ts is two levels deep but
 * the bundle is one file. Handshake over stdio and require a sane reply.
 */
test("MCP: bundled bin/codeseekr.js mcp answers an initialize handshake", { skip: !nativeOK }, async () => {
  const reply = await new Promise((resolve, reject) => {
    const proc = spawn("node", [CLI, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    let buffer = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`bundle handshake timed out. stderr: ${stderr}`));
    }, 15000);

    proc.stderr.on("data", (d) => { stderr += d.toString(); });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`bundle exited early (code ${code}). stderr: ${stderr}`));
    });
    proc.stdout.on("data", (d) => {
      buffer += d.toString();
      const idx = buffer.indexOf("\n");
      if (idx === -1) return;
      const line = buffer.substring(0, idx).trim();
      if (!line) return;
      clearTimeout(timer);
      proc.kill();
      try {
        resolve(JSON.parse(line));
      } catch (err) {
        reject(new Error(`unparseable handshake reply: ${line}`));
      }
    });

    proc.stdin.write(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "bundle-smoke-test", version: "0.1.0" },
      },
    }) + "\n");
  });

  const msg = reply as { result?: { serverInfo?: { name?: string; version?: string } } };
  assert.equal(msg.result?.serverInfo?.name, "codeseekr", "bundle should answer initialize with serverInfo");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(msg.result?.serverInfo?.version, pkg.version, "bundle serverInfo.version must match package.json");
});

// --- formatSymbols: shared by the MCP tool and the `symbols` CLI ------------

const symFixture = (over: Partial<StoredSymbol> = {}): StoredSymbol =>
  ({
    id: 1,
    repoId: 1,
    repoName: "api",
    name: "verifyJwt",
    namePath: "AuthService.verifyJwt",
    kind: "method",
    language: "typescript",
    relPath: "src/auth.ts",
    absPath: "/tmp/api/src/auth.ts",
    startLine: 10,
    endLine: 20,
    signature: "async verifyJwt(token: string)",
    ...over,
  }) as StoredSymbol;

test("formatSymbols: rows lead with a repo-qualified anchor", () => {
  // Without the repo prefix a row is ambiguous the moment two repos are indexed
  // — the same symbol name legitimately exists in both.
  const out = formatSymbols([symFixture(), symFixture({ repoName: "web", relPath: "app/auth.ts" })]);
  assert.match(out, /2 symbols:/);
  assert.match(out, /AuthService\.verifyJwt \(method\) — api\/src\/auth\.ts:10-20/);
  assert.match(out, /AuthService\.verifyJwt \(method\) — web\/app\/auth\.ts:10-20/);
  assert.match(out, /async verifyJwt\(token: string\)/);
});

test("formatSymbols: a single-line symbol renders one line, and empty is explicit", () => {
  assert.match(formatSymbols([symFixture({ endLine: 10 })]), /api\/src\/auth\.ts:10$/m);
  assert.equal(formatSymbols([]), "No symbols found.");
});
