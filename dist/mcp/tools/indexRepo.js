import { z } from "zod";
import { requireSetup } from "./guards.js";
/** `codeseekr_index` — index or incrementally re-index a repository by path. */
export function registerIndexRepo(server, seekr) {
    server.registerTool("codeseekr_index", {
        title: "Index a repository",
        description: "Index or incrementally re-index a repository at the given path so it becomes searchable. " +
            "Requires `codeseekr_setup` to have been run first. Safe to call repeatedly; only changed " +
            "files are re-embedded. Streams progress while it works.",
        inputSchema: {
            path: z.string().describe("Absolute path to the repository root."),
            name: z.string().optional().describe("Optional name (defaults to the directory name)."),
            force: z.boolean().optional().describe("Re-embed all files, ignoring the cache."),
        },
    }, async ({ path: repoPath, name, force }, extra) => {
        // Guard: indexing embeds text, so the runtime must be set up first.
        const notReady = requireSetup(seekr);
        if (notReady)
            return notReady;
        // Stream indexing progress back to the client as MCP progress notifications.
        const token = extra?._meta?.progressToken;
        const onProgress = token === undefined
            ? undefined
            : (p) => {
                const message = p.phase === "scan"
                    ? `Scanning ${p.repo}: ${p.filesTotal} changed file(s) to embed…`
                    : p.phase === "embed"
                        ? `Embedding ${p.repo}: ${p.filesDone}/${p.filesTotal} files, ${p.chunks} chunks` +
                            (p.currentFile ? ` — ${p.currentFile}` : "")
                        : `Finished ${p.repo}: ${p.chunks} chunks from ${p.filesDone} file(s).`;
                extra
                    .sendNotification({
                    method: "notifications/progress",
                    // total can be 0 when nothing changed; keep it ≥1 so clients render a bar.
                    params: { progressToken: token, progress: p.filesDone, total: p.filesTotal || 1, message },
                })
                    .catch(() => { });
            };
        const r = await seekr.indexRepo(repoPath, { name, force, onProgress });
        return {
            content: [
                {
                    type: "text",
                    text: `Indexed ${r.repo.name}: ${r.chunks} chunks from ${r.filesChanged} changed file(s); ` +
                        `${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped.`,
                },
            ],
        };
    });
}
//# sourceMappingURL=indexRepo.js.map