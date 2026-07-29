import path from "node:path";
import v8 from "node:v8";
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";
import { specForExt, plaintextLang, type LangSpec } from "./languages.js";
import { extractContractEdges } from "./contracts.js";
import type { Chunk, ChunkResult, SymbolDef, CallSite } from "../types.js";

const require = createRequire(import.meta.url);

/** Lazily-initialized, cached parsers keyed by grammar name. */
class ParserPool {
  private initialized = false;
  private cache = new Map<string, Parser.Language | null>();

  private async init(): Promise<void> {
    if (this.initialized) return;
    // Belt-and-suspenders: pin tree-sitter grammar wasm to Liftoff to avoid the
    // optimizing-compiler (Turboshaft) tier-up that OOMs the compiler Zone on
    // their multi-MB parse tables. The real fix is the --liftoff-only re-exec in
    // bootstrap.ts: V8 latches wasm tier-up config at engine init, so this
    // runtime call is too late on its own and is kept only as a harmless guard.
    v8.setFlagsFromString("--liftoff-only");
    const wasmPath = require.resolve("web-tree-sitter/tree-sitter.wasm");
    await Parser.init({
      locateFile: (name: string) => (name.endsWith(".wasm") ? wasmPath : name),
    });
    this.initialized = true;
  }

  /** Resolve and cache a grammar, returning null if it can't be loaded. */
  async language(grammar: string): Promise<Parser.Language | null> {
    await this.init();
    if (this.cache.has(grammar)) return this.cache.get(grammar)!;
    let lang: Parser.Language | null = null;
    try {
      const wasm = require.resolve(`tree-sitter-wasms/out/${grammar}.wasm`);
      lang = await Parser.Language.load(wasm);
    } catch {
      lang = null; // Grammar unavailable — caller falls back to line chunking.
    }
    this.cache.set(grammar, lang);
    return lang;
  }
}

const pool = new ParserPool();

export interface ChunkOptions {
  maxChars: number;
  minChars: number;
}

// Abort a tree-sitter parse that exceeds this budget. Complex grammars (e.g.
// Swift on SwiftUI ViewBuilder bodies) can enter exponential backtracking on
// certain syntax patterns; the timeout causes parse() to return null and we
// fall through to line-window chunking instead.
const PARSE_TIMEOUT_MICROS = 5_000_000; // 5 s

/** Max chars kept for a captured symbol signature. */
const SIGNATURE_MAX = 200;

const EMPTY_STRUCTURE = { symbols: [] as SymbolDef[], callEdges: [] as CallSite[] };

/**
 * Def-type nodes whose inner definition is itself a defType carrying the same
 * name (python `decorated_definition` wraps `function_definition`/
 * `class_definition`). The wrapper defers its symbol row to the inner def so
 * the name isn't recorded twice. Go's `type_declaration` is NOT here: its
 * inner `type_spec` is not a defType, so the wrapper must record the symbol.
 */
const TRANSPARENT_WRAPPERS = new Set(["decorated_definition"]);

/**
 * Split a source file into semantic chunks AND extract its structural index
 * (symbol definitions + call edges) in a single tree-sitter pass. Falls back to
 * line windows for unsupported languages and parse failures (no structure).
 */
export async function chunkFile(
  absPath: string,
  relPath: string,
  source: string,
  opts: ChunkOptions,
): Promise<ChunkResult> {
  const ext = path.extname(absPath);
  const spec = specForExt(ext);

  if (spec) {
    const lang = await pool.language(spec.grammar);
    if (lang) {
      try {
        return astChunks(source, relPath, absPath, spec, lang, opts);
      } catch {
        // Fall through to line chunking on any parser error or timeout.
      }
    }
  }

  const langTag = spec?.name ?? plaintextLang(ext) ?? "text";
  // Contract sources (.proto/.graphql/OpenAPI yaml|json) have no tree-sitter
  // grammar, so they always land here — extraction runs alongside the
  // ordinary line-window chunking, never instead of it (the file stays
  // searchable either way).
  const contractEdges = await extractContractEdges(ext, source);
  return {
    chunks: lineChunks(source, relPath, absPath, langTag, 0, countLines(source), opts),
    ...EMPTY_STRUCTURE,
    ...(contractEdges.length > 0 ? { contractEdges } : {}),
  };
}

function astChunks(
  source: string,
  relPath: string,
  absPath: string,
  spec: LangSpec,
  lang: Parser.Language,
  opts: ChunkOptions,
): ChunkResult {
  const parser = new Parser();
  parser.setLanguage(lang);
  parser.setTimeoutMicros(PARSE_TIMEOUT_MICROS);
  // parse() returns null when the timeout is exceeded (tree-sitter C API
  // behaviour, not reflected in the TypeScript declaration).
  const tree = parser.parse(source) as unknown as Parser.Tree | null;
  if (!tree) {
    parser.delete();
    throw new Error(`tree-sitter parse timed out on ${relPath}`);
  }
  const chunks: Chunk[] = [];
  const symbols: SymbolDef[] = [];
  const callEdges: CallSite[] = [];
  const covered: Array<[number, number]> = []; // 0-based [startRow, endRow] inclusive

  // One pass: record symbols for every named definition and edges for every
  // call site, while emitting chunks. `chunkEmitted` tracks whether we're
  // already inside an emitted chunk, so extraction continues into subtrees
  // (nested defs, calls inside small classes) without emitting duplicate chunks
  // — the old visit pruned at emitted chunks and lost all of that.
  const visit = (
    node: Parser.SyntaxNode,
    namePath: string[],
    chunkEmitted: boolean,
    inLocalScope: boolean,
  ): void => {
    for (const child of node.namedChildren) {
      if (spec.defTypes.has(child.type)) {
        // A declaration that is only a declaration at type/file scope: inside a
        // function body it is a local, so it stays nameless and is therefore
        // transparent to both the symbol table and edge attribution (an unnamed
        // def leaves symbolPath === namePath and pushes no row, below).
        const isLocal = inLocalScope && (spec.localInside?.types.has(child.type) ?? false);
        const name = isLocal ? undefined : nodeName(child);
        const symbolPath = name ? [...namePath, name] : namePath;
        // Entering a function body makes the declarations under it local.
        const childLocalScope = inLocalScope || (spec.localInside?.scopes.has(child.type) ?? false);
        // A transparent wrapper's inner definition is ALSO a defType and would
        // otherwise record the same name twice (fibonacci.fibonacci): the
        // wrapper keeps the name for its chunk but defers the symbol row to the
        // inner def and recurses with the unextended path.
        const wrapper = TRANSPARENT_WRAPPERS.has(child.type);
        const recursePath = wrapper ? namePath : symbolPath;
        if (name && !wrapper) {
          symbols.push({
            relPath,
            name,
            namePath: symbolPath.join("."),
            kind: child.type,
            language: spec.name,
            startLine: child.startPosition.row + 1,
            endLine: child.endPosition.row + 1,
            signature: signatureOf(child),
          });
        }
        const len = child.endIndex - child.startIndex;
        if (!chunkEmitted && len <= opts.maxChars) {
          // Pull a contiguous doc comment immediately above the def into the
          // chunk. Detached, it becomes a symbol-less gap chunk carrying all
          // the natural-language signal ("RouterGroup is used internally…")
          // while the def chunk keeps only bare declarations — BM25 and the
          // embedding then rank the comment above the definition it documents.
          const doc = leadingDocComment(child);
          // Only attach when doc + def still fit in one chunk — otherwise the
          // comment stays a gap chunk rather than bloating the embedding.
          const usableDoc = doc !== null && doc.text.length + 1 + len <= opts.maxChars ? doc : null;
          const startRow = usableDoc?.startPosition.row ?? child.startPosition.row;
          const content = usableDoc ? `${usableDoc.text}\n${child.text}` : child.text;
          pushChunk(
            chunks,
            {
              relPath,
              absPath,
              language: spec.name,
              startLine: startRow + 1,
              endLine: child.endPosition.row + 1,
              symbol: symbolPath.join(".") || undefined,
              kind: child.type,
              content,
            },
            opts,
          );
          covered.push([startRow, child.endPosition.row]);
          // Descend for structure only — don't emit nested chunks inside one
          // we've already emitted whole.
          visit(child, recursePath, true, childLocalScope);
        } else {
          // Too big to embed whole (split via recursion, emitting nested
          // chunks), or already inside an emitted chunk (structure only).
          visit(child, recursePath, chunkEmitted, childLocalScope);
          if (!chunkEmitted) {
            // This def's own lines (signature, body between nested defs) would
            // otherwise fall through to addGapChunks as SYMBOL-LESS chunks,
            // losing the def name's BM25/embedding signal and reading as file
            // headers at search time. Window them carrying the def's symbol.
            emitDefOverflow(child, symbolPath, covered, chunks, relPath, absPath, spec.name, opts);
          }
        }
      } else {
        if (spec.callTypes.has(child.type)) {
          const callee = calleeLeaf(child);
          if (callee && callee.length >= 2 && !spec.edgeStoplist?.has(callee)) {
            callEdges.push({
              relPath,
              calleeName: callee,
              callerNamePath: namePath.join(".") || undefined,
              line: child.startPosition.row + 1,
            });
          }
        }
        visit(child, namePath, chunkEmitted, inLocalScope);
      }
    }
  };

  visit(tree.rootNode, [], false, false);
  tree.delete();
  parser.delete();

  // Capture meaningful lines not inside any captured definition (imports,
  // top-level statements) as fallback chunks so nothing is silently dropped.
  addGapChunks(source, relPath, absPath, spec.name, covered, opts, chunks);

  chunks.sort((a, b) => a.startLine - b.startLine);
  return { chunks, symbols, callEdges };
}

