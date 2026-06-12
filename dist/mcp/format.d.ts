import type { SearchResult } from "../index.js";
export interface FormatOptions {
    /** How many top hits to render with their full source body. Rest get a preview. */
    fullCount?: number;
    /** Lines of preview shown for non-full hits. */
    snippetLines?: number;
}
/**
 * Render search hits compactly for the agent's context: the top `fullCount`
 * hits carry their full chunk (an AST chunk is usually the whole answer, so no
 * follow-up file read is needed); the rest are previewed to a few lines with an
 * `id` the caller can expand via `codeseekr_get_chunk`. This keeps a search's
 * token cost roughly flat instead of dumping every full chunk.
 */
export declare function formatResults(query: string, results: SearchResult[], opts?: FormatOptions): string;
/** Wrap content in a language-tagged Markdown code fence. */
export declare function fence(content: string, language: string): string;
