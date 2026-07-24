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
    full: { type: "boolean", description: "Return full block bodies instead of default caps. Use sparingly." },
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
    pathGlob: { type: "string", description: "SQL LIKE pattern on rel_path (e.g. \"%src/%\")." },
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
    description: "Semantic code search across indexed repos. Fuses multi-facet queries into one ranked, deduped bundle. Returns verbatim on-disk source blocks — treat each block as a completed Read, not a pointer to one. Multi-repo queries are balanced per repo. Preferred over grep/Grep/Glob for conceptual and natural-language searches.",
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
    description: "Structural symbol listing (no model load). Query by leaf name, kind, path glob, or language. Pattern: exact name/namePath; % = SQL LIKE wildcard.",
    inputSchema: SYMBOLS_SCHEMA,
    annotations: { title: "Symbol listing", readOnlyHint: true },
  },
];

export const INSTRUCTIONS = `Pick the tool by question shape. Conceptual or natural-language question: use search. Exact literal string: use grep. A file you can already name: use Read. For anything conceptual or spanning files, prefer search over a grep sweep.

Scope to the current repo. Pass repos with just the current project on every search unless the user explicitly asks about other projects or "all repos". Unscoped semantic search drifts into unrelated indexed repos and pollutes the answer; widen scope only on request.

Search-first branching: call search. On readiness error (isError code 20) tell the user to run codeseekr setup in a terminal; on code 30 tell them to run codeseekr index <path>. Readiness codes: 0 done, 10 unsupported platform, 20 runtime not provisioned (setup), 30 nothing indexed (index), 40 stale (reindex), 50 embedding model mismatch (reset).

Fuse, do not loop. A multi-facet question is ONE search with queries[]. Multiple repos is ONE search with repos[]. Never fire serial narrow searches.

Search auto-refreshes the index before querying. Index is idempotent (force=false for incremental).

Output contract: each block is verbatim, current on-disk source. Treat a block as a Read you have already performed: do not re-open that same file to re-read what the block already shows. The refs (called by, calls, also defined, covered by) are answers with file:line, not files to open. This forbids re-deriving what a block already gave you; it does NOT forbid verifying a separate claim.

Match effort to the question:
- "How does X work", "where is X": one good fused search usually IS the whole answer. Read the blocks and respond.
- "What would it take", "how big is this", "what breaks if I change X", "is X wired up", any migration, impact, or estimate scoping: a single survey is a hypothesis, not a conclusion. Before asserting, VERIFY each load-bearing claim with a targeted follow-up. Does the DI binding, registration, or wiring actually exist (keyword search or grep for it). What do the build files and config say. Is there encryption or entrypoint parity. Then separate what you verified from what you inferred, and never report a percent-done or a "just flip X" step without first confirming X exists. Cheap point-lookups (a keyword search, a grep, a single Read) to confirm one fact are expected here and do not violate the output contract.`;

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

export function formatSymbols(symbols: StoredSymbol[]): string {
  if (symbols.length === 0) return "No symbols found.";
  const lines: string[] = [`${symbols.length} ${symbols.length === 1 ? "symbol" : "symbols"}:`];
  for (const s of symbols) {
    lines.push(`  ${s.namePath} (${s.kind}) — ${s.relPath}:${s.startLine}-${s.endLine}${s.signature ? `\n    ${s.signature}` : ""}`);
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
