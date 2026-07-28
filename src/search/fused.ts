import fs from "node:fs";
import type { StoredSymbol, CodeseekrConfig } from "../types.js";
import type { Store } from "../storage/store.js";
import type { HybridSearch, SearchMode } from "./hybrid.js";
import { resolveCallee } from "./resolve.js";
import { pathClass } from "./pathClass.js";
import { traverse, type GraphNode, type Provenance, type Seed } from "./traverse.js";
import { bandFor, cosineSimilarity, zScore, type Band, type BandThresholds } from "./calibrate.js";
import { handleFor, resolveHandle, type ResolveStatus } from "./handles.js";
import { logInspect } from "../telemetry.js";
import type { SearchResult } from "../types.js";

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
  /**
   * "preview" trades the subgraph's call-graph refs (callers/callees/tests/
   * definitions) and source for a minimal per-block pointer: location, band,
   * evidence, a signature or short span, and a handle for follow-up via
   * `inspect`. For a caller that wants to look at many candidates before
   * committing to reading any of them in full. Mutually exclusive with
   * `full` in effect — when both are set, `preview` wins (nothing to attach
   * "full" source to once refs and bodies are stripped).
   */
  detail?: "full" | "preview";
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
  /**
   * Preview-mode-only fields (opts.detail === "preview"). `handle` is absent
   * only when the block has no chunk to hash (a gap block, or a pre-upgrade
   * row with no stored content_hash) — pass it to `inspect` for the full
   * block. `evidence` names which retriever(s) surfaced this seed; absent on
   * traversed (hop >= 1) symbols, which were never scored against the query.
   * `preview` is the symbol's signature, or (absent one) its first couple of
   * source lines — enough to judge relevance without the full body.
   */
  handle?: string;
  evidence?: ("dense" | "sparse")[];
  preview?: string;
  /** Distinct seeds that route through this symbol (the convergence signal). */
  reachedBy: number;
  /**
   * Relationship to the matched seeds, present on traversed (hop > 0) blocks:
   * `caller` transitively calls a match, `callee` is transitively called by
   * one, `mixed` was reached along conflicting directions. Derived from the
   * `via` lineage, so it is a statement about the walked edges, not a guess.
   */
  role?: BlockRole;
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

export type BlockRole = "caller" | "callee" | "mixed";

/** All blocks of one file, in line order. */
export interface FusedFileGroup {
  repo: string;
  relPath: string;
  absPath: string;
  blocks: FusedBlock[];
}

/** One side of a cross-repo relatedness pair: a matched block's anchor. */
export interface RelatedRef {
  repo: string;
  relPath: string;
  startLine: number;
  symbol?: string;
}

/**
 * Two matched blocks from different repos whose embeddings sit unusually
 * close — likely counterparts (the same feature implemented per platform, a
 * client and its server, a shared contract). Banded by how many standard
 * deviations the pair's similarity sits above a random-chunk baseline, and
 * like distinctiveness it is NOT a probability: the band says "this
 * similarity would be rare by chance", nothing more. Verify before relying
 * on it — shared vocabulary alone can put a pair in the hedged band.
 */
