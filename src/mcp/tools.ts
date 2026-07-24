import type { FusedResult, StatusReport, Diagnostic } from "../index.js";
import type { StoredSymbol } from "../types.js";
import type { IndexResult } from "../indexer/indexer.js";
import { formatFused } from "../format.js";

export const SEARCH_TOOL = "search";
export const INDEX_TOOL = "index";
export const STATUS_TOOL = "status";
export const DOCTOR_TOOL = "doctor";
export const SYMBOLS_TOOL = "symbols";

export interface SearchParams {
  query: string;
  queries?: string[];
  repos?: string[];
  limit?: number;
  mode?: "hybrid" | "semantic" | "keyword";
  full?: boolean;
}

export interface IndexParams {
  paths?: string[];
  repos?: string[];
  force?: boolean;
  structuralOnly?: boolean;
  skipExts?: string[];
  excludes?: string[];
}

export type StatusParams = Record<string, never>;

export interface DoctorParams {
  repos?: string[];
}

export interface SymbolsParams {
  pattern?: string;
  repos?: string[];
  kind?: string;
  pathGlob?: string;
  language?: string;
  limit?: number;
}

interface AnySchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

const SEARCH_SCHEMA = {
  type: "object" as const,
  properties: {
    query: { type: "string", description: "Natural-language description of the code to find. Use prose, not regex." },
    queries: { type: "array", items: { type: "string" }, description: "Additional phrasings fused into one ranked, deduped result. Decompose a multi-facet question into queries[] up front — never make serial search calls." },
    repos: { type: "array", items: { type: "string" }, description: "Repo names/paths to search. Omit to search all indexed repos." },
    limit: { type: "number", description: "Max top-level results (default 5)." },
    mode: { type: "string", enum: ["hybrid", "semantic", "keyword"], description: "hybrid (default, dense+BM25 RRF-fused), semantic (dense only), keyword (BM25 only, no model load)." },
    full: { type: "boolean", description: "Attach verbatim source to every block. Default false returns an outline (symbol, file:line anchor, call graph, no source) at a fraction of the tokens. Survey with the outline, then set full=true on the narrowed query — or just Read an anchor." },
  },
  required: ["query"],
};

const INDEX_SCHEMA: AnySchema = {
  type: "object",
  properties: {
    paths: { type: "array", items: { type: "string" }, description: "Filesystem paths to index (XOR with repos)." },
    repos: { type: "array", items: { type: "string" }, description: "Registered repo names to reindex (XOR with paths). Empty = reindex all." },
    force: { type: "boolean", description: "Re-parse every file, ignoring hash-based staleness." },
    structuralOnly: { type: "boolean", description: "Phase 1 only (AST chunking + FTS), skip embedding. Search will run keyword-only." },
    skipExts: { type: "array", items: { type: "string" }, description: "File extensions to skip (e.g. \".lock\", \".json\")." },
    excludes: { type: "array", items: { type: "string" }, description: "Glob patterns to exclude (gitignore syntax)." },
  },
};

const STATUS_SCHEMA: AnySchema = {
  type: "object",
  properties: {},
};

const DOCTOR_SCHEMA: AnySchema = {
  type: "object",
  properties: {
    repos: { type: "array", items: { type: "string" }, description: "Repo names/paths to scope staleness check." },
  },
};

const SYMBOLS_SCHEMA: AnySchema = {
  type: "object",
  properties: {
    pattern: { type: "string", description: "Exact leaf name or namePath. Contains % = SQL LIKE. Omit to list all." },
    repos: { type: "array", items: { type: "string" }, description: "Repo names/paths to scope." },
    kind: { type: "string", description: "Symbol kind: function, method, class, interface, etc." },
    pathGlob: { type: "string", description: "GLOB pattern on rel_path — shell wildcards, not SQL (e.g. \"*/src/*\", \"*.kt\")." },
    language: { type: "string", description: "Language filter (e.g. typing.TypeScript, kotlin.lang.Kotlin)." },
    limit: { type: "number", description: "Max results (default 50)." },
  },
};

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: AnySchema;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
}

