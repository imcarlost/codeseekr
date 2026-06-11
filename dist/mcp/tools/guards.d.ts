import type { Codeseekr } from "../../index.js";
/** Shape of an early-return error from an MCP tool. */
export interface ToolError {
    [x: string]: unknown;
    content: {
        type: "text";
        text: string;
    }[];
    isError: true;
}
/**
 * Ensure the embedding runtime has been set up before any work that needs to
 * embed text (indexing and search). Returns an actionable error pointing the
 * agent at `codeseekr_setup`, or null when the runtime is ready.
 *
 * This deliberately does *not* auto-provision: setup downloads multi-GB model
 * weights and can take minutes, so it must be an explicit, observable step
 * rather than something that silently happens inside an `index` or `search` call.
 */
export declare function requireSetup(seekr: Codeseekr): ToolError | null;
/**
 * Ensure at least one repository has been indexed before searching. Returns an
 * actionable error pointing the agent at `codeseekr_index`, or null when there
 * is something to search.
 */
export declare function requireIndex(seekr: Codeseekr): ToolError | null;