export interface RelatedMatch {
  a: RelatedRef;
  b: RelatedRef;
  band: "high" | "medium";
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
/**
 * Shared trailer describing the sectioned rendering: one section per repo,
 * matches split from the traversed context by call direction, and the
 * cross-repo related pairs. Appended to every contract because the shape is
 * the same regardless of how much source shipped.
 */
const SECTIONS_CONTRACT =
  " Output is grouped per repo: matches first, then callers (code that transitively calls the matches) and calls (code the matches transitively call). A related: line pairs matches across repos whose embeddings are unusually close — a lead to verify, not a probability.";

export const OUTPUT_CONTRACT =
  "Each block below is verbatim, current on-disk source. Treat each block as a Read you have already performed — do not re-open these files. Truncated blocks carry a continuation hint; refs (called by / calls / also defined) are answers, not files to open." +
  SECTIONS_CONTRACT;

export const OUTLINE_CONTRACT =
  "Outline only — no source below. Each entry locates a symbol (file:line, verbatim from the index) and maps its 1-hop call graph. To read code, either Read the anchor directly or re-run this search with full (CLI: --full) to get the same blocks with bodies attached. The refs (called by / calls / also defined) are answers with file:line, not files to open." +
  SECTIONS_CONTRACT;

/**
 * `detail: "preview"` — no source, no call-graph refs, one entry per matched
 * symbol: location, band, evidence, a signature or short span, and a handle.
 * The handle is a self-describing pointer (not a result-set id): pass any
 * subset of them to `inspect` in one batched call to get those specific
 * blocks back with source and the full 1-hop graph, instead of paying for
 * every candidate's refs up front. `distinctiveness` bands are NOT a
 * probability of relevance — only how unusual a hit's similarity is against
 * a random-chunk baseline.
 */
export const PREVIEW_CONTRACT =
  "Preview — no source, no call graph. Each entry locates a matched symbol (file:line) with a handle. Call inspect with a batch of handles to get those specific blocks back with source and their 1-hop graph in one round trip, instead of paying for every candidate up front. A distinctiveness band is NOT a probability of relevance — only how unusual the hit's similarity is against a baseline." +
  SECTIONS_CONTRACT;

/**
 * The default: an assembled subgraph, part source and part outline. The split
 * is the whole point (source where the logic is, anchors everywhere else), so
 * the contract has to name it rather than make a blanket claim about "blocks".
 */
export const SUBGRAPH_CONTRACT =
  "Assembled call subgraph, not a ranked list: the symbols that matched plus what they call and what calls them, ranked by how many matches converge on each. Blocks with a fenced body are verbatim, current on-disk source — treat those as Reads you have already performed. Blocks marked [outline] carry no source: Read the anchor or re-run with full (CLI: --full). `via` names the edge that pulled a symbol in; refs (called by / calls / also defined) are answers with file:line, not files to open." +
  SECTIONS_CONTRACT;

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
  /** Cross-repo relatedness between matched blocks; absent when none qualify. */
  related?: RelatedMatch[];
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
  // Retrieve past the display limit so cross-repo relatedness is not gated by
  // how many results the caller asked to see. Pairs only form between matched
  // symbols, so at limit 5 a genuine counterpart is invisible whenever one of
  // its two halves ranks 6th. Widening costs nothing in retrieval — the RRF
  // pipeline already fuses `search.candidates` (50) before cutting — only the
  // extra vectors relatedness itself fetches.
  const hits = await searcher.search(query, {
    limit: Math.max(limit, RELATED_CANDIDATES),
    repos: opts.repos,
    mode,
  });

  const candidates: Seed[] = hits.map((hit) => ({
    hit,
    symbol: store.getEnclosingSymbol(hit.repoId, hit.relPath, hit.startLine, hit.endLine),
  }));
  // Only the requested top slice grows the subgraph; the rest exist purely as
  // relatedness candidates and never appear as blocks.
  const seeds: Seed[] = candidates.slice(0, limit);

  const nodes = traverse(store, seeds, {
    depth,
    fanout: tcfg.fanout,
    decay: tcfg.decay,
    budget: budgetFor(tcfg.budget, tcfg.depth, depth, limit),
    docPenalty: cfg.search.docPenalty,
    testPenalty: cfg.search.testPenalty,
  });

  const preview = opts.detail === "preview";

  // Source goes to the highest-scoring symbols, which after traversal means the
  // ones the graph converges on, not merely the ones a retriever liked.
  // Preview never carries source — that's the whole trade for skipping refs.
  const bodyBudget = preview ? 0 : opts.full ? nodes.length : Math.min(tcfg.bodies, nodes.length);
  const withBody = new Set(nodes.slice(0, bodyBudget).map((n) => n.key));

