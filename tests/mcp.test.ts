import { test } from "node:test";
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../src/index.js";
import type { SearchResult } from "../src/index.js";
import { formatResults, fence } from "../src/mcp/format.js";
import { registerTools } from "../src/mcp/tools/index.js";

// --- format.ts -------------------------------------------------------------

test("formatResults: empty results", () => {
  assert.equal(formatResults("jwt", []), 'No results for "jwt".');
});

test("formatResults: renders path, line range, symbol, id, and a fenced body", () => {
  const hit: SearchResult = {
    id: 99,
    repoName: "api",
    relPath: "src/auth.ts",
    startLine: 10,
    endLine: 20,
    symbol: "verifyJwt",
    language: "typescript",
    kind: "function",
    score: 0.4242,
    content: "const ok = true;",
  } as SearchResult;

  const out = formatResults("jwt", [hit]);
  assert.match(out, /1\. api\/src\/auth\.ts:10-20 — verifyJwt \[typescript function\] \(score 0\.4242, id 99\)/);
  // The top hits (within fullCount) carry their full source body.
  assert.match(out, /```typescript\nconst ok = true;\n```/);
});

test("formatResults: previews hits beyond fullCount with an elision marker", () => {
  const mk = (id: number): SearchResult =>
    ({
      id,
      repoName: "api",
      relPath: `src/f${id}.ts`,
      startLine: 1,
      endLine: 6,
      language: "typescript",
      kind: "block",
      score: 0.1,
      content: "a\nb\nc\nd\ne\nf",
    }) as SearchResult;

  const out = formatResults("q", [mk(1), mk(2), mk(3)], { fullCount: 1, snippetLines: 2 });
  // First hit full; later hits truncated to snippetLines with an expand hint.
  assert.match(out, /```typescript\na\nb\nc\nd\ne\nf\n```/);
  assert.match(out, /… \+4 more lines \(expand with codeseekr_get_chunk\)/);
});

test("fence: wraps content in a language-tagged code fence", () => {
  assert.equal(fence("x", "py"), "```py\nx\n```");
});

// --- tool registration -----------------------------------------------------

type Handler = (args: any) => Promise<{ content: { type: string; text: string }[] }>;

/** Minimal McpServer stand-in that captures registered tools and handlers. */
function fakeServer() {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool(name: string, _def: unknown, handler: Handler) {
      tools.set(name, handler);
    },
  } as unknown as McpServer;
  return { server, tools };
}

function stubSeekr(overrides: Partial<Codeseekr> = {}): Codeseekr {
  return {
    search: async () => [],
    indexRepo: async () => ({
      repo: { name: "api" },
      chunks: 3,
      filesChanged: 1,
      filesScanned: 5,
      filesDeleted: 0,
      skipped: 4,
    }),
    reindexAll: async () => [],
    listRepos: () => [],
    stats: () => ({ repos: 0, files: 0, chunks: 0, model: null, dims: 0 }),
    runtimeReady: () => true,
    isIndexed: () => true,
    config: { dataDir: "/tmp/.codeseekr" },
    ...overrides,
  } as unknown as Codeseekr;
}

test("registerTools: registers every codeseekr tool", () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr());
  assert.deepEqual(
    [...tools.keys()].sort(),
    [
      "codeseekr_get_chunk",
      "codeseekr_index",
      "codeseekr_list_repos",
      "codeseekr_reindex",
      "codeseekr_search",
      "codeseekr_setup",
      "codeseekr_status",
    ],
  );
});

test("codeseekr_search: passes limit/repos through and formats hits", async () => {
  let captured: unknown;
  const { server, tools } = fakeServer();
  registerTools(
    server,
    stubSeekr({
      search: (async (_q: string, opts: unknown) => {
        captured = opts;
        return [] as SearchResult[];
      }) as Codeseekr["search"],
    }),
  );

  const res = await tools.get("codeseekr_search")!({ query: "jwt", limit: 5, repos: ["api"] });
  assert.deepEqual(captured, { limit: 5, repos: ["api"] });
  assert.equal(res.content[0].text, 'No results for "jwt".');
});

