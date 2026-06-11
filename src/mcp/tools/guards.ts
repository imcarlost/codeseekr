import type { Codeseekr } from "../../index.js";

/** Shape of an early-return error from an MCP tool. */
export interface ToolError {
  // Index signature so this satisfies the MCP SDK's structured-result type.
  [x: string]: unknown;
  content: { type: "text"; text: string }[];
  isError: true;
}

const error = (text: string): ToolError => ({ content: [{ type: "text", text }], isError: true });

/**
 * Ensure the embedding runtime has been set up before any work that needs to
 * embed text (indexing and search). Returns an actionable error pointing the
 * agent at `codeseekr_setup`, or null when the runtime is ready.
 *
 * This deliberately does *not* auto-provision: setup downloads multi-GB model
 * weights and can take minutes, so it must be an explicit, observable step
 * rather than something that silently happens inside an `index` or `search` call.
 */
export function requireSetup(seekr: Codeseekr): ToolError | null {
  if (seekr.runtimeReady()) return null;
  return error(
    "codeseekr is not set up yet — the MLX embedding runtime is not provisioned. " +
      "Run the `codeseekr_setup` tool first; it installs the Python environment and warms up the " +
      "embedding model (one-time, can take a few minutes). Then retry this call.",
  );
}

/**
 * Ensure at least one repository has been indexed before searching. Returns an
 * actionable error pointing the agent at `codeseekr_index`, or null when there
 * is something to search.
 */
export function requireIndex(seekr: Codeseekr): ToolError | null {
  if (seekr.isIndexed()) return null;
  return error(
    "Nothing has been indexed yet, so there is nothing to search. " +
      "Run the `codeseekr_index` tool on a repository path first, then retry your search.",
  );
}
