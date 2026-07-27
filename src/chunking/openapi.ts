import Parser from "web-tree-sitter";
import { createRequire } from "node:module";
import type { ExtractedContractEdge } from "./contracts.js";

const require = createRequire(import.meta.url);

/**
 * OpenAPI extraction (Phase 5, step 16, second half): pulls `http_route`
 * edges out of an OpenAPI/Swagger spec's `paths` object, one per
 * (method, path) pair — real structure, not the line-window fallback
 * ordinary YAML/JSON files still get.
 *
 * JSON uses tree-sitter (tree-sitter-json.wasm, already bundled via
 * tree-sitter-wasms) for a genuine AST walk with real line numbers.
 *
 * YAML does NOT: tree-sitter-yaml.wasm fails to parse under this repo's
 * pinned web-tree-sitter version (its external scanner — YAML needs one for
 * indentation-sensitive lexing — throws "resolved is not a function" on
 * every input, verified directly). Rather than ship silently-broken OpenAPI
 * YAML support, this falls back to an indentation-tracking line scanner:
 * not a full grammar, but it follows the actual block-mapping structure
 * (nesting by indent, not per-line regex guessing) rather than pretending a
 * flat line window is "structural". Revisit if a working yaml grammar lands.
 */

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/** Cheap sniff before paying for a parse — checked against the first ~500 chars. */
export function looksLikeOpenApiJson(source: string): boolean {
  return /"(?:openapi|swagger)"\s*:\s*"\d/.test(source.slice(0, 500));
}

