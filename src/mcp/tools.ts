import type { FusedResult, StatusReport, Diagnostic, InspectEntry, Flow } from "../index.js";
import type { StoredSymbol } from "../types.js";
import type { IndexResult } from "../indexer/indexer.js";
import { formatFused, formatInspect, formatFlows } from "../format.js";

export const SEARCH_TOOL = "search";
export const INDEX_TOOL = "index";
export const STATUS_TOOL = "status";
export const DOCTOR_TOOL = "doctor";
export const SYMBOLS_TOOL = "symbols";
export const INSPECT_TOOL = "inspect";
export const FLOWS_TOOL = "flows";

export interface SearchParams {
  query: string;
  repos?: string[];
  limit?: number;
  depth?: number;
  mode?: "hybrid" | "semantic" | "keyword";
  full?: boolean;
  detail?: "full" | "preview";
}

/** Hard ceiling on retrieval seeds. See `clampLimit`. */
export const MAX_LIMIT = 25;

/**
 * Parameters that existed once and now do not. The MCP SDK's low-level
 * `Server` does not validate arguments against `inputSchema` — unknown keys
 * pass straight through — so a removed parameter is silently dropped unless we
 * say otherwise. Silence is the worst outcome available here: an agent that
 * sends sixteen facets and gets an answer to one has no way to notice, and
 * every model carrying the old schema in its context will keep sending them.
 *
 * The message has to teach the replacement, not just refuse, because the caller
 * is going to retry immediately.
 */
export const REMOVED_SEARCH_PARAMS: Record<string, string> = {
  queries:
    "queries[] was removed in 0.13.0. It fused every phrasing into one ranked pool, so a multi-facet call spent most of its budget on dilution. Ask ONE question per search instead: the answer is assembled by walking the call graph out from the match, so the related machinery comes back on its own. Unrelated topics are separate calls; to widen a single question raise depth (default 2, 3 for blast radius).",
};

/**
 * Seeds are the root of the traversal, so an unbounded `limit` is an unbounded
 * bundle: 40 seeds at depth 2 assembles a 40-symbol answer nobody asked to
 * read. Clamped rather than rejected — the call is still answerable, just at a
 * sane size — and the ceiling is stated in the schema so it is not a surprise.
 */
export function clampLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return 5;
  return Math.max(1, Math.min(Math.floor(limit), MAX_LIMIT));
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

export interface InspectParams {
  handles: string[];
  full?: boolean;
}

