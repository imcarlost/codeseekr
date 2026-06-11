#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Codeseekr } from "../index.js";
import { registerTools } from "./tools/index.js";
/**
 * MCP server exposing Codeseekr to AI coding agents. Tools mirror the CLI:
 * search, index, reindex, list repos, and status (see `./tools/`). Designed to
 * run over stdio (e.g. launched by Claude Code). All logging goes to stderr so
 * stdout stays a clean JSON-RPC channel.
 */
export function createServer(seekr = new Codeseekr()) {
    const server = new McpServer({ name: "codeseekr", version: "1.2.0" });
    registerTools(server, seekr);
    return server;
}
async function main() {
    const server = createServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write("codeseekr MCP server running on stdio\n");
}
// Only start the stdio server when run as the entry point, so the module can be
// imported (e.g. by tests) without spawning a server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        process.stderr.write(`codeseekr MCP fatal: ${err.stack ?? err}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=server.js.map