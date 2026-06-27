import path from "node:path";
import v8 from "node:v8";
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";
import { specForExt, plaintextLang, type LangSpec } from "./languages.js";
import type { Chunk } from "../types.js";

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

/**
 * Split a source file into semantic chunks. Uses tree-sitter to chunk along
 * definition boundaries (functions/classes/...); falls back to line windows
 * for unsupported languages, parse failures, and gaps between definitions.
 */
export async function chunkFile(
  absPath: string,
  relPath: string,
  source: string,
  opts: ChunkOptions,
): Promise<Chunk[]> {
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
  return lineChunks(source, relPath, absPath, langTag, 0, countLines(source), opts);
}

function astChunks(
  source: string,
  relPath: string,
  absPath: string,
  spec: LangSpec,
  lang: Parser.Language,
  opts: ChunkOptions,
): Chunk[] {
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
  const covered: Array<[number, number]> = []; // 0-based [startRow, endRow] inclusive

  const visit = (node: Parser.SyntaxNode, namePath: string[]): void => {
    for (const child of node.namedChildren) {
      if (spec.defTypes.has(child.type)) {
        const len = child.endIndex - child.startIndex;
        const name = nodeName(child);
        const symbolPath = name ? [...namePath, name] : namePath;
        if (len <= opts.maxChars) {
          pushChunk(
            chunks,
            {
              relPath,
              absPath,
              language: spec.name,
              startLine: child.startPosition.row + 1,
              endLine: child.endPosition.row + 1,
              symbol: symbolPath.join(".") || undefined,
              kind: child.type,
              content: child.text,
            },
            opts,
          );
          covered.push([child.startPosition.row, child.endPosition.row]);
        } else {
          // Too big to embed whole: recurse so nested definitions chunk apart.
          visit(child, symbolPath);
        }
      } else {
        visit(child, namePath);
      }
    }
  };

  visit(tree.rootNode, []);
  tree.delete();
  parser.delete();

  // Capture meaningful lines not inside any captured definition (imports,
  // top-level statements) as fallback chunks so nothing is silently dropped.
  addGapChunks(source, relPath, absPath, spec.name, covered, opts, chunks);

  chunks.sort((a, b) => a.startLine - b.startLine);
  return chunks;
}

/** Name of a definition node via its `name` field, with a few fallbacks. */
function nodeName(node: Parser.SyntaxNode): string | undefined {
  const direct = node.childForFieldName("name");
  if (direct) return direct.text;
  // e.g. Rust impl blocks expose the type via `type`; methods via declarator.
  for (const field of ["type", "declarator", "pattern"]) {
    const n = node.childForFieldName(field);
    if (n) return n.text.split(/\s|\(/)[0];
  }
  return undefined;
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
        kind: "block",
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
