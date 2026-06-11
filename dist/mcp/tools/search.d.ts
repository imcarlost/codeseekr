import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
/** `codeseekr_search` — hybrid semantic + keyword search across indexed repos. */
export declare function registerSearch(server: McpServer, seekr: Codeseekr): void;
