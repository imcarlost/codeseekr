#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Codeseekr } from "../index.js";
import type { SearchResult } from "../index.js";

/**
 * MCP server exposing Codeseekr to AI coding agents. Tools mirror the CLI:
 * search, index, reindex, list repos, and status. Designed to run over stdio
 * (e.g. launched by Claude Code). All logging goes to stderr so stdout stays a
 * clean JSON-RPC channel.
 */
async function main(): Promise<void> {
  const seekr = new Codeseekr();

  const server = new McpServer({
    name: "codeseekr",
    version: "0.1.0",
  });

  server.registerTool(
    "codeseekr_search",
    {
      title: "Search code",
      description:
        "Semantic + keyword (hybrid) search across indexed repositories. Returns code chunks with repo, file path, line range, and symbol. Use natural-language questions ('where do we validate JWTs?') or identifiers.",
      inputSchema: {
        query: z.string().describe("Natural-language question or keywords."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)."),
        repos: z
          .array(z.string())
          .optional()
          .describe("Restrict to these repo names; omit to search all."),
      },
    },
    async ({ query, limit, repos }) => {
      const results = await seekr.search(query, { limit: limit ?? 10, repos });
      return { content: [{ type: "text", text: formatResults(query, results) }] };
    },
  );

  server.registerTool(
    "codeseekr_index",
    {
      title: "Index a repository",
      description:
        "Index or incrementally re-index a repository at the given path so it becomes searchable. Safe to call repeatedly; only changed files are re-embedded.",
      inputSchema: {
        path: z.string().describe("Absolute path to the repository root."),
        name: z.string().optional().describe("Optional name (defaults to the directory name)."),
        force: z.boolean().optional().describe("Re-embed all files, ignoring the cache."),
      },
    },
    async ({ path: repoPath, name, force }) => {
      const r = await seekr.indexRepo(repoPath, { name, force });
      return {
        content: [
          {
            type: "text",
            text:
              `Indexed ${r.repo.name}: ${r.chunks} chunks from ${r.filesChanged} changed file(s); ` +
              `${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped.`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "codeseekr_reindex",
    {
      title: "Re-index all repositories",
      description: "Incrementally re-index every registered repository to pick up changes.",
      inputSchema: {
        force: z.boolean().optional().describe("Re-embed everything."),
      },
    },
    async ({ force }) => {
      const results = await seekr.reindexAll({ force });
      if (results.length === 0) {
        return { content: [{ type: "text", text: "No repositories registered." }] };
      }
      const lines = results.map(
        (r) => `• ${r.repo.name}: ${r.chunks} chunks, ${r.filesChanged} changed, ${r.filesDeleted} pruned`,
      );
      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  );

  server.registerTool(
    "codeseekr_list_repos",
    {
      title: "List repositories",
      description: "List the repositories currently registered in the index.",
      inputSchema: {},
    },
    async () => {
      const repos = seekr.listRepos();
      const text = repos.length
        ? repos.map((r) => `${r.name}\t${r.path}`).join("\n")
        : "No repositories registered. Use codeseekr_index to add one.";
      return { content: [{ type: "text", text }] };
    },
  );

  server.registerTool(
    "codeseekr_status",
    {
      title: "Index status",
      description: "Report index statistics: repo/file/chunk counts and embedding model.",
      inputSchema: {},
    },
    async () => {
      const s = seekr.stats();
      const text =
        `Repositories: ${s.repos}\nFiles: ${s.files}\nChunks: ${s.chunks}\n` +
        `Embedding: ${s.model ?? "(none)"}${s.dims ? ` (${s.dims}-dim)` : ""}\n` +
        `Data dir: ${seekr.config.dataDir}`;
      return { content: [{ type: "text", text }] };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("codeseekr MCP server running on stdio\n");
}

function formatResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `No results for "${query}".`;
  return results
    .map((r, i) => {
      const head = `${i + 1}. ${r.repoName}/${r.relPath}:${r.startLine}-${r.endLine}` +
        (r.symbol ? ` — ${r.symbol}` : "") +
        ` [${r.language} ${r.kind}] (score ${r.score.toFixed(4)})`;
      return `${head}\n${fence(r.content, r.language)}`;
    })
    .join("\n\n");
}

function fence(content: string, language: string): string {
  return "```" + language + "\n" + content + "\n```";
}

main().catch((err) => {
  process.stderr.write(`codeseekr MCP fatal: ${(err as Error).stack ?? err}\n`);
  process.exit(1);
});