  const roles = classifyRoles(nodes);

  const groups = new Map<string, FusedFileGroup>();
  for (const node of nodes) {
    const block = buildBlock(store, node, caps, withBody.has(node.key), cfg.search.distinctiveness.thresholds, preview);
    const role = roles.get(node.key);
    if (role && role !== "match") block.role = role;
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
    contract: preview
      ? PREVIEW_CONTRACT
      : sourced === 0
        ? OUTLINE_CONTRACT
        : sourced === blocks.length
          ? OUTPUT_CONTRACT
          : SUBGRAPH_CONTRACT,
    outline: sourced === 0,
    depth,
    seeds: seeds.length,
    files,
  };
  const related = crossRepoRelated(store, candidates);
  if (related.length > 0) out.related = related;
  if (degraded) {
    out.degraded = "keyword-only";
    out.hint =
      "index has no embeddings yet — ranking is BM25-only; run `codeseekr index` to finish phase 2 (structural enrichment is unaffected)";
  }
  return out;
}

/**
 * Classify each traversed node's relationship to the matched seeds by
 * propagating direction along its provenance lineage: a symbol that
 * (transitively) calls a match is a `caller`, one the matches (transitively)
 * call is a `callee`, and one reached along conflicting directions is
 * `mixed`. Traversal never crosses repos, so a parent is looked up within the
 * node's own repo. Level-synchronous like the traversal itself: parents are
 * classified before their children.
 */
function classifyRoles(nodes: GraphNode[]): Map<string, "match" | BlockRole> {
  const byName = new Map<string, string>();
  for (const n of nodes) {
    if (n.symbol) byName.set(`${n.repoId}\0${n.symbol.namePath}\0${n.relPath}`, n.key);
  }
  const roles = new Map<string, "match" | BlockRole>();
  for (const n of nodes) if (n.hop === 0) roles.set(n.key, "match");
  for (const n of [...nodes].sort((a, b) => a.hop - b.hop)) {
    if (n.hop === 0) continue;
    let role: BlockRole | undefined;
    for (const v of n.via) {
      const parentKey = byName.get(`${n.repoId}\0${v.from}\0${v.fromRelPath}`);
      const parentRole = parentKey ? roles.get(parentKey) : undefined;
      if (!parentRole) continue;
      // `calls` = this node invokes the parent, i.e. it sits on the caller
      // side of that edge; `called-by` puts it on the callee side.
      const edge: BlockRole = v.direction === "calls" ? "caller" : "callee";
      const candidate: BlockRole = parentRole === "match" ? edge : parentRole === edge ? parentRole : "mixed";
      role = role === undefined || role === candidate ? candidate : "mixed";
    }
    roles.set(n.key, role ?? "mixed");
  }
  return roles;
}

/** Pairs surfaced per result — relatedness is a pointer, not a second result list. */
const RELATED_CAP = 6;

/**
 * Matched symbols considered for cross-repo pairing, independent of how many
 * the caller asked to display. Pair count grows quadratically with this, so a
 * default-sized search goes from 6 candidate pairs to ~100 — which is the
 * point: a counterpart whose other half ranked 6th was previously unreachable
 * at any threshold. A pair may therefore name a symbol that is not among the
 * rendered blocks; consumers resolve those by anchor (repo/relPath/startLine),
 * which every pair carries for exactly this reason.
 */
const RELATED_CANDIDATES = 20;

/**
 * Standard deviations above the null mean at which a cross-repo pair is called
 * strongly related, and the floor below which it is not reported at all.
 *
 * Measured, not guessed. Across a labeled sweep (genuine counterpart queries —
 * the same feature per platform — versus deliberately mismatched repo
 * pairings), z >= 5 admitted 9/27 genuine pairs and 0/18 mismatched, while
 * z >= 4 admitted 15/27 genuine against 2/18 mismatched. So 5 is the
 * confident band and 4 the hedged one; below that the pairs are dominated by
 * shared vocabulary ("transfer" in an icon name next to a transfer screen)
 * rather than a real counterpart relationship.
 */