/** Top-level (column 0) `openapi:`/`swagger:` key, the OpenAPI/Swagger version marker. */
export function looksLikeOpenApiYaml(source: string): boolean {
  return /^(?:openapi|swagger):\s*['"]?\d/m.test(source);
}

let jsonLangPromise: Promise<Parser.Language | null> | null = null;

function loadJsonLang(): Promise<Parser.Language | null> {
  if (!jsonLangPromise) {
    jsonLangPromise = (async () => {
      try {
        const wasmPath = require.resolve("web-tree-sitter/tree-sitter.wasm");
        await Parser.init({ locateFile: (name: string) => (name.endsWith(".wasm") ? wasmPath : name) });
        const wasm = require.resolve("tree-sitter-wasms/out/tree-sitter-json.wasm");
        return await Parser.Language.load(wasm);
      } catch {
        return null;
      }
    })();
  }
  return jsonLangPromise;
}

/** JSON string-literal node text ("\"paths\"") to its decoded value ("paths"). */
function stringNodeValue(node: Parser.SyntaxNode): string | undefined {
  try {
    return JSON.parse(node.text) as string;
  } catch {
    return undefined;
  }
}

function objectPairs(objectNode: Parser.SyntaxNode): Parser.SyntaxNode[] {
  return objectNode.namedChildren.filter((c) => c.type === "pair");
}

function findPair(objectNode: Parser.SyntaxNode, key: string): Parser.SyntaxNode | undefined {
  return objectPairs(objectNode).find((p) => {
    const k = p.childForFieldName("key");
    return k ? stringNodeValue(k) === key : false;
  });
}

export async function extractOpenApiJsonEdges(source: string): Promise<ExtractedContractEdge[]> {
  if (!looksLikeOpenApiJson(source)) return [];
  const lang = await loadJsonLang();
  if (!lang) return [];

  const parser = new Parser();
  parser.setLanguage(lang);
  let tree: Parser.Tree | null;
  try {
    tree = parser.parse(source) as unknown as Parser.Tree | null;
  } catch {
    parser.delete();
    return [];
  }
  if (!tree) {
    parser.delete();
    return [];
  }

  const edges: ExtractedContractEdge[] = [];
  const root = tree.rootNode;
  const topObject = root.namedChildren.find((c) => c.type === "object") ?? (root.type === "object" ? root : undefined);
  const pathsPair = topObject ? findPair(topObject, "paths") : undefined;
  const pathsObject = pathsPair?.childForFieldName("value");

  if (pathsObject?.type === "object") {
    for (const pathPair of objectPairs(pathsObject)) {
      const keyNode = pathPair.childForFieldName("key");
      const pathKey = keyNode ? stringNodeValue(keyNode) : undefined;
      if (!pathKey) continue;
      const pathValue = pathPair.childForFieldName("value");
      let any = false;
      if (pathValue?.type === "object") {
        for (const methodPair of objectPairs(pathValue)) {
          const mKeyNode = methodPair.childForFieldName("key");
          const method = mKeyNode ? stringNodeValue(mKeyNode)?.toLowerCase() : undefined;
          if (method && HTTP_METHODS.has(method)) {
            any = true;
            edges.push({
              line: methodPair.startPosition.row + 1,
              kind: "http_route",
              direction: "declares",
              token: `${method.toUpperCase()} ${pathKey}`,
              confidence: 1,
            });
          }
        }
      }
      if (!any) {
        edges.push({ line: pathPair.startPosition.row + 1, kind: "http_route", direction: "declares", token: pathKey, confidence: 1 });
      }
    }
  }

  parser.delete();
  return edges;
}

// ---- YAML: indentation-tracking block-mapping scanner ---------------------

interface YamlEntry {
  key: string;
  /** 1-based line the key appears on. */
  line: number;
  /** [bodyStart, bodyEnd) line index range (0-based) of this key's nested block. */
  bodyStart: number;
  bodyEnd: number;
}

/** Indentation (leading spaces) of the first non-blank, non-comment line in [from, to), or null. */
function firstIndent(lines: string[], from: number, to: number): number | null {
  for (let i = from; i < to; i++) {
    const l = lines[i];
    if (l.trim() === "" || /^\s*#/.test(l)) continue;
    return l.length - l.trimStart().length;
  }
  return null;
}

function stripYamlKeyQuotes(key: string): string {
  if (key.length >= 2 && ((key[0] === '"' && key.endsWith('"')) || (key[0] === "'" && key.endsWith("'")))) {
    return key.slice(1, -1);
  }
  return key;
}

/**
 * Direct child `key:`-style entries of a YAML block mapping whose keys sit at
 * exactly `indent` spaces, within line range [from, to). Each entry's body
 * spans until the next line at or below `indent` (blank/comment lines don't
 * count as dedents). Only matches simple `key:` mapping entries (an
 * OpenAPI `paths`/method/path block never uses `key: scalar` or flow style
 * for the levels this walks) — anything else at that indent is skipped.
 */
function yamlChildren(lines: string[], from: number, to: number, indent: number): YamlEntry[] {
  const entries: YamlEntry[] = [];
  const keyRe = new RegExp(`^ {${indent}}(\\S[^:]*):\\s*(?:#.*)?$`);
  let i = from;
  while (i < to) {
    const line = lines[i];
    if (line.trim() === "" || /^\s*#/.test(line)) {
      i++;
      continue;
    }
    const m = keyRe.exec(line);
    if (!m) {
      i++;
      continue;
    }
    const start = i;
    let end = i + 1;
    while (end < to) {
      const l = lines[end];
      if (l.trim() === "" || /^\s*#/.test(l)) {
        end++;
        continue;
      }
      const lineIndent = l.length - l.trimStart().length;
      if (lineIndent <= indent) break;
      end++;
    }
    entries.push({ key: stripYamlKeyQuotes(m[1].trim()), line: start + 1, bodyStart: start + 1, bodyEnd: end });
    i = end;
  }
  return entries;
}

export function extractOpenApiYamlEdges(source: string): ExtractedContractEdge[] {
  if (!looksLikeOpenApiYaml(source)) return [];
  const lines = source.split("\n");

  const top = yamlChildren(lines, 0, lines.length, 0);
  const pathsEntry = top.find((e) => e.key === "paths");
  if (!pathsEntry) return [];

  const childIndent = firstIndent(lines, pathsEntry.bodyStart, pathsEntry.bodyEnd);
  if (childIndent === null || childIndent === 0) return [];
  const pathEntries = yamlChildren(lines, pathsEntry.bodyStart, pathsEntry.bodyEnd, childIndent);

  const edges: ExtractedContractEdge[] = [];
  for (const pe of pathEntries) {
    if (!pe.key.startsWith("/")) continue; // OpenAPI path items are always "/..." keys
    const methodIndent = firstIndent(lines, pe.bodyStart, pe.bodyEnd);
    let any = false;
    if (methodIndent !== null && methodIndent > childIndent) {
      for (const me of yamlChildren(lines, pe.bodyStart, pe.bodyEnd, methodIndent)) {
        const method = me.key.toLowerCase();
        if (HTTP_METHODS.has(method)) {
          any = true;
          edges.push({ line: me.line, kind: "http_route", direction: "declares", token: `${method.toUpperCase()} ${pe.key}`, confidence: 1 });
        }
      }
    }
    if (!any) {
      edges.push({ line: pe.line, kind: "http_route", direction: "declares", token: pe.key, confidence: 1 });
    }
  }
  return edges;
}
