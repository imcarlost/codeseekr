import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
/** `codeseekr_setup` — provision the Python env and warm up the embedding model. */
export declare function registerSetup(server: McpServer, seekr: Codeseekr): void;