const RELATED_Z_HIGH = 5;
const RELATED_Z_MEDIUM = 4;

/**
 * Cross-repo relatedness between matched blocks: for every pair of seeds from
 * different repos, how far their embedding similarity sits above what that
 * similarity looks like by chance.
 *
 * Deliberately NOT `percentileRank` (which distinctiveness uses): both blocks
 * already matched the same query, so both clear every random-chunk baseline
 * and the percentile pins at 1.0 for real counterparts and coincidences
 * alike. The z-score keeps resolving out in that tail. Each side is scored
 * against the OTHER repo's null sample and the pair takes the weaker of the
 * two, so one repo's dense embedding neighborhood cannot inflate a pair on
 * its own. Chunk-to-chunk cosine needs no query vector, so this works in
 * keyword mode too, as long as the chunks themselves are embedded.
 */
function crossRepoRelated(store: Store, seeds: Seed[]): RelatedMatch[] {
  if (new Set(seeds.map((s) => s.hit.repoId)).size < 2) return [];
  const globalSample = store.getVectorSampleIds();
  if (!globalSample || globalSample.length === 0) return [];

  const vectors = store.getEmbeddings(seeds.map((s) => s.hit.id));

  // A repo's sample vectors are the same for every hit scored against them, so
  // they are read once per repo rather than once per (hit, repo). Reading them
  // per hit meant widening the candidate set multiplied database work instead
  // of arithmetic — the dominant cost by far, since each read deserializes
  // hundreds of blobs.
  const sampleCache = new Map<number | "global", { key: number | "global"; vecs: number[][] }>();
  const sampleFor = (repoId: number) => {
    const ids = store.getRepoVectorSampleIds(repoId);
    const key: number | "global" = ids ? repoId : "global";
    let entry = sampleCache.get(key);
    if (!entry) {
      entry = { key, vecs: [...store.getEmbeddings(ids ?? globalSample).values()] };
      sampleCache.set(key, entry);
    }
    return entry;
  };

  // Cosines against that sample do depend on the hit, so they are cached per
  // (hit, whichever sample was chosen) — two repos falling back to the global
  // sample share one computation.
  const nullCache = new Map<string, number[]>();
  const nullFor = (chunkId: number, vec: number[], otherRepoId: number): number[] => {
    const sample = sampleFor(otherRepoId);
    const key = `${chunkId}:${sample.key}`;
    let cosines = nullCache.get(key);
    if (!cosines) {
      cosines = sample.vecs.map((v) => cosineSimilarity(vec, v));
      nullCache.set(key, cosines);
    }
    return cosines;
  };

  // Anchored exactly as `traverse` anchors a seed node, so a pair pointing at a
  // displayed match resolves to that block rather than to a near-miss line.
  const ref = (s: Seed): RelatedRef => ({
    repo: s.hit.repoName,
    relPath: s.hit.relPath,
    startLine: s.symbol?.startLine ?? s.hit.startLine,
    ...(s.symbol?.namePath ?? s.hit.symbol ? { symbol: s.symbol?.namePath ?? s.hit.symbol } : {}),
  });

  const scored: Array<{ pair: RelatedMatch; z: number }> = [];
  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      const a = seeds[i];
      const b = seeds[j];
      if (a.hit.repoId === b.hit.repoId) continue;
      const va = vectors.get(a.hit.id);
      const vb = vectors.get(b.hit.id);
      if (!va || !vb) continue;
      const sim = cosineSimilarity(va, vb);
      const z = Math.min(
        zScore(sim, nullFor(a.hit.id, va, b.hit.repoId)),
        zScore(sim, nullFor(b.hit.id, vb, a.hit.repoId)),
      );
      if (z < RELATED_Z_MEDIUM) continue;
      scored.push({ pair: { a: ref(a), b: ref(b), band: z >= RELATED_Z_HIGH ? "high" : "medium" }, z });
    }
  }
  scored.sort((x, y) => y.z - x.z);
  return scored.slice(0, RELATED_CAP).map((x) => x.pair);
}

