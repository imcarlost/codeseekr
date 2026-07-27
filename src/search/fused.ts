import fs from "node:fs";
import type { StoredSymbol, CodeseekrConfig } from "../types.js";
import type { Store } from "../storage/store.js";
import type { HybridSearch, SearchMode } from "./hybrid.js";
import { resolveCallee } from "./resolve.js";
import { pathClass } from "./pathClass.js";
import { traverse, type GraphNode, type Provenance, type Seed } from "./traverse.js";
import { bandFor, type Band, type BandThresholds } from "./calibrate.js";

export type { Provenance } from "./traverse.js";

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

/** One grouped caller of a block's symbol. */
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

/** A callee referenced within a block's line range. */
export interface CalleeRef {
  name: string;
  line: number;
  /** Resolved local definition; absent = external (stdlib/dependency/unknown). */
  definition?: SymbolRef;
}

/** Options for the graph-assembled search that backs the `search` verb. */
export interface FusedOptions {
  /** Retrieval seeds pulled before traversal (default 5). */
  limit?: number;
  /** Restrict to these repo names (same semantics as search). */
  repos?: string[];
  /** Retriever mode (hybrid | semantic | keyword). */
  mode?: SearchMode;
  /**
   * Call-graph hops expanded from each seed. Defaults to the configured depth
   * (2). 0 disables traversal and returns pure retrieval hits.
   */
  depth?: number;
  /** Override the configured per-block line cap (0 = uncapped). Bodies only. */
  maxBlockLines?: number;
  /**
   * Attach verbatim source to **every** symbol in the subgraph. The default
   * already carries source for the highest-scoring few (see
   * `search.traversal.bodies`) and leaves the rest as outline; `full` lifts
   * that tier and every per-block graph cap.
   */
  full?: boolean;
}

/** Test-coverage annotation for one block, derived from its test-file callers. */
export interface CoverageInfo {
  covered: boolean;
  /** Call sites in test-classed files, grouped by (caller, file). */
  tests: CallerRef[];
}

/**
 * One symbol in the assembled subgraph, with its 1-hop call graph attached.
 * A block is either a retrieval seed (`hop: 0`) or a symbol the traversal
 * reached from one; the highest-scoring few carry verbatim source and the rest
 * are outline.
 */
export interface FusedBlock {
  /** Dotted name path of the enclosing symbol (chunk symbol when no enclosure). */
  symbol?: string;
  kind: string;
  language: string;
  /** 1-based inclusive line span of the symbol (of the emitted body when present). */
  startLine: number;
  endLine: number;
  /**
   * Verbatim, current on-disk source of the symbol (possibly truncated).
   * Absent on outline blocks, which carry the anchor and graph only.
   */
  body?: string;
  /** Present when the body was cut at the line cap. */
  truncated?: { atLine: number; symbolEndLine: number; hint: string };
  /** Assembled score: retrieval score for seeds, decayed inflow beyond them. */
  score: number;
  /** Call-graph distance from the nearest retrieval seed. 0 = the seed itself. */
  hop: number;
  /**
   * How unusual this seed's dense-arm similarity is against the background
   * null (0-1). Not a probability of relevance — see search/calibrate.ts.
   * Only ever present on hop-0 blocks (retrieval seeds); traversed symbols
   * were never scored against a query, so there is nothing to band.
   */
  distinctiveness?: number;
  band?: Band;
  /** Distinct seeds that route through this symbol (the convergence signal). */
  reachedBy: number;
  /** The edges that pulled this symbol in. Empty on seeds. */
  via: Provenance[];
  /** Non-test callers, grouped by (caller, file), most call sites first. */
  callers: CallerRef[];
  coverage: CoverageInfo;
  /** Callees within the symbol's range, resolved same-file → same-module. */
  callees: CalleeRef[];
  /** Other definitions of the same leaf name (overloads, protocol impls). */
  definitions: SymbolRef[];
}

/** All blocks of one file, in line order. */
export interface FusedFileGroup {
  repo: string;
  relPath: string;
  absPath: string;
  blocks: FusedBlock[];
}

/**
 * The output contract shipped inside every result. Picking the wrong one is a
 * correctness bug: an agent told it is holding source it was never given will
 * answer from an anchor line alone. So the contract states which blocks carry
 * source, and every block self-declares in the rendering.
 *
 * All three keep the graph refs framed as answers rather than as files to
 * open — that part is true regardless of how much source shipped.
 */