/**
 * Node types that ARE a bare name. Used by the fieldless-grammar fallbacks:
 * the fwcd tree-sitter-kotlin grammar exposes no fields at all (verified
 * against the shipped wasm), so names and callees must be found positionally.
 */
const IDENTIFIER_TYPES = new Set(["simple_identifier", "type_identifier", "identifier"]);

/**
 * Function expressions that carry no name of their own. They are already in
 * `defTypes`, so they are visited and chunked — but `nodeName` found nothing on
 * them, so no `symbols` row was ever written and they never became call-graph
 * nodes. In a codebase written in the `export const f = async () => {}` style
 * that silently drops nearly every function: on one real service, 345 such
 * definitions in source against 4 indexed.
 */
const ANON_FN_TYPES = new Set(["arrow_function", "function_expression"]);

/**
 * Constructs that bind a name to a value, and the field holding that name. The
 * bound function is always the parent's `value`, which is what makes this safe:
 * a callback passed as an argument (`items.map((x) => …)`) has no binder, and a
 * default parameter value sits in a different field, so neither picks up a name
 * it does not own. Inventing a wrong name is worse than leaving one anonymous,
 * because `resolveCallee`'s repo-unique rule would then bind real call sites to
 * it.
 */
const VALUE_BINDERS: Record<string, string> = {
  variable_declarator: "name", // const f = () => {}
  public_field_definition: "name", // class C { f = () => {} }
  field_definition: "name",
  pair: "key", // { f: () => {} }
};

/**
 * Name of a definition node via its `name` field, with a few fallbacks. Unwraps
 * wrapper nodes that carry the real definition inside: Python
 * `decorated_definition` (its inner `definition`) and Go `type_declaration`
 * (its first `type_spec`) — both otherwise land nameless and would be missing
 * `symbols` rows, not just cosmetic outline gaps.
 */
