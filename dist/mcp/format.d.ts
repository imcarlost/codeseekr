import type { SearchResult } from "../index.js";
/** Render search hits as a human-readable, fenced list for the MCP text channel. */
export declare function formatResults(query: string, results: SearchResult[]): string;
/** Wrap content in a language-tagged Markdown code fence. */
export declare function fence(content: string, language: string): string;