export const OUTPUT_CONTRACT =
  "Each block below is verbatim, current on-disk source. Treat each block as a Read you have already performed — do not re-open these files. Truncated blocks carry a continuation hint; refs (called by / calls / also defined) are answers, not files to open.";

export const OUTLINE_CONTRACT =
  "Outline only — no source below. Each entry locates a symbol (file:line, verbatim from the index) and maps its 1-hop call graph. To read code, either Read the anchor directly or re-run this search with full (CLI: --full) to get the same blocks with bodies attached. The refs (called by / calls / also defined) are answers with file:line, not files to open.";

/**
 * The default: an assembled subgraph, part source and part outline. The split
 * is the whole point (source where the logic is, anchors everywhere else), so
 * the contract has to name it rather than make a blanket claim about "blocks".
 */
export const SUBGRAPH_CONTRACT =
  "Assembled call subgraph, not a ranked list: the symbols that matched plus what they call and what calls them, ranked by how many matches converge on each. Blocks with a fenced body are verbatim, current on-disk source — treat those as Reads you have already performed. Blocks marked [outline] carry no source: Read the anchor or re-run with full (CLI: --full). `via` names the edge that pulled a symbol in; refs (called by / calls / also defined) are answers with file:line, not files to open.";

/** The assembled search bundle. */
export interface FusedResult {
  query: string;
  contract: string;
  /** True when no block carries source at all. Drives the rendering. */
  outline: boolean;
  /** Hops expanded from the retrieval seeds (0 = traversal disabled). */
  depth: number;
  /** Retrieval seeds the subgraph was grown from. */
  seeds: number;
  files: FusedFileGroup[];
  degraded?: "keyword-only";
  hint?: string;
}

const DEFAULT_LIMIT = 5;
const CALLER_CAP = 5;
const CALLEE_CAP = 5;
const DEFINITIONS_CAP = 3;
/**
 * A leaf with more definitions than this is hyper-common (`__init__`, `main`,
 * `cli`): its "also defined" list is noise, not overloads/protocol impls, so
 * it is suppressed entirely.
 */
const DEFINITIONS_NOISE_LIMIT = 6;
/**
 * In `--full` the per-block graph caps are lifted to this generous bound. Still
 * finite: a hot leaf with hundreds of callers is noise, not signal, even in the
 * exhaustive view.
 */
const FULL_CAP = 50;

/** Per-block output budgets, tightened by default and lifted by `--full`. */
interface BlockCaps {
  /** Body line cap; 0 = uncapped. Only consulted for body-bearing blocks. */
  maxLines: number;
  callers: number;
  callees: number;
  definitions: number;
  /** Suppress the "also defined" list for hyper-common leaves (off in `--full`). */
  suppressCommonDefinitions: boolean;
}

/**
 * Graph-assembled search. Retrieval picks seeds; traversal grows them into the
 * subgraph that actually answers the question.
 *
 * The old shape was a ranked list of chunks, and it put the multi-hop work on
 * the caller: read an outline, pick a name out of it, spend another search on
 * that name, repeat. Ranking carried the entire burden of being right on the
 * first try, and on a large repo it was not. Here retrieval only has to land
 * somewhere in the neighbourhood: `traverse` walks call_edges out from every
 * seed and scores by convergence, so the symbol that several seeds route
 * through surfaces even when neither retriever ranked it.
 *
 * Output is tiered rather than all-or-nothing. The top
 * `search.traversal.bodies` symbols carry verbatim on-disk source (capped at
 * cfg.search.maxBlockLines with a continuation hint, never whole files); the
 * rest carry anchor and graph. `full` promotes every block to source and lifts
 * the per-block graph caps.
 */
