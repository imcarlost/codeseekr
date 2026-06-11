/** `codeseekr_status` — report index statistics and the active embedding model. */
export function registerStatus(server, seekr) {
    server.registerTool("codeseekr_status", {
        title: "Index status",
        description: "Report index statistics: repo/file/chunk counts and embedding model.",
        inputSchema: {},
    }, async () => {
        const s = seekr.stats();
        const text = `Repositories: ${s.repos}\nFiles: ${s.files}\nChunks: ${s.chunks}\n` +
            `Embedding: ${s.model ?? "(none)"}${s.dims ? ` (${s.dims}-dim)` : ""}\n` +
            `Data dir: ${seekr.config.dataDir}`;
        return { content: [{ type: "text", text }] };
    });
}
//# sourceMappingURL=status.js.map