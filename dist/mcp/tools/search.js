import { z } from "zod";
import { formatResults } from "../format.js";
import { requireSetup, requireIndex } from "./guards.js";
/** `codeseekr_search` — hybrid semantic + keyword search across indexed repos. */
export function registerSearch(server, seekr) {
    server.registerTool("codeseekr_search", {
        title: "Search code",
        description: "Semantic + keyword (hybrid) search across indexed repositories. Returns code chunks with repo, file path, line range, and symbol. Use natural-language questions ('where do we validate JWTs?') or identifiers.",
        inputSchema: {
            query: z.string().describe("Natural-language question or keywords."),
            limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)."),
            repos: z
                .array(z.string())
                .optional()
                .describe("Restrict to these repo names; omit to search all."),
        },
    }, async ({ query, limit, repos }) => {
        // Guard: search embeds the query, then ranks against indexed chunks.
        const notReady = requireSetup(seekr);
        if (notReady)
            return notReady;
        const notIndexed = requireIndex(seekr);
        if (notIndexed)
            return notIndexed;
        const results = await seekr.search(query, { limit: limit ?? 10, repos });
        return { content: [{ type: "text", text: formatResults(query, results) }] };
    });
}
//# sourceMappingURL=search.js.map