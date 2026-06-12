import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
import { fence } from "../format.js";
import { requireIndex } from "./guards.js";

/** `codeseekr_get_chunk` — expand previewed search hits to their full source. */
export function registerGetChunk(server: McpServer, seekr: Codeseekr): void {
  server.registerTool(
    "codeseekr_get_chunk",
    {
      title: "Get full chunk",
      description:
        "Return the full source of one or more chunks by their `id` (the ids shown in codeseekr_search results). Use this to expand a previewed hit instead of re-reading the file.",
      inputSchema: {
        ids: z.array(z.number().int()).min(1).describe("Chunk ids from search results."),
      },
    },
    async ({ ids }) => {
      const notIndexed = requireIndex(seekr);
      if (notIndexed) return notIndexed;

      const chunks = seekr.getChunks(ids);
      if (chunks.length === 0) {
        return { content: [{ type: "text", text: `No chunks found for ids: ${ids.join(", ")}.` }] };
      }
      const text = chunks
        .map(
          (c) =>
            `${c.repoName}/${c.relPath}:${c.startLine}-${c.endLine}` +
            (c.symbol ? ` — ${c.symbol}` : "") +
            ` [${c.language} ${c.kind}] (id ${c.id})\n${fence(c.content, c.language)}`,
        )
        .join("\n\n");
      return { content: [{ type: "text", text }] };
    },
  );
}
