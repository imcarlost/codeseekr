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
  /**
   * AST node types that represent a call / instantiation site. Used by the
   * structural pass to record call_edges. Unknown/absent types simply yield no
   * edges (fail-soft), so an incomplete set never breaks indexing.
   */
  callTypes: Set<string>;
  /**
   * Callee leaf names to NEVER record as call edges. Name-global resolution
   * makes edges for ubiquitous language-level functions confidently wrong:
   * Kotlin's scope functions (`apply`, `let`, `run`, ...) appear at nearly
   * every call site and resolve to whatever unrelated symbol happens to share
   * the name (e.g. a Gradle plugin's `apply`). Dropping them loses a few real
   * edges (Plugin.apply) but removes a whole class of false ones — confidently
   * wrong edges are worse than none.
   */
  edgeStoplist?: Set<string>;
  /**
   * defTypes that can never be a call target. Call-edge resolution skips
   * these. Omit rather than guess: an absent entry preserves today's
   * behavior, so this is additive per language.
   *
   * A denylist, not an allowlist. An allowlist would silently drop every edge
   * for any grammar whose kind names nobody enumerated; under a denylist an
   * unknown kind stays callable, so adding a language can only ever be neutral.
   *
   * Why it matters: `resolveCallee`'s repo-unique rule accepts any name match,
   * so on a Swift repo 333 Swinject `register(...)` calls bound to
   * `static let register = "Soy nuevo"` — a UI string, indexed as a
   * `property_declaration`. 15.5% of that repo's edges pointed at symbols that
   * cannot be called. The risk is driven by naming convention, not by the
   * kinds themselves: TypeScript declares non-callable defTypes too, but its
   * type names are PascalCase and never collide with called functions, so the
   * filter there costs nothing.
   *
   * Kinds deliberately left OUT because call-vs-construct is genuinely
   * ambiguous for them: `enum_declaration` everywhere, Kotlin
   * `object_declaration`, Scala `object_definition`, Go `type_declaration`
   * (callable as a conversion), C++ `class_specifier`/`struct_specifier`
   * (constructors).
   */
  nonCallableDefTypes?: Set<string>;
  /**
   * defTypes that are real declarations at file/type scope but are plain locals
   * inside a function body, paired with the scopes that make them so. Inside one
   * of `scopes`, a `types` node takes no `symbols` row and does not extend the
   * name path, so it is transparent to both the symbol table and call-edge
   * attribution.
   *
   * Why it matters: Swift's `property_declaration` covers `let decoder =
   * JSONDecoder()` written inside a method just as much as a stored property on
   * a type. Indexed as a symbol, that one-line local becomes the recorded caller
   * for every call in its initializer — `CodableHelper.decode.decoder` instead
   * of `CodableHelper.decode`. On iOS-mach that is 33,900 edges, 20.5% of all
   * attributed ones, where `getCallersOf` hands traversal a local variable
   * rather than the function that actually calls.
   *
   * Kotlin needs no entry: it does not index properties at all, which is why the
   * same defect never appeared there (see `nonCallableDefTypes` above, which
   * documents the other half of that same difference).
   */
  localInside?: { types: Set<string>; scopes: Set<string> };
}

/** Kotlin scope functions + ubiquitous stdlib inline functions. */
const KOTLIN_EDGE_STOPLIST = new Set([
  "apply",
  "let",
  "run",
  "also",
  "with",
  "takeIf",
  "takeUnless",
  "use",
  "lazy",
  "repeat",
  "runCatching",
  "synchronized",
]);

/** Swift's closure-taking stdlib scoping utilities (nearest scope-function analogue). */
const SWIFT_EDGE_STOPLIST = new Set([
  "withExtendedLifetime",
  "autoreleasepool",
]);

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

const JS_TS_CALLS = new Set(["call_expression", "new_expression"]);

/** Types and namespaces: never the target of a call or a `new`. */
const JS_TS_NON_CALLABLE = new Set([
  "interface_declaration",
  "type_alias_declaration",
  "module", // namespace X {}
]);

