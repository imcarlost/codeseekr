import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
/** Register every codeseekr tool on the given MCP server. */
export declare function registerTools(server: McpServer, seekr: Codeseekr): void;
