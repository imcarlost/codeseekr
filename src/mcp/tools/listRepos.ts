import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Codeseekr } from "../../index.js";

/** `codeseekr_list_repos` — list the repositories registered in the index. */
export function registerListRepos(server: McpServer, seekr: Codeseekr): void {
  server.registerTool(
    "codeseekr_list_repos",
    {
      title: "List repositories",
      description: "List the repositories currently registered in the index.",
      inputSchema: {},
    },
    async () => {
      const repos = seekr.listRepos();
      const text = repos.length
        ? repos.map((r) => `${r.name}\t${r.path}`).join("\n")
        : "No repositories registered. Use codeseekr_index to add one.";
      return { content: [{ type: "text", text }] };
    },
  );
}
