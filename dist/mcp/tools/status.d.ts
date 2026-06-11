import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
/** `codeseekr_status` — report index statistics and the active embedding model. */
export declare function registerStatus(server: McpServer, seekr: Codeseekr): void;