function nodeName(node: Parser.SyntaxNode): string | undefined {
  if (node.type === "decorated_definition") {
    const inner = node.childForFieldName("definition") ?? firstNamedChild(node, ["function_definition", "class_definition"]);
    if (inner) return nodeName(inner);
  }
  if (node.type === "type_declaration") {
    const spec = firstNamedChild(node, ["type_spec"]);
    if (spec) return nodeName(spec);
  }
  // An anonymous function expression borrows the name of whatever binds it, so
  // this is the one case that looks UP rather than down. Guarded twice: the
  // parent must be a binder, and this node must be the value it binds.
  if (ANON_FN_TYPES.has(node.type)) {
    const parent = node.parent;
    const field = parent ? VALUE_BINDERS[parent.type] : undefined;
    if (!parent || !field) return undefined;
    if (parent.childForFieldName("value")?.id !== node.id) return undefined;
    return parent.childForFieldName(field)?.text;
  }
  const direct = node.childForFieldName("name");
  if (direct) return direct.text;
  // Field order matters: C/C++ function_definition has BOTH `declarator` (the
  // function name) and `type` (the return type) — declarator must win or every
  // C function would be named after its return type. Rust impl blocks only
  // have `type`, so they are unaffected.
  for (const field of ["declarator", "type", "pattern"]) {
    const n = node.childForFieldName(field);
    if (n) return n.text.split(/\s|\(/)[0];
  }
  // Fieldless grammars (kotlin): the name is a bare identifier DIRECT child
  // (class_declaration → type_identifier, function_declaration →
  // simple_identifier). Direct-only on purpose — descending would grab
  // parameter or annotation identifiers nested in earlier children.
  for (const c of node.namedChildren) {
    if (IDENTIFIER_TYPES.has(c.type)) return c.text;
  }
  return undefined;
}

/** First named child whose type is one of `types`. */
function firstNamedChild(node: Parser.SyntaxNode, types: string[]): Parser.SyntaxNode | undefined {
  for (const c of node.namedChildren) if (types.includes(c.type)) return c;
  return undefined;
}

/**
 * Resolve a call node's callee to its leaf name (ctags-style). Picks the callee
 * expression via the grammar's field (`function`/`name`/`method`/`constructor`/
 * `type`/`macro`), then descends member/selector/attribute chains to the
 * rightmost identifier (`this.embedder.embed` → `embed`). Returns undefined when
 * nothing identifier-like is found, so unknown shapes fail soft.
 */
function calleeLeaf(callNode: Parser.SyntaxNode): string | undefined {
  const callee = firstField(callNode, ["function", "name", "method", "constructor", "type", "macro"]);
  if (callee) return descendToLeaf(callee);
  // Fieldless grammars (kotlin): the callee expression is the call's first
  // named child; its rightmost identifier is the leaf (`view.findViewById`
  // parses as navigation_expression → navigation_suffix → simple_identifier).
  const first = callNode.namedChildren[0];
  if (first) return rightmostIdentifier(first, 0) ?? descendToLeaf(callNode);
  return descendToLeaf(callNode);
}

/**
 * Rightmost bare identifier under a fieldless callee expression, e.g. the
 * `add` of kotlin's `this.keys.add`. Chained invocations (`getHandler()(x)`)
 * recurse into the inner call's own callee, never its arguments.
 */
function rightmostIdentifier(node: Parser.SyntaxNode, depth: number): string | undefined {
  if (depth > 8) return undefined;
  if (IDENTIFIER_TYPES.has(node.type)) return leafText(node.text);
  if (node.type.endsWith("call_expression")) {
    const inner = node.namedChildren[0];
    return inner ? rightmostIdentifier(inner, depth + 1) : undefined;
  }
  for (let i = node.namedChildren.length - 1; i >= 0; i--) {
    const found = rightmostIdentifier(node.namedChildren[i], depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Follow member-access fields to the rightmost name-bearing leaf. */
function descendToLeaf(node: Parser.SyntaxNode): string | undefined {
  let cur: Parser.SyntaxNode = node;
  // Bounded descent (member chains are shallow; the id guard prevents loops).
  for (let i = 0; i < 32; i++) {
    const next = firstField(cur, ["property", "field", "attribute", "name", "method"]);
    if (!next || next.id === cur.id) break;
    cur = next;
  }
  return leafText(cur.text);
}

/** The first present field among `fields`, or null. */
function firstField(node: Parser.SyntaxNode, fields: string[]): Parser.SyntaxNode | null {
  for (const f of fields) {
    const n = node.childForFieldName(f);
    if (n) return n;
  }
  return null;
}

/** Last `.`/`::`-separated segment of `text`, if it's a plain identifier. */
function leafText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const segs = text.split(/[.:]/).filter(Boolean);
  const leaf = segs.length ? segs[segs.length - 1] : text;
  return /^[A-Za-z_$][\w$]*$/.test(leaf) ? leaf : undefined;
}

/**
 * Contiguous run of comment nodes directly above a def (walking back over
 * preceding named siblings), returned as a single node-like span. A blank line
 * or non-comment sibling breaks the run — license headers and free-standing
 * comments are not doc comments and stay gap chunks. Comment node types vary
 * by grammar ("comment", "line_comment", "block_comment"), so match loosely.
 */
function leadingDocComment(
  node: Parser.SyntaxNode,
): { text: string; startPosition: { row: number } } | null {
  const comments: Parser.SyntaxNode[] = [];
  let startRow = node.startPosition.row;
  let prev = node.previousNamedSibling;
  while (prev && prev.type.includes("comment") && prev.endPosition.row === startRow - 1) {
    comments.unshift(prev);
    startRow = prev.startPosition.row;
    prev = prev.previousNamedSibling;
  }
  if (comments.length === 0) return null;
  return { text: comments.map((c) => c.text).join("\n"), startPosition: { row: startRow } };
}

/** Header of a definition (up to its body), whitespace-collapsed and capped. */
function signatureOf(node: Parser.SyntaxNode): string | undefined {
  const body = node.childForFieldName("body");
  const end = body ? body.startIndex : node.endIndex;
  let sig = node.text.slice(0, Math.max(0, end - node.startIndex)).replace(/\s+/g, " ").trim();
  if (sig.length > SIGNATURE_MAX) sig = sig.slice(0, SIGNATURE_MAX);
  return sig || undefined;
}

/** Emit fallback chunks for contiguous uncovered, non-blank line ranges. */
function addGapChunks(
  source: string,
  relPath: string,
  absPath: string,
  language: string,
  covered: Array<[number, number]>,
  opts: ChunkOptions,
  out: Chunk[],
): void {
  const lines = source.split("\n");
  const isCovered = new Array(lines.length).fill(false);
  for (const [s, e] of covered) {
    for (let i = s; i <= e && i < lines.length; i++) isCovered[i] = true;
  }

  let runStart = -1;
  const flush = (endExclusive: number) => {
    if (runStart < 0) return;
    const text = lines.slice(runStart, endExclusive).join("\n");
    if (text.trim().length >= opts.minChars) {
      for (const c of lineChunks(text, relPath, absPath, language, runStart, endExclusive, opts)) {
        out.push(c);
      }
    }
    runStart = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    const blank = lines[i].trim().length === 0;
    if (isCovered[i] || blank) {
      flush(i);
    } else if (runStart < 0) {
      runStart = i;
    }
  }
  flush(lines.length);
}

/**
 * Window the lines of an oversized def that no nested emitted chunk covers
 * (its signature, and body regions between nested defs) into chunks carrying
 * the def's `symbolPath`. Marks those lines covered so addGapChunks skips
 * them. Without this, large defs contribute only symbol-less gap chunks.
 */
function emitDefOverflow(
  def: Parser.SyntaxNode,
  symbolPath: string[],
  covered: Array<[number, number]>,
  out: Chunk[],
  relPath: string,
  absPath: string,
  language: string,
  opts: ChunkOptions,
): void {
  const startRow = def.startPosition.row;
  const endRow = def.endPosition.row;
  const lines = def.text.split("\n");
  const isCovered = new Array(lines.length).fill(false);
  for (const [s, e] of covered) {
    const lo = Math.max(s, startRow);
    const hi = Math.min(e, endRow);
    for (let i = lo; i <= hi; i++) isCovered[i - startRow] = true;
  }

  const symbol = symbolPath.join(".") || undefined;
  let runStart = -1;
  const flush = (endExclusive: number) => {
    if (runStart < 0) return;
    const text = lines.slice(runStart, endExclusive).join("\n");
    if (text.trim().length >= opts.minChars) {
      for (const c of lineChunks(text, relPath, absPath, language, startRow + runStart, endExclusive, opts, symbol, def.type)) {
        out.push(c);
        covered.push([c.startLine - 1, c.endLine - 1]);
      }
    }
    runStart = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    if (isCovered[i]) {
      flush(i);
    } else if (runStart < 0) {
      runStart = i;
    }
  }
  flush(lines.length);
}

/**
 * Window a block of text into chunks of <= maxChars, breaking on line
 * boundaries. `baseRow` is the 0-based row of the first line within the file.
 */
function lineChunks(
  text: string,
  relPath: string,
  absPath: string,
  language: string,
  baseRow: number,
  _endRow: number,
  opts: ChunkOptions,
  symbol?: string,
  kind?: string,
): Chunk[] {
  const lines = text.split("\n");
  const chunks: Chunk[] = [];
  let buf: string[] = [];
  let bufStart = 0;
  let bufChars = 0;

  const flush = (endIdx: number) => {
    if (buf.length === 0) return;
    const content = buf.join("\n");
    if (content.trim().length >= opts.minChars) {
      chunks.push({
        relPath,
        absPath,
        language,
        startLine: baseRow + bufStart + 1,
        endLine: baseRow + endIdx + 1,
        symbol,
        kind: kind ?? "block",
        content,
      });
    }
    buf = [];
    bufChars = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    if (buf.length === 0) bufStart = i;
    buf.push(lines[i]);
    bufChars += lines[i].length + 1;
    if (bufChars >= opts.maxChars) flush(i);
  }
  flush(lines.length - 1);
  return chunks;
}

function pushChunk(out: Chunk[], chunk: Chunk, opts: ChunkOptions): void {
  if (chunk.content.trim().length >= opts.minChars) out.push(chunk);
}

function countLines(s: string): number {
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s[i] === "\n") n++;
  return n;
}
