import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
/** `codeseekr_reindex` — incrementally re-index every registered repository. */
export declare function registerReindex(server: McpServer, seekr: Codeseekr): void;