export const TOOLS: ToolDef[] = [
  {
    name: SEARCH_TOOL,
    description: "Semantic code search across indexed repos. Fuses multi-facet queries into one ranked, deduped bundle. Returns an outline by default: every matching symbol with a copy-pasteable file:line anchor and its 1-hop call graph, no source. Set full=true to attach verbatim on-disk source (then each block is a completed Read, not a pointer to one). Multi-repo queries are balanced per repo. Preferred over grep/Grep/Glob for conceptual and natural-language searches.",
    inputSchema: SEARCH_SCHEMA,
    annotations: { title: "Semantic code search", readOnlyHint: true },
  },
  {
    name: INDEX_TOOL,
    description: "Index or reindex repos. Two phases: structure (AST chunking + FTS, fast) then embedding (dense vectors, requires provisioned runtime). Progress is reported via notifications. Use force=false for incremental (hash-based staleness).",
    inputSchema: INDEX_SCHEMA,
    annotations: { title: "Index repositories", idempotentHint: true },
  },
  {
    name: STATUS_TOOL,
    description: "Machine-readable index snapshot: repos, file/chunk/symbol counts, embedding model, pending embeds, search mode, embed-cache inventory. No model load.",
    inputSchema: STATUS_SCHEMA,
    annotations: { title: "Index status", readOnlyHint: true },
  },
  {
    name: DOCTOR_TOOL,
    description: "Health probe covering platform, Node, Python, runtime, index, model mismatch, staleness, and stale daemons. Returns a structured code (0=ready, 10=platform, 20=runtime, 30=empty, 40=stale, 50=model mismatch) with a suggested next step.",
    inputSchema: DOCTOR_SCHEMA,
    annotations: { title: "Health check", readOnlyHint: true },
  },
  {
    name: SYMBOLS_TOOL,
    description: "Structural symbol listing (no model load, no embedding round-trip — the cheapest call here). Use it to locate a symbol you can already name, instead of spending a search on it. Query by leaf name, kind, path glob, or language. Pattern: exact name/namePath; % = SQL LIKE wildcard. Returns repo/path:line anchors.",
    inputSchema: SYMBOLS_SCHEMA,
    annotations: { title: "Symbol listing", readOnlyHint: true },
  },
];

export const INSTRUCTIONS = `Pick by question shape. Conceptual or cross-file: search. A symbol you can already name: symbols (no model load, cheapest). Exact literal string: grep. A known file: Read.

Scope to the current repo: pass repos with just the current project unless the user asks about others or "all repos". Unscoped search drifts into unrelated repos.

Fuse, do not loop. A multi-facet question is ONE search with queries[]. Multiple repos is ONE search with repos[]. Never fire serial narrow searches.

Outline first, source second. search returns an outline by default: each match's repo/path:line anchor, kind, and 1-hop call graph — no source, a fraction of the tokens. Survey with it, then get code only where it is load-bearing: re-run the narrowed query with full=true, or Read an anchor. full=true on a broad first call is the most expensive thing you can do.

Two contracts, and they differ:
- Outline (default): you have locations, not code. Cite anchors freely, but do NOT describe what a symbol does from its name and anchor alone — Read it or re-run with full=true.
- full=true: each block is verbatim, current on-disk source. Treat each block as a Read you have already performed — do not re-open that file to re-read what it already shows. Truncated blocks carry a continuation hint.
In both, refs (called by / calls / also defined / covered by) are answers with file:line, not files to open. "(this file:N)" is the block's own file; an "(external)" callee has no local definition, so do not chase it. Neither contract forbids verifying a separate claim.

Readiness: search self-reports. Code 20 → run codeseekr setup; 30 → codeseekr index <path>. (0 ready, 10 bad platform, 40 stale → reindex, 50 model mismatch → reset.) Search auto-refreshes; index is idempotent.

Match effort to the question:
- "How does X work", "where is X": one fused outline, then full or Read on the two or three symbols that actually matter.
- "What would it take", "what breaks if I change X", "is X wired up", any migration or estimate: a survey is a hypothesis, not a conclusion. VERIFY each load-bearing claim with a targeted follow-up — does that binding or registration actually exist. Separate verified from inferred; never report a percent-done or a "just flip X" without confirming X exists. Cheap point-lookups (symbols, a keyword search, a grep, one Read) are expected here and do not violate the contract.`;

