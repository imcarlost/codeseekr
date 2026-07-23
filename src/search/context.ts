import type { SearchResult, StoredSymbol } from "../types.js";
import type { Store } from "../storage/store.js";
import type { HybridSearch } from "./hybrid.js";
import { resolveCallee } from "./resolve.js";

/** Options for the `context` verb. */
export interface ContextOptions {
  /** Hits to enrich (default 3, clamped to 10). */
  limit?: number;
  /** Restrict to these repo names (same semantics as search). */
  repos?: string[];
  /** Max caller groups per hit (default 5; 0 disables the callers leg). */
  callers?: number;
  /** Max callees per hit (default 5; 0 disables the callees leg). */
  callees?: number;
}

/** A lean symbol reference (no chunk body) used for definitions and callees. */
export interface SymbolRef {
  name: string;
  namePath: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  kind: string;
  signature?: string;
  repo: string;
}

/** One grouped caller of the hit's symbol. */
export interface CallerRef {
  /** Enclosing definition at the call site; null = top level. */
  callerNamePath: string | null;
  relPath: string;
  absPath: string;
  /** First call line within the group. */
  line: number;
  /** Number of call sites in this (caller, file) group. */
  count: number;
}

/** A callee referenced within the hit's line range. */
export interface CalleeRef {
  name: string;
  line: number;
  /** Resolved local definition; absent = external (stdlib/dependency/unknown). */
  definition?: SymbolRef;
}

/** One enriched hit: the search result plus its 1-hop structural blast radius. */
export interface ContextHit {
  hit: SearchResult;
  /** Other definitions of the same leaf name in the hit's repo (overloads, impls). */
  definitions: SymbolRef[];
  callers: CallerRef[];
  callees: CalleeRef[];
  /** Present only when a cap was hit; the value is the cap that truncated. */
  truncated?: { callers?: number; definitions?: number };
}

/** The full `codeseekr context` bundle. One flat list regardless of repo count. */
export interface ContextBundle {
  query: string;
  hits: ContextHit[];
  /** Present only when the search ran without its dense arm (same token as search's stderr mode). */
  degraded?: "keyword-only";
  hint?: string;
}

const DEFAULT_HITS = 3;
const MAX_HITS = 10;
const DEFAULT_CALLERS = 5;
const DEFAULT_CALLEES = 5;
const DEFINITIONS_CAP = 5;

/**
 * `codeseekr context`: one call that answers "what is this and what breaks if I
 * change it" — a semantic search plus, per hit, the symbol's other definitions,
 * grouped callers, and resolved callees. 1-hop by design: depth explosion is
 * the failure mode this verb exists to avoid. Enrichment never leaves the
 * hit's own repo.
 */
export async function buildContext(
  store: Store,
  searcher: HybridSearch,
  query: string,
  opts: ContextOptions = {},
): Promise<ContextBundle> {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_HITS, 1), MAX_HITS);
  const callerCap = opts.callers ?? DEFAULT_CALLERS;
  const calleeCap = opts.callees ?? DEFAULT_CALLEES;

  const degraded = searcher.isDegraded("hybrid");
  const results = await searcher.search(query, { limit, repos: opts.repos });

  const hits: ContextHit[] = results.map((hit) => enrichHit(store, hit, callerCap, calleeCap));

  const bundle: ContextBundle = { query, hits };
  if (degraded) {
    bundle.degraded = "keyword-only";
    bundle.hint =
      "index has no embeddings yet — ranking is BM25-only; run `codeseekr index` to finish phase 2 (structural enrichment is unaffected)";
  }
  return bundle;
}

/** Enrich one hit with its 1-hop structural neighborhood (inside its repo). */
function enrichHit(
  store: Store,
  hit: SearchResult,
  callerCap: number,
  calleeCap: number,
): ContextHit {
  const out: ContextHit = { hit, definitions: [], callers: [], callees: [] };
  // Gap/plaintext chunks carry no symbol — emit the hit with empty arrays.
  if (!hit.symbol) return out;

  const leaf = hit.symbol.split(".").pop()!;
  const repoIds = [hit.repoId];
  const truncated: { callers?: number; definitions?: number } = {};

  // Other definitions of the leaf (overloads, protocol impls), self excluded.
  // Fetch cap+1 so an over-full result flags ambiguity via `truncated`.
  const defs = store
    .getSymbolsByName(leaf, repoIds, DEFINITIONS_CAP + 2)
    .filter((s) => !isSelf(s, hit));
  if (defs.length > DEFINITIONS_CAP) truncated.definitions = DEFINITIONS_CAP;
  out.definitions = defs.slice(0, DEFINITIONS_CAP).map(toSymbolRef);

  if (callerCap > 0) {
    // Grouped by (caller, file), most call sites first; the +1 row only sets
    // the truncation flag.
    const groups = store.getCallersOf(leaf, repoIds, callerCap + 1);
    if (groups.length > callerCap) truncated.callers = callerCap;
    out.callers = groups.slice(0, callerCap).map((g) => ({
      callerNamePath: g.callerNamePath,
      relPath: g.relPath,
      absPath: g.absPath,
      line: g.line,
      count: g.count,
    }));
  }

  if (calleeCap > 0) {
    const edges = store.getCallEdgesInRange(
      hit.repoId,
      hit.relPath,
      hit.startLine,
      hit.endLine,
      calleeCap,
    );
    out.callees = edges.map((e) => {
      const ref: CalleeRef = { name: e.calleeName, line: e.line };
      // Resolve to a local definition: same file, then same module, then
      // repo-unique; an unresolved/ambiguous callee is treated as external and
      // carries no definition, so agents don't over-trust name-based edges.
      const defs = store.getSymbolsByName(e.calleeName, repoIds, DEFINITIONS_CAP);
      const local = resolveCallee(defs, hit.relPath);
      if (local) ref.definition = toSymbolRef(local);
      return ref;
    });
  }

  if (truncated.callers !== undefined || truncated.definitions !== undefined) {
    out.truncated = truncated;
  }
  return out;
}

/** A stored symbol is the hit itself when it names the same span in the same file. */
function isSelf(s: StoredSymbol, hit: SearchResult): boolean {
  return (
    s.relPath === hit.relPath &&
    s.startLine >= hit.startLine &&
    s.endLine <= hit.endLine &&
    (s.namePath === hit.symbol || s.name === hit.symbol)
  );
}

function toSymbolRef(s: StoredSymbol): SymbolRef {
  return {
    name: s.name,
    namePath: s.namePath,
    relPath: s.relPath,
    absPath: s.absPath,
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    ...(s.signature ? { signature: s.signature } : {}),
    repo: s.repoName,
  };
}