export async function fusedSearch(
  store: Store,
  searcher: HybridSearch,
  cfg: CodeseekrConfig,
  query: string,
  opts: FusedOptions = {},
): Promise<FusedResult> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const mode = opts.mode ?? "hybrid";
  const tcfg = cfg.search.traversal;
  const depth = Math.max(0, opts.depth ?? tcfg.depth);

  // Bodies always honour the line cap, in both tiers: an uncapped dump of a
  // whole subgraph is exactly the token blowout the tiering exists to avoid.
  // The continuation hint carries the reader past the cut.
  const caps: BlockCaps = opts.full
    ? {
        maxLines: opts.maxBlockLines ?? cfg.search.maxBlockLines,
        callers: FULL_CAP,
        callees: FULL_CAP,
        definitions: FULL_CAP,
        suppressCommonDefinitions: false,
      }
    : {
        maxLines: opts.maxBlockLines ?? cfg.search.maxBlockLines,
        callers: CALLER_CAP,
        callees: CALLEE_CAP,
        definitions: DEFINITIONS_CAP,
        suppressCommonDefinitions: true,
      };

  const degraded = searcher.isDegraded(mode);
  const hits = await searcher.search(query, { limit, repos: opts.repos, mode });

  const seeds: Seed[] = hits.map((hit) => ({
    hit,
    symbol: store.getEnclosingSymbol(hit.repoId, hit.relPath, hit.startLine, hit.endLine),
  }));

  const nodes = traverse(store, seeds, {
    depth,
    fanout: tcfg.fanout,
    decay: tcfg.decay,
    budget: budgetFor(tcfg.budget, tcfg.depth, depth, limit),
    docPenalty: cfg.search.docPenalty,
    testPenalty: cfg.search.testPenalty,
  });

  // Source goes to the highest-scoring symbols, which after traversal means the
  // ones the graph converges on, not merely the ones a retriever liked.
  const bodyBudget = opts.full ? nodes.length : Math.min(tcfg.bodies, nodes.length);
  const withBody = new Set(nodes.slice(0, bodyBudget).map((n) => n.key));

  const groups = new Map<string, FusedFileGroup>();
  for (const node of nodes) {
    const block = buildBlock(store, node, caps, withBody.has(node.key), cfg.search.distinctiveness.thresholds);
    const gk = `${node.repoId} ${node.relPath}`;
    let group = groups.get(gk);
    if (!group) {
      group = { repo: node.repoName, relPath: node.relPath, absPath: node.absPath, blocks: [] };
      groups.set(gk, group);
    }
    group.blocks.push(block);
  }

  // Files stay in rank order (first appearance, i.e. their best block); blocks
  // within a file in line order.
  const files = [...groups.values()];
  for (const g of files) g.blocks.sort((a, b) => a.startLine - b.startLine);

  // Which contract applies is a fact about what actually shipped, not about
  // which flag was passed: a `full` run whose every read failed is an outline,
  // and claiming otherwise is the single error the contract exists to prevent.
  const blocks = files.flatMap((f) => f.blocks);
  const sourced = blocks.filter((b) => b.body !== undefined).length;

  const out: FusedResult = {
    query,
    contract:
      sourced === 0
        ? OUTLINE_CONTRACT
        : sourced === blocks.length
          ? OUTPUT_CONTRACT
          : SUBGRAPH_CONTRACT,
    outline: sourced === 0,
    depth,
    seeds: seeds.length,
    files,
  };
  if (degraded) {
    out.degraded = "keyword-only";
    out.hint =
      "index has no embeddings yet — ranking is BM25-only; run `codeseekr index` to finish phase 2 (structural enrichment is unaffected)";
  }
  return out;
}

/**
 * How many symbols the assembled subgraph may hold.
 *
 * The configured budget is calibrated for the configured depth. Asking for a
 * deeper walk is asking for more of the graph, so the cap scales with it —
 * otherwise `depth: 3` costs a third ring of traversal work and then throws the
 * result away at the same cap, which is the worst of both. It never shrinks
 * below the budget, and never below the seed count the caller asked for, so
 * raising `limit` always widens the answer.
 */
export function budgetFor(budget: number, defaultDepth: number, depth: number, limit: number): number {
  const scaled = depth > defaultDepth && defaultDepth > 0
    ? Math.round((budget * depth) / defaultDepth)
    : budget;
  return Math.max(scaled, limit);
}

/**
 * Build one symbol block: the anchor, the graph refs, and source when this
 * symbol won a body slot. `sourced` is decided by the caller from the ranked
 * subgraph, so a block never reads from disk unless its source is going out.
 */