export interface FlowsParams {
  repos?: string[];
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
    query: { type: "string", description: "One question, in prose, about one thing. Ask what you actually want to know (\"how does PIN blocking work\") — the answer is assembled by walking the call graph out from the match, so you do not need to name the symbols involved, and stuffing identifiers in makes the seed worse, not better." },
    repos: { type: "array", items: { type: "string" }, description: "Repo names/paths to search. Omit to search all indexed repos." },
    limit: { type: "number", description: "Retrieval seeds the subgraph is grown from (default 5, max 25 — higher is clamped). Raise it for a broader area, not for more code per symbol." },
    depth: { type: "number", description: "Call-graph hops expanded from each seed (default 2). 3 for blast-radius questions (\"what breaks if I change X\"); 0 for pure retrieval with no expansion." },
    mode: { type: "string", enum: ["hybrid", "semantic", "keyword"], description: "hybrid (default, dense+BM25 RRF-fused), semantic (dense only), keyword (BM25 only, no model load)." },
    full: { type: "boolean", description: "Attach verbatim source to EVERY symbol in the subgraph. Rarely needed: the default already ships source for the top-ranked few and anchors for the rest. Use it only after the default answer showed you the area and you need all of it at once." },
    detail: { type: "string", enum: ["full", "preview"], description: "preview: no source, no call-graph refs — just location, a distinctiveness band, evidence, a signature/short span, and a handle per match. Use when scanning many candidates before committing to any of them; follow up on the ones that matter with inspect(handles). Omit for the normal assembled-subgraph answer." },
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

const INSPECT_SCHEMA: AnySchema = {
  type: "object",
  properties: {
    handles: { type: "array", items: { type: "string" }, description: "Handle strings, as returned by search with detail=preview (or on any full block). Batch several in one call rather than one call per handle." },
    full: { type: "boolean", description: "Lift the caller/callee/definition caps on every returned block." },
  },
  required: ["handles"],
};

const FLOWS_SCHEMA: AnySchema = {
  type: "object",
  properties: {
    repos: { type: "array", items: { type: "string" }, description: "Repo names/paths to scope. Omit to search all indexed repos." },
    limit: { type: "number", description: "Max flows returned, highest-scoring first (default 20)." },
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
    description: "Answers a question about a codebase with an assembled call subgraph, not a ranked list. It retrieves seeds, then walks call_edges out from them and ranks every symbol by how many seeds converge on it — so one call returns the symbol that matched AND the machinery around it (what it calls, what calls it, where state is persisted, which tests cover it), each with a copy-pasteable repo/path:line anchor. The top-ranked few carry verbatim on-disk source; the rest carry anchor + graph. This is the call that replaces reading an outline, picking a name out of it, and searching again for that name. Preferred over grep/Grep/Glob for anything conceptual. Retrieval seeds may carry a 'distinctiveness' band (high/medium/low): how unusual that seed's similarity is against a random-chunk baseline, NOT a probability that it answers the question — a hub symbol (base class, shared util) can band high while being the wrong hit, and a correct hit in a small or narrowly-worded repo can band low. Use it to notice a surprisingly weak top hit, not to skip verifying a result.",
    inputSchema: SEARCH_SCHEMA,
    annotations: { title: "Assembled code search", readOnlyHint: true },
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
    description: "Structural symbol listing (no model load, no embedding round-trip — the cheapest call here). Use it to locate a symbol you can already name, instead of spending a search on it. Query by leaf name, kind, path glob, or language. Pattern: exact name/namePath; % = SQL LIKE wildcard, which ALSO matches the symbol's signature — so `%machId%` finds `func set(machId: String)`, whose name is just `set`. Use a %-pattern when the thing you know is a parameter or type rather than the symbol's own name. Results are ordered src before test, name matches before signature-only matches. Returns repo/path:line anchors.",
    inputSchema: SYMBOLS_SCHEMA,
    annotations: { title: "Symbol listing", readOnlyHint: true },
  },
  {
    name: INSPECT_TOOL,
    description: "Batched follow-up on handles from search(detail=preview): resolves each independently and returns the full block (source + 1-hop graph) search would have shown for it, in one round trip instead of one call per handle. A handle that no longer resolves doesn't fail the batch — its entry reports moved/changed/gone instead of a block.",
    inputSchema: INSPECT_SCHEMA,
    annotations: { title: "Batched handle inspect", readOnlyHint: true },
  },
  {
    name: FLOWS_TOOL,
    description: "Cross-repo contract flows: routes (OpenAPI), RPC methods (.proto), GraphQL operations, and schema types declared in one repo and lexically referenced in another, ranked by how many repos a token spans. Use for 'where else is this route/RPC used' or 'what depends on this API' questions across a fleet. `declares` locations are the schema source; `uses` locations are a lexical proposal (a literal match on the route's static segments or an rpc/graphql leaf name in application code) — verify before treating one as a proven call site. Requires indexed .proto/.graphql/OpenAPI files; returns nothing otherwise.",
    inputSchema: FLOWS_SCHEMA,
    annotations: { title: "Cross-repo contract flows", readOnlyHint: true },
  },
];

export const INSTRUCTIONS = `Pick by question shape. Conceptual or cross-file: search. A symbol you can already name: symbols (no model load, cheapest). Exact literal string: grep. A known file: Read.

Scope to the current repo: pass repos with just the current project unless the user asks about others or "all repos". Unscoped search drifts into unrelated repos.

Ask ONE question, in prose. search seeds on it, then walks the call graph out from those seeds and ranks by how many converge. So "how does PIN blocking work" beats a pile of guessed identifiers — keyword-stuffing degrades the seed. Two unrelated things are two calls, not one padded call. Widen with depth (default 2; 3 for blast radius), not with more words.

What comes back is an assembled subgraph, not a ranked list: the matching symbols plus their callers, callees and covering tests, each with a repo/path:line anchor. That IS the answer — do not spend another search on a name you can already see in it, or grep to confirm an anchor it gave you.

Two kinds of block, and confusing them is a correctness bug:
- with a fenced body: verbatim, current on-disk source. Treat each block as a Read you have already performed — do not re-open that file. Truncated bodies carry a continuation hint.
- marked [outline]: no source. Cite its anchor freely, but do NOT describe what a symbol does from its name and anchor alone — Read the anchor if it matters.
refs (called by / calls / also defined / covered by) and via are answers with file:line, not files to open. "(this file:N)" is the block's own file; an "(external)" callee has no local definition, so do not chase it.

full=true puts source on every block; rarely the right first call.

Readiness: search self-reports. Code 20 → run codeseekr setup; 30 → codeseekr index <path>. (0 ready, 10 bad platform, 40 stale → reindex, 50 model mismatch → reset.) Search auto-refreshes; index is idempotent.

Match effort to the question. "How does X work", "where is X": one call. "What would it take", "what breaks if I change X", "is X wired up": raise depth, then treat the result as a hypothesis and VERIFY each load-bearing claim — does that binding actually exist. Separate verified from inferred; never report a percent-done or a "just flip X" without confirming X exists. Cheap point-lookups (symbols, a grep, one Read) are expected here and do not violate the contract.`;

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

export function formatInspectResult(entries: InspectEntry[]): string {
  return formatInspect(entries);
}

export function formatFlowsResult(flows: Flow[]): string {
  return formatFlows(flows);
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