const SPECS: Record<string, LangSpec> = {
  typescript: {
    name: "typescript",
    grammar: "tree-sitter-typescript",
    defTypes: JS_TS_DEFS,
    callTypes: JS_TS_CALLS,
    nonCallableDefTypes: JS_TS_NON_CALLABLE,
  },
  tsx: {
    name: "tsx",
    grammar: "tree-sitter-tsx",
    defTypes: JS_TS_DEFS,
    callTypes: JS_TS_CALLS,
    nonCallableDefTypes: JS_TS_NON_CALLABLE,
  },
  javascript: {
    name: "javascript",
    grammar: "tree-sitter-javascript",
    defTypes: JS_TS_DEFS,
    callTypes: JS_TS_CALLS,
    nonCallableDefTypes: JS_TS_NON_CALLABLE,
  },
  python: {
    name: "python",
    grammar: "tree-sitter-python",
    defTypes: new Set(["function_definition", "class_definition", "decorated_definition"]),
    callTypes: new Set(["call"]),
  },
  go: {
    name: "go",
    grammar: "tree-sitter-go",
    defTypes: new Set([
      "function_declaration",
      "method_declaration",
      "type_declaration",
    ]),
    callTypes: new Set(["call_expression"]),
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
    callTypes: new Set(["call_expression", "macro_invocation"]),
    // `struct_item`/`enum_item` stay callable: tuple structs and enum variants
    // are constructed with call syntax.
    nonCallableDefTypes: new Set(["mod_item", "trait_item", "impl_item"]),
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
    callTypes: new Set(["method_invocation", "object_creation_expression"]),
    nonCallableDefTypes: new Set(["interface_declaration"]),
  },
  kotlin: {
    name: "kotlin",
    grammar: "tree-sitter-kotlin",
    defTypes: new Set(["class_declaration", "function_declaration", "object_declaration"]),
    callTypes: new Set(["call_expression"]),
    edgeStoplist: KOTLIN_EDGE_STOPLIST,
  },
  ruby: {
    name: "ruby",
    grammar: "tree-sitter-ruby",
    defTypes: new Set(["method", "class", "module", "singleton_method"]),
    callTypes: new Set(["call"]),
    nonCallableDefTypes: new Set(["module"]),
  },
  c: {
    name: "c",
    grammar: "tree-sitter-c",
    defTypes: new Set(["function_definition", "struct_specifier", "enum_specifier"]),
    callTypes: new Set(["call_expression"]),
    // C has no constructors, so unlike C++ a struct/enum name is never a callee.
    nonCallableDefTypes: new Set(["struct_specifier", "enum_specifier"]),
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
    callTypes: new Set(["call_expression"]),
    // Only the namespace: a C++ class/struct name IS a call target via its
    // constructor.
    nonCallableDefTypes: new Set(["namespace_definition"]),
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
    callTypes: new Set(["invocation_expression", "object_creation_expression"]),
    nonCallableDefTypes: new Set(["interface_declaration"]),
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
    // The php grammar has no method_call_expression; member/scoped calls are
    // separate node types.
    callTypes: new Set([
      "function_call_expression",
      "member_call_expression",
      "scoped_call_expression",
      "object_creation_expression",
    ]),
    nonCallableDefTypes: new Set(["interface_declaration", "trait_declaration"]),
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
    callTypes: new Set(["call_expression"]),
    // `object_definition` stays callable: a Scala companion object with an
    // `apply` is invoked by its own name.
    nonCallableDefTypes: new Set(["trait_definition"]),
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
    callTypes: new Set(["call_expression"]),
    edgeStoplist: SWIFT_EDGE_STOPLIST,
    // The case this whole field exists for: Swift indexes properties, so every
    // `static let register`/`padding`/`completion` competes with a real method
    // of the same name. Kotlin indexes no properties at all, which is the only
    // reason the same bug never showed up there.
    nonCallableDefTypes: new Set(["property_declaration", "protocol_declaration"]),
    // A `let`/`var` written inside a method is a local, not a member. Without
    // this it would out-scope the method and absorb its call edges.
    localInside: {
      types: new Set(["property_declaration"]),
      scopes: new Set(["function_declaration"]),
    },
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
  // Contract sources: line-window chunked like any other plaintext file for
  // search, but ALSO structurally scanned for typed edges — see
  // chunking/contracts.ts and indexer.ts's contract-extraction step.
  ".proto",
  ".graphql",
  ".gql",
]);

/**
 * False only when the symbol's own language declares this defType unable to be
 * a call target (`nonCallableDefTypes`). Strictly a denylist: an unrecognized
 * language or an unlisted kind stays callable, so a new grammar can never
 * silently lose edges.
 *
 * Keyed on the symbol's stored `language` rather than the calling file's,
 * because a repo is routinely mixed (Kotlin calling into Java) and it is the
 * candidate's grammar that decides whether its kind is callable.
 */
export function isCallableDefType(language: string, kind: string): boolean {
  return !SPECS[language]?.nonCallableDefTypes?.has(kind);
}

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
