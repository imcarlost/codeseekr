import path from "node:path";
import v8 from "node:v8";
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";
import { specForExt, plaintextLang } from "./languages.js";
const require = createRequire(import.meta.url);
/** Lazily-initialized, cached parsers keyed by grammar name. */
class ParserPool {
    initialized = false;
    cache = new Map();
    async init() {
        if (this.initialized)
            return;
        // tree-sitter grammars are multi-MB wasm modules whose parse tables compile
        // to a few enormous functions. V8 baseline-compiles them with Liftoff, then
        // tier-ups to the optimizing compiler (Turboshaft) on a background thread —
        // and optimizing one of those giant functions grows the compiler Zone until
        // the process OOMs ("Fatal process out of memory: Zone"). Liftoff is plenty
        // fast for short-lived per-file parsing, so pin grammars to it and skip the
        // ruinous tier-up. Must run before the first wasm module compiles. (This is
        // a V8 flag, so it can't be set via NODE_OPTIONS.)
        v8.setFlagsFromString("--liftoff-only");
        const wasmPath = require.resolve("web-tree-sitter/tree-sitter.wasm");
        await Parser.init({
            locateFile: (name) => (name.endsWith(".wasm") ? wasmPath : name),
        });
        this.initialized = true;
    }
    /** Resolve and cache a grammar, returning null if it can't be loaded. */
    async language(grammar) {
        await this.init();
        if (this.cache.has(grammar))
            return this.cache.get(grammar);
        let lang = null;
        try {
            const wasm = require.resolve(`tree-sitter-wasms/out/${grammar}.wasm`);
            lang = await Parser.Language.load(wasm);
        }
        catch {
            lang = null; // Grammar unavailable — caller falls back to line chunking.
        }
        this.cache.set(grammar, lang);
        return lang;
    }
}
const pool = new ParserPool();
/**
 * Split a source file into semantic chunks. Uses tree-sitter to chunk along
 * definition boundaries (functions/classes/...); falls back to line windows
 * for unsupported languages, parse failures, and gaps between definitions.
 */
export async function chunkFile(absPath, relPath, source, opts) {
    const ext = path.extname(absPath);
    const spec = specForExt(ext);
    if (spec) {
        const lang = await pool.language(spec.grammar);
        if (lang) {
            try {
                return astChunks(source, relPath, absPath, spec, lang, opts);
            }
            catch {
                // Fall through to line chunking on any parser error.
            }
        }
    }
    const langTag = spec?.name ?? plaintextLang(ext) ?? "text";
    return lineChunks(source, relPath, absPath, langTag, 0, countLines(source), opts);
}
function astChunks(source, relPath, absPath, spec, lang, opts) {
    const parser = new Parser();
    parser.setLanguage(lang);
    const tree = parser.parse(source);
    const chunks = [];
    const covered = []; // 0-based [startRow, endRow] inclusive
    const visit = (node, namePath) => {
        for (const child of node.namedChildren) {
            if (spec.defTypes.has(child.type)) {
                const len = child.endIndex - child.startIndex;
                const name = nodeName(child);
                const symbolPath = name ? [...namePath, name] : namePath;
                if (len <= opts.maxChars) {
                    pushChunk(chunks, {
                        relPath,
                        absPath,
                        language: spec.name,
                        startLine: child.startPosition.row + 1,
                        endLine: child.endPosition.row + 1,
                        symbol: symbolPath.join(".") || undefined,
                        kind: child.type,
                        content: child.text,
                    }, opts);
                    covered.push([child.startPosition.row, child.endPosition.row]);
                }
                else {
                    // Too big to embed whole: recurse so nested definitions chunk apart.
                    visit(child, symbolPath);
                }
            }
            else {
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
function nodeName(node) {
    const direct = node.childForFieldName("name");
    if (direct)
        return direct.text;
    // e.g. Rust impl blocks expose the type via `type`; methods via declarator.
    for (const field of ["type", "declarator", "pattern"]) {
        const n = node.childForFieldName(field);
        if (n)
            return n.text.split(/\s|\(/)[0];
    }
    return undefined;
}
/** Emit fallback chunks for contiguous uncovered, non-blank line ranges. */
function addGapChunks(source, relPath, absPath, language, covered, opts, out) {
    const lines = source.split("\n");
    const isCovered = new Array(lines.length).fill(false);
    for (const [s, e] of covered) {
        for (let i = s; i <= e && i < lines.length; i++)
            isCovered[i] = true;
    }
    let runStart = -1;
    const flush = (endExclusive) => {
        if (runStart < 0)
            return;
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
        }
        else if (runStart < 0) {
            runStart = i;
        }
    }
    flush(lines.length);
}
/**
 * Window a block of text into chunks of <= maxChars, breaking on line
 * boundaries. `baseRow` is the 0-based row of the first line within the file.
 */
function lineChunks(text, relPath, absPath, language, baseRow, _endRow, opts) {
    const lines = text.split("\n");
    const chunks = [];
    let buf = [];
    let bufStart = 0;
    let bufChars = 0;
    const flush = (endIdx) => {
        if (buf.length === 0)
            return;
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
        if (buf.length === 0)
            bufStart = i;
        buf.push(lines[i]);
        bufChars += lines[i].length + 1;
        if (bufChars >= opts.maxChars)
            flush(i);
    }
    flush(lines.length - 1);
    return chunks;
}
function pushChunk(out, chunk, opts) {
    if (chunk.content.trim().length >= opts.minChars)
        out.push(chunk);
}
function countLines(s) {
    let n = 1;
    for (let i = 0; i < s.length; i++)
        if (s[i] === "\n")
            n++;
    return n;
}
//# sourceMappingURL=chunker.js.map