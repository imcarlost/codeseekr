/**
 * Language registry: maps file extensions to a tree-sitter grammar (shipped as
 * wasm by `tree-sitter-wasms`) and the AST node types that make good chunk
 * boundaries. Adding a language is just adding an entry here.
 */
export interface LangSpec {
    /** Human name / stored language tag. */
    name: string;
    /** Grammar file basename under tree-sitter-wasms/out (without extension). */
    grammar: string;
    /** AST node types that delimit a semantic unit (function, class, ...). */
    defTypes: Set<string>;
}
export declare function specForExt(ext: string): LangSpec | undefined;
/** Plain-language tag for files we index without a grammar. */
export declare function plaintextLang(ext: string): string | undefined;
/** True if we index this extension at all (grammar or plaintext). */
export declare function isIndexableExt(ext: string): boolean;