test("codeseekr_search: defaults limit to 5 when omitted", async () => {
  let captured: any;
  const { server, tools } = fakeServer();
  registerTools(
    server,
    stubSeekr({
      search: (async (_q: string, opts: any) => {
        captured = opts;
        return [];
      }) as Codeseekr["search"],
    }),
  );
  await tools.get("codeseekr_search")!({ query: "x" });
  assert.equal(captured.limit, 5);
});

test("codeseekr_get_chunk: returns full source for the given ids", async () => {
  const { server, tools } = fakeServer();
  registerTools(
    server,
    stubSeekr({
      getChunks: ((ids: number[]) =>
        ids.map((id) => ({
          id,
          repoName: "api",
          relPath: "src/auth.ts",
          startLine: 1,
          endLine: 2,
          language: "typescript",
          kind: "function",
          content: "const ok = true;",
        }))) as unknown as Codeseekr["getChunks"],
    }),
  );
  const res = await tools.get("codeseekr_get_chunk")!({ ids: [99] });
  assert.match(res.content[0].text, /api\/src\/auth\.ts:1-2 .* \(id 99\)/);
  assert.match(res.content[0].text, /```typescript\nconst ok = true;\n```/);
});

test("codeseekr_index: summarizes the index result", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr());
  const res = await tools.get("codeseekr_index")!({ path: "/repo" });
  assert.match(res.content[0].text, /Indexed api: 3 chunks from 1 changed file\(s\)/);
});

test("codeseekr_reindex: reports when nothing is registered", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr());
  const res = await tools.get("codeseekr_reindex")!({});
  assert.equal(res.content[0].text, "No repositories registered.");
});

test("codeseekr_index: refuses when the runtime is not set up", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr({ runtimeReady: () => false }));
  const res: any = await tools.get("codeseekr_index")!({ path: "/repo" });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not set up yet/);
  assert.match(res.content[0].text, /codeseekr_setup/);
});

test("codeseekr_index: streams progress notifications when a token is provided", async () => {
  const { server, tools } = fakeServer();
  registerTools(
    server,
    stubSeekr({
      indexRepo: (async (_path: string, opts: any) => {
        opts?.onProgress?.({ phase: "embed", repo: "api", filesDone: 1, filesTotal: 2, chunks: 3, currentFile: "a.ts" });
        return { repo: { name: "api" }, chunks: 3, filesChanged: 1, filesScanned: 5, filesDeleted: 0, skipped: 4 };
      }) as Codeseekr["indexRepo"],
    }),
  );
  const sent: any[] = [];
  const extra = { _meta: { progressToken: 7 }, sendNotification: async (n: any) => void sent.push(n) };
  await tools.get("codeseekr_index")!({ path: "/repo" }, extra);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.progressToken, 7);
  assert.match(sent[0].params.message, /Embedding api: 1\/2 files, 3 chunks — a\.ts/);
});

test("codeseekr_search: refuses when the runtime is not set up", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr({ runtimeReady: () => false }));
  const res: any = await tools.get("codeseekr_search")!({ query: "jwt" });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not set up yet/);
});

test("codeseekr_search: refuses when nothing has been indexed", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr({ isIndexed: () => false }));
  const res: any = await tools.get("codeseekr_search")!({ query: "jwt" });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /Nothing has been indexed yet/);
});

test("codeseekr_reindex: refuses when the runtime is not set up", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr({ runtimeReady: () => false }));
  const res: any = await tools.get("codeseekr_reindex")!({});
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not set up yet/);
});

test("codeseekr_list_repos: prompts to index when empty", async () => {
  const { server, tools } = fakeServer();
  registerTools(server, stubSeekr());
  const res = await tools.get("codeseekr_list_repos")!({});
  assert.match(res.content[0].text, /No repositories registered/);
});

test("codeseekr_status: reports counts, model, and data dir", async () => {
  const { server, tools } = fakeServer();
  registerTools(
    server,
    stubSeekr({
      stats: () => ({ repos: 2, files: 40, chunks: 900, model: "qwen3", dims: 1024 }) as ReturnType<Codeseekr["stats"]>,
    }),
  );
  const res = await tools.get("codeseekr_status")!({});
  assert.match(res.content[0].text, /Repositories: 2/);
  assert.match(res.content[0].text, /Embedding: qwen3 \(1024-dim\)/);
  assert.match(res.content[0].text, /Data dir: \/tmp\/\.codeseekr/);
});