/** One handle's outcome: its resolution status and, when found, the full block. */
export interface InspectEntry {
  handle: string;
  status: ResolveStatus;
  repo?: string;
  relPath?: string;
  absPath?: string;
  block?: FusedBlock;
}

export interface InspectOptions {
  /** Lift the caller/callee/definition caps (same meaning as search's `full`). */
  full?: boolean;
  maxBlockLines?: number;
}

/**
 * Batched follow-up on specific handles from a `preview` search (or from any
 * prior full block's own handle, once minted): resolve each independently,
 * then build the SAME full block `search` would — source plus 1-hop graph —
 * via `buildBlock`, unchanged. No cross-handle traversal or convergence
 * scoring: each handle was chosen deliberately, so inspect answers exactly
 * what was asked for, nothing pulled in besides it. A handle that fails to
 * resolve does not fail the batch; its entry just carries `status: "gone"`
 * and no block.
 */
export function inspectHandles(
  store: Store,
  cfg: CodeseekrConfig,
  handles: string[],
  opts: InspectOptions = {},
): InspectEntry[] {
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

  if (cfg.search.telemetry.enabled) logInspect(cfg.dataDir, handles);

  return handles.map((raw): InspectEntry => {
    const resolved = resolveHandle(store, raw);
    const sym = resolved.symbol;
    if (!sym) return { handle: raw, status: resolved.status };

    // A synthetic hop-0 seed anchored at the resolved symbol — same shape
    // `traverse` already knows how to consume, at depth 0 so it does nothing
    // but wrap the seed into a GraphNode (no expansion: inspect answers
    // exactly the handles given, not a subgraph grown from them).
    const hit: SearchResult = {
      id: -1,
      repoId: sym.repoId,
      repoName: sym.repoName,
      relPath: sym.relPath,
      absPath: sym.absPath,
      language: sym.language,
      startLine: sym.startLine,
      endLine: sym.endLine,
      symbol: sym.namePath,
      kind: sym.kind,
      // Live-file read is the primary path in buildBlock/readBody; this only
      // backstops the rare case where the file vanished between resolution
      // and the read.
      content: store.getChunkContent(sym.repoId, sym.relPath, sym.startLine) ?? "",
      score: 1,
    };
    const [node] = traverse(store, [{ hit, symbol: sym }], {
      depth: 0,
      fanout: 0,
      decay: 0,
      budget: 1,
      docPenalty: 1,
      testPenalty: 1,
    });
    const block = buildBlock(store, node, caps, true, cfg.search.distinctiveness.thresholds);
    return { handle: raw, status: resolved.status, repo: sym.repoName, relPath: sym.relPath, absPath: sym.absPath, block };
  });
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
  previewMode = false,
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

  if (previewMode) {
    if (symbolPath) block.handle = handleFor(store, node.repoName, repoId, relPath, startLine, symbolPath);
    if (node.hop === 0 && node.seedHit) {
      const evidence: NonNullable<FusedBlock["evidence"]> = [];
      if (node.seedHit.denseRank !== undefined) evidence.push("dense");
      if (node.seedHit.bm25Rank !== undefined) evidence.push("sparse");
      if (evidence.length > 0) block.evidence = evidence;
    }
    block.preview =
      node.symbol?.signature ?? readBody(node.absPath, startLine, symbolEndLine, 2, node.seedHit?.content)?.body;
    // No graph refs in preview — that's the trade `inspect` exists to undo
    // for the specific handles a caller actually wants.
    return block;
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
    const defs = store.getSymbolsByName(e.calleeName, repoIds, DEFINITIONS_CAP + 2, relPath);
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
