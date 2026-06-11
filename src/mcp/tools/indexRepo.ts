import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";

/** `codeseekr_index` — index or incrementally re-index a repository by path. */
export function registerIndexRepo(server: McpServer, seekr: Codeseekr): void {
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
}
