import type { Chunk } from "../types.js";
export interface ChunkOptions {
    maxChars: number;
    minChars: number;
}
/**
 * Split a source file into semantic chunks. Uses tree-sitter to chunk along
 * definition boundaries (functions/classes/...); falls back to line windows
 * for unsupported languages, parse failures, and gaps between definitions.
 */
export declare function chunkFile(absPath: string, relPath: string, source: string, opts: ChunkOptions): Promise<Chunk[]>;
