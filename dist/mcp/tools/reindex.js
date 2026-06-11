import { z } from "zod";
import { requireSetup } from "./guards.js";
/** `codeseekr_reindex` — incrementally re-index every registered repository. */
export function registerReindex(server, seekr) {
    server.registerTool("codeseekr_reindex", {
        title: "Re-index all repositories",
        description: "Incrementally re-index every registered repository to pick up changes.",
        inputSchema: {
            force: z.boolean().optional().describe("Re-embed everything."),
        },
    }, async ({ force }) => {
        // Guard: re-indexing re-embeds files, so the runtime must be set up first.
        const notReady = requireSetup(seekr);
        if (notReady)
            return notReady;
        const results = await seekr.reindexAll({ force });
        if (results.length === 0) {
            return { content: [{ type: "text", text: "No repositories registered." }] };
        }
        const lines = results.map((r) => `• ${r.repo.name}: ${r.chunks} chunks, ${r.filesChanged} changed, ${r.filesDeleted} pruned`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
    });
}
//# sourceMappingURL=reindex.js.map