import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
import { formatResults } from "../format.js";
import { requireSetup, requireIndex } from "./guards.js";

/** `codeseekr_search` — hybrid semantic + keyword search across indexed repos. */
export function registerSearch(server: McpServer, seekr: Codeseekr): void {
  server.registerTool(
    "codeseekr_search",
    {
      title: "Search code",
      description:
        "Semantic + keyword (hybrid) search across indexed repositories. Returns ranked hits: the top ones include full source, the rest a short preview, each tagged with repo/file:line, symbol, and an id. The returned code is usually enough to answer — cite the file:line directly and do NOT re-read the file or grep afterward unless you need surrounding context. Ask natural-language questions ('where do we validate JWTs?'). Pass full=true (or codeseekr_get_chunk with an id) to expand previews.",
      inputSchema: {
        query: z.string().describe("Natural-language question or keywords."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 5)."),
        full: z
          .boolean()
          .optional()
          .describe("Return every hit's full source instead of previewing lower-ranked ones."),
        repos: z
          .array(z.string())
          .optional()
          .describe("Restrict to these repo names; omit to search all."),
      },
    },
    async ({ query, limit, full, repos }) => {
      // Guard: search embeds the query, then ranks against indexed chunks.
      const notReady = requireSetup(seekr);
      if (notReady) return notReady;
      const notIndexed = requireIndex(seekr);
      if (notIndexed) return notIndexed;

      const results = await seekr.search(query, { limit: limit ?? 5, repos });
      const text = formatResults(query, results, full ? { fullCount: results.length } : {});
      return { content: [{ type: "text", text }] };
    },
  );
}
