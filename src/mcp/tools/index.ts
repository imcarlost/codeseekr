import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";
import { registerSearch } from "./search.js";
import { registerGetChunk } from "./getChunk.js";
import { registerIndexRepo } from "./indexRepo.js";
import { registerReindex } from "./reindex.js";
import { registerListRepos } from "./listRepos.js";
import { registerStatus } from "./status.js";
import { registerSetup } from "./setup.js";

/** Register every codeseekr tool on the given MCP server. */
export function registerTools(server: McpServer, seekr: Codeseekr): void {
  registerSetup(server, seekr);
  registerSearch(server, seekr);
  registerGetChunk(server, seekr);
  registerIndexRepo(server, seekr);
  registerReindex(server, seekr);
  registerListRepos(server, seekr);
  registerStatus(server, seekr);
}