function fmtIndexResult(r: IndexResult): string {
  const parts = [`indexed ${r.repo.name}`];
  parts.push(`files: ${r.filesScanned} (changed ${r.filesChanged}, skipped ${r.skipped}, deleted ${r.filesDeleted})`);
  parts.push(`chunks: ${r.chunks}, symbols: ${r.symbols}, call edges: ${r.callEdges}`);
  if (r.chunksEmbedded > 0) parts.push(`embedded: ${r.chunksEmbedded}${r.fromCache > 0 ? ` (${r.fromCache} cached)` : ""}`);
  if (r.chunksPending > 0) parts.push(`pending embeds: ${r.chunksPending}`);
  return parts.join(", ");
}

/**
 * MCP search output IS the CLI's piped output: the same `formatFused` plain
 * Markdown contract, byte-identical, so the transport bench can deep-compare
 * MCP results against CLI stdout and agents see one surface on both arms.
 */
export function formatSearchResult(result: FusedResult): string {
  return formatFused(result);
}

export function formatStatusReport(r: StatusReport): string {
  const lines: string[] = [];
  lines.push(`runtime: ${r.runtimeReady ? "ready" : "not provisioned"}`);
  lines.push(`indexed: ${r.isIndexed ? "yes" : "no"}`);
  lines.push(`search mode: ${r.searchMode}`);
  lines.push(`data dir: ${r.dataDir}`);
  if (r.model) lines.push(`model: ${r.model}${r.dims ? ` (${r.dims}d)` : ""}`);
  lines.push(`symbols: ${r.symbols}, pending embeds: ${r.pendingEmbeds}`);
  lines.push(`cache: ${r.cache.entries} entries (${(r.cache.bytes / 1024 / 1024).toFixed(1)} MB)`);
  if (r.repos.length > 0) {
    lines.push("repos:");
    for (const repo of r.repos) {
      lines.push(`  ${repo.name}: ${repo.files} files, ${repo.chunks} chunks${repo.lastIndexedAt ? `, last indexed ${new Date(repo.lastIndexedAt).toISOString()}` : ""}`);
    }
  }
  return lines.join("\n");
}

export function formatDiagnostic(d: Diagnostic): string {
  const lines: string[] = [];
  lines.push(`status: ${d.status}`);
  lines.push(`code: ${d.code}${d.next ? ` (next: ${d.next})` : ""}`);
  lines.push("checks:");
  for (const [name, check] of Object.entries(d.checks)) {
    lines.push(`  ${name}: ${check.ok ? "OK" : "FAIL"} — ${check.detail}`);
  }
  return lines.join("\n");
}

/**
 * Symbol listing. Each row leads with a whole `repo/path:line` anchor for the
 * same reason search blocks do: it is the thing the caller cites, and a row
 * that omits the repo is ambiguous the moment two repos are in the index.
 */
export function formatSymbols(symbols: StoredSymbol[]): string {
  if (symbols.length === 0) return "No symbols found.";
  const lines: string[] = [`${symbols.length} ${symbols.length === 1 ? "symbol" : "symbols"}:`];
  for (const s of symbols) {
    lines.push(
      `  ${s.namePath} (${s.kind}) — ${s.repoName}/${s.relPath}:${s.startLine}` +
        `${s.endLine > s.startLine ? `-${s.endLine}` : ""}` +
        `${s.signature ? `\n    ${s.signature}` : ""}`,
    );
  }
  return lines.join("\n");
}

export function formatIndexResults(results: IndexResult[]): string {
  return results.map(fmtIndexResult).join("\n") || "No repos to reindex.";
}

export function normalizeExts(raw?: string[]): Set<string> | undefined {
  if (!raw || raw.length === 0) return undefined;
  const exts = new Set<string>();
  for (const e of raw) {
    const trimmed = e.trim().toLowerCase();
    if (!trimmed) continue;
    exts.add(trimmed.startsWith(".") ? trimmed : `.${trimmed}`);
  }
  return exts.size > 0 ? exts : undefined;
}