function buildBlock(
  store: Store,
  node: GraphNode,
  caps: BlockCaps,
  sourced: boolean,
  distinctivenessThresholds: BandThresholds,
): FusedBlock {
  const { startLine, endLine: symbolEndLine, relPath, repoId } = node;
  const symbolPath = node.symbol?.namePath ?? node.seedHit?.symbol;

  // Verbatim, current on-disk source. A hop-0 node can fall back to its indexed
  // chunk body when the file moved or changed shape since indexing; a traversed
  // node has no chunk to fall back to, so a failed read leaves it as outline
  // rather than inventing a body.
  const read = sourced
    ? readBody(node.absPath, startLine, symbolEndLine, caps.maxLines, node.seedHit?.content)
    : undefined;

  const block: FusedBlock = {
    symbol: symbolPath,
    kind: node.kind,
    language: node.language,
    startLine,
    endLine: read?.endLine ?? symbolEndLine,
    score: node.score,
    hop: node.hop,
    reachedBy: node.reachedBy,
    via: node.via,
    callers: [],
    coverage: { covered: false, tests: [] },
    callees: [],
    definitions: [],
  };
  if (read) block.body = read.body;
  if (read?.truncated) block.truncated = read.truncated;

  if (node.hop === 0 && node.seedHit?.distinctiveness !== undefined) {
    block.distinctiveness = node.seedHit.distinctiveness;
    block.band = bandFor(node.seedHit.distinctiveness, distinctivenessThresholds);
  }

  const leaf = symbolPath?.split(".").pop();
  if (!leaf) return block; // gap/plaintext block — no graph to attach
  const repoIds = [repoId];

  // Callers, split into production callers vs test coverage. Fetch extra so the
  // coverage split doesn't eat the production-caller budget.
  const callerGroups = store.getCallersOf(leaf, repoIds, caps.callers * 3);
  for (const g of callerGroups) {
    const ref: CallerRef = {
      callerNamePath: g.callerNamePath,
      relPath: g.relPath,
      absPath: g.absPath,
      line: g.line,
      count: g.count,
    };
    if (pathClass(g.relPath) === "test") {
      if (block.coverage.tests.length < caps.callers) block.coverage.tests.push(ref);
    } else if (block.callers.length < caps.callers) {
      block.callers.push(ref);
    }
  }
  block.coverage.covered = block.coverage.tests.length > 0;

  // Callees within the SYMBOL's range (not just the chunk), resolved
  // conservatively; unresolved/ambiguous stays external (no definition).
  const edges = store.getCallEdgesInRange(repoId, relPath, startLine, symbolEndLine, caps.callees);
  block.callees = edges.map((e) => {
    const ref: CalleeRef = { name: e.calleeName, line: e.line };
    const defs = store.getSymbolsByName(e.calleeName, repoIds, DEFINITIONS_CAP + 2);
    const local = resolveCallee(defs, relPath);
    if (local) ref.definition = toSymbolRef(local);
    return ref;
  });

  // Other definitions of the same leaf (overloads, protocol impls), self
  // excluded. By default hyper-common leaves emit nothing (see
  // DEFINITIONS_NOISE_LIMIT); `--full` lifts that suppression and the cap.
  const defsFetch = caps.suppressCommonDefinitions ? DEFINITIONS_NOISE_LIMIT + 1 : caps.definitions + 1;
  const sameLeaf = store.getSymbolsByName(leaf, repoIds, defsFetch);
  block.definitions =
    caps.suppressCommonDefinitions && sameLeaf.length > DEFINITIONS_NOISE_LIMIT
      ? []
      : sameLeaf
          .filter((s) => !(s.relPath === relPath && s.startLine === startLine))
          .slice(0, caps.definitions)
          .map(toSymbolRef);

  return block;
}

/**
 * Read `startLine..endLine` (1-based, inclusive) of a file from disk, capping
 * at `maxLines` with a continuation hint. Falls back to `fallback` (the indexed
 * chunk body) when the file cannot be read or is shorter than the range —
 * stale-index safety, never a crash. With no fallback available the block goes
 * out as outline; the one thing that must never happen is a body the caller is
 * told is current on-disk source when it is not.
 */
function readBody(
  absPath: string,
  startLine: number,
  endLine: number,
  maxLines: number,
  fallback: string | undefined,
): { body: string; endLine: number; truncated?: FusedBlock["truncated"] } | undefined {
  const bail = () => (fallback === undefined ? undefined : { body: fallback, endLine });
  let lines: string[];
  try {
    lines = fs.readFileSync(absPath, "utf8").split("\n");
  } catch {
    return bail();
  }
  if (startLine > lines.length) return bail();

  const wantEnd = Math.min(endLine, lines.length);
  const total = wantEnd - startLine + 1;
  if (maxLines > 0 && total > maxLines) {
    const cutEnd = startLine + maxLines - 1;
    return {
      body: lines.slice(startLine - 1, cutEnd).join("\n"),
      endLine: cutEnd,
      truncated: {
        atLine: cutEnd,
        symbolEndLine: wantEnd,
        hint: `truncated at line ${cutEnd} of ${wantEnd} — continue with: Read ${absPath} offset=${cutEnd + 1}`,
      },
    };
  }
  return { body: lines.slice(startLine - 1, wantEnd).join("\n"), endLine: wantEnd };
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
