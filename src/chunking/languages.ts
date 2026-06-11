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

const JS_TS_DEFS = new Set([
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "arrow_function",
  "method_definition",
  "class_declaration",
  "abstract_class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
  "module", // namespace X {}
]);

const SPECS: Record<string, LangSpec> = {
  typescript: { name: "typescript", grammar: "tree-sitter-typescript", defTypes: JS_TS_DEFS },
  tsx: { name: "tsx", grammar: "tree-sitter-tsx", defTypes: JS_TS_DEFS },
  javascript: { name: "javascript", grammar: "tree-sitter-javascript", defTypes: JS_TS_DEFS },
  python: {
    name: "python",
    grammar: "tree-sitter-python",
    defTypes: new Set(["function_definition", "class_definition", "decorated_definition"]),
  },
  go: {
    name: "go",
    grammar: "tree-sitter-go",
    defTypes: new Set([
      "function_declaration",
      "method_declaration",
      "type_declaration",
    ]),
  },
  rust: {
    name: "rust",
    grammar: "tree-sitter-rust",
    defTypes: new Set([
      "function_item",
      "impl_item",
      "struct_item",
      "enum_item",
      "trait_item",
      "mod_item",
      "macro_definition",
    ]),
  },
  java: {
    name: "java",
    grammar: "tree-sitter-java",
    defTypes: new Set([
      "class_declaration",
      "interface_declaration",
      "enum_declaration",
      "record_declaration",
      "method_declaration",
      "constructor_declaration",
    ]),
  },
  kotlin: {
    name: "kotlin",
    grammar: "tree-sitter-kotlin",
    defTypes: new Set(["class_declaration", "function_declaration", "object_declaration"]),
  },
  ruby: {
    name: "ruby",
    grammar: "tree-sitter-ruby",
    defTypes: new Set(["method", "class", "module", "singleton_method"]),
  },
  c: {
    name: "c",
    grammar: "tree-sitter-c",
    defTypes: new Set(["function_definition", "struct_specifier", "enum_specifier"]),
  },
  cpp: {
    name: "cpp",
    grammar: "tree-sitter-cpp",
    defTypes: new Set([
      "function_definition",
      "class_specifier",
      "struct_specifier",
      "enum_specifier",
      "namespace_definition",
    ]),
  },
  csharp: {
    name: "csharp",
    grammar: "tree-sitter-c_sharp",
    defTypes: new Set([
      "class_declaration",
      "interface_declaration",
      "struct_declaration",
      "enum_declaration",
      "method_declaration",
      "constructor_declaration",
      "record_declaration",
    ]),
  },
  php: {
    name: "php",
    grammar: "tree-sitter-php",
    defTypes: new Set([
      "function_definition",
      "method_declaration",
      "class_declaration",
      "interface_declaration",
      "trait_declaration",
    ]),
  },
  scala: {
    name: "scala",
    grammar: "tree-sitter-scala",
    defTypes: new Set([
      "function_definition",
      "class_definition",
      "object_definition",
      "trait_definition",
    ]),
  },
  swift: {
    name: "swift",
    grammar: "tree-sitter-swift",
    defTypes: new Set([
      "function_declaration",
      "class_declaration",
      "protocol_declaration",
      "property_declaration",
    ]),
  },
};

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".rb": "ruby",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".cs": "csharp",
  ".php": "php",
  ".scala": "scala",
  ".sc": "scala",
  ".swift": "swift",
};

/** Extra extensions we index with line-window fallback (no grammar). */
const PLAINTEXT_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".rst",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".sql",
  ".sh",
  ".bash",
  ".html",
  ".css",
  ".scss",
]);

export function specForExt(ext: string): LangSpec | undefined {
  const lang = EXT_TO_LANG[ext.toLowerCase()];
  return lang ? SPECS[lang] : undefined;
}

/** Plain-language tag for files we index without a grammar. */
export function plaintextLang(ext: string): string | undefined {
  const e = ext.toLowerCase();
  if (PLAINTEXT_EXTS.has(e)) return e.replace(/^\./, "") || "text";
  return undefined;
}

/** True if we index this extension at all (grammar or plaintext). */
export function isIndexableExt(ext: string): boolean {
  return Boolean(specForExt(ext) || plaintextLang(ext));
}
