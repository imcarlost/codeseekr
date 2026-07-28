import type { SearchResult, StoredSymbol } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolveCallee } from "./resolve.js";
import { pathWeight } from "./pathClass.js";

/**
 * Why a symbol is in the bundle: the edge that pulled it in. Seeds have none.
 * This is the part an agent previously reconstructed by reading an outline,
 * picking a name out of it, and spending another search on that name.
 */
export interface Provenance {
  /** Name path of the symbol we expanded from. */
  from: string;
  /** Repo-relative path of that symbol, so a cross-file edge is legible. */
  fromRelPath: string;
  /**
   * The edge, stated from the perspective of the symbol carrying this
   * provenance — which is where it gets rendered. `calls` means *this* symbol
   * calls `from`; `called-by` means `from` calls this one. Phrasing it from
   * the parent's side reads backwards everywhere it is used.
   */
  direction: "calls" | "called-by";
  /** Line of the call site. */
  line: number;
}

/** One symbol in the assembled subgraph. */
export interface GraphNode {
  /** `repoId:relPath:startLine` — stable identity across both expansions. */
  key: string;
  repoId: number;
  repoName: string;
  relPath: string;
  absPath: string;
  /** The resolved symbol. Absent only for a gap-chunk seed (no enclosure). */
  symbol?: StoredSymbol;
  startLine: number;
  endLine: number;
  kind: string;
  language: string;
  /** 0 for retrieval seeds, ≥1 for symbols reached by expansion. */
  hop: number;
  /** Assembled score: retrieval score for seeds, decayed inflow for the rest. */
  score: number;
  /**
   * How many distinct seeds reach this symbol. The convergence signal: a
   * symbol three independent seeds all route through is load-bearing even when
   * neither retriever ranked it, which is exactly the case ranking kept
   * missing.
   */
  reachedBy: number;
  /** The edges that pulled it in, best-scoring parent first. Empty for seeds. */
  via: Provenance[];
  /** The originating hit, for hop-0 nodes (body fallback when a read fails). */
  seedHit?: SearchResult;
}

export interface TraverseOptions {
  depth: number;
  fanout: number;
  decay: number;
  budget: number;
  docPenalty: number;
  testPenalty: number;
}

/** A retrieval hit paired with the symbol it resolved to. */
export interface Seed {
  hit: SearchResult;
  symbol?: StoredSymbol;
}

/** Candidate definitions fetched per callee name before conservative resolution. */
const CALLEE_DEF_FETCH = 5;
/** Candidate definitions fetched when mapping a caller's name path to a symbol. */
const CALLER_DEF_FETCH = 4;

/**
 * Expand the retrieval seeds into a connected subgraph over `call_edges`.
 *
 * Retrieval answers "which chunk reads like the query". That is rarely the
 * question: "how does X work" is answered by the symbol that matched *plus*
 * the machinery on either side of it, and an agent with only a ranked list
 * gets there by reading a name off one result and spending another search on
 * it, one round trip per hop. This does that walk in-process.
 *
 * Level-synchronous BFS: every node at hop h has its final score before it is
 * expanded to h+1, so a child's inflow reflects all of its parent's reaching
 * seeds. Scores accumulate rather than max, which is what makes convergence
 * beat rank — three weak seeds routing through one symbol outrank a single
 * strong seed that leads nowhere.
 *
 * Deliberately conservative about what counts as an edge: callees resolve
 * through `resolveCallee` (same file → same module → repo-unique, else it stays
 * external and is not traversed) and callers must map to a real enclosing
 * symbol. A confidently wrong edge is worse than a missing one, because the
 * whole point is that the caller trusts the assembled shape.
 */
export function traverse(store: Store, seeds: Seed[], opts: TraverseOptions): GraphNode[] {
  const nodes = new Map<string, GraphNode>();
  /**
   * Which seeds reach each node, identified by the seed's own node key so two
   * chunks of one symbol count as one origin rather than inflating convergence.
   */
  const reach = new Map<string, Set<string>>();
  const expanded = new Set<string>();

  const nodeKey = (repoId: number, relPath: string, startLine: number) =>
    `${repoId}:${relPath}:${startLine}`;

  for (const seed of seeds) {
    const { hit, symbol } = seed;
    const startLine = symbol?.startLine ?? hit.startLine;
    const key = nodeKey(hit.repoId, hit.relPath, startLine);
    const existing = nodes.get(key);
    if (existing) {
      // A second chunk of a symbol already seeded: keep the better score
      // rather than double-counting the same symbol's relevance.
      existing.score = Math.max(existing.score, hit.score);
      continue;
    }
    nodes.set(key, {
      key,
      repoId: hit.repoId,
      repoName: hit.repoName,
      relPath: hit.relPath,
      absPath: hit.absPath,
      symbol,
      startLine,
      endLine: symbol?.endLine ?? hit.endLine,
      kind: symbol?.kind ?? hit.kind,
      language: hit.language,
      hop: 0,
      score: hit.score,
      reachedBy: 1,
      via: [],
      seedHit: hit,
    });
    reach.set(key, new Set([key]));
  }

  let frontier = [...nodes.values()];

  for (let hop = 1; hop <= opts.depth && frontier.length > 0; hop++) {
    const next = new Map<string, GraphNode>();

    /**
     * Add or reinforce a node discovered at this hop. `share` is the parent's
     * outflow split across its resolved edges (see `expand`).
     */
    const visit = (sym: StoredSymbol, parent: GraphNode, prov: Provenance, share: number): void => {
      const key = nodeKey(sym.repoId, sym.relPath, sym.startLine);
      if (key === parent.key) return; // self-recursion is not an expansion
      const inflow = share * pathWeight(sym.relPath, opts.docPenalty, opts.testPenalty);

      const seen = nodes.get(key);
      if (seen) {
        // Already in the graph. Reinforce it and merge its origins, but never
        // lengthen its recorded distance. Inflow arriving after a node was
        // expanded is not pushed onward: this is one relaxation pass per level,
        // not shortest-path to convergence. The error is bounded by `decay` and
        // only ever understates a deep node, the safe direction for a budgeted
        // bundle.
        seen.score += inflow;
        for (const s of reach.get(parent.key)!) reach.get(key)!.add(s);
        // `via` answers "how did this get here", so it only records edges that
        // reached the node at its own discovery hop. An edge found later points
        // *back* at something already in the graph — most visibly at a seed,
        // which is present because it matched, not because anything called it.
        // Those edges are real and already appear in the callers/callees refs;
        // repeating them as provenance would claim a symbol was pulled in by a
        // symbol the traversal actually found later.
        if (seen.hop === hop) seen.via.push(prov);
        return;
      }

      const fresh: GraphNode = {
        key,
        repoId: sym.repoId,
        repoName: sym.repoName,
        relPath: sym.relPath,
        absPath: sym.absPath,
        symbol: sym,
        startLine: sym.startLine,
        endLine: sym.endLine,
        kind: sym.kind,
        language: sym.language,
        hop,
        score: inflow,
        reachedBy: 0,
        via: [prov],
      };
      nodes.set(key, fresh);
      next.set(key, fresh);
      reach.set(key, new Set(reach.get(parent.key)!));
    };

    for (const node of frontier) {
      if (expanded.has(node.key)) continue;
      expanded.add(node.key);
      const sym = node.symbol;
      if (!sym) continue; // gap chunk (header, imports): nothing to walk from

      // Resolve both directions first, then distribute. Score has to be
      // conserved across the split: handing every neighbour a full copy of the
      // parent's decayed score lets a symbol with sixteen edges inject sixteen
      // times its own weight into the graph, and hub symbols (`__init__`,
      // `main`, `String`) win on edge count alone. Splitting the outflow is the
      // same out-degree normalization PageRank uses, and it is what keeps a
      // seed ranked above the crowd of things it happens to touch.
      const found: { sym: StoredSymbol; prov: Provenance }[] = [];

      // Downstream: what this symbol calls. Unresolvable callees stay external
      // and are not followed — chasing a name-global guess is how a traversal
      // ends up in an unrelated module.
      for (const edge of store.getCallEdgesInRange(
        node.repoId,
        node.relPath,
        node.startLine,
        node.endLine,
        opts.fanout,
      )) {
        const defs = store.getSymbolsByName(edge.calleeName, [node.repoId], CALLEE_DEF_FETCH, node.relPath);
        const local = resolveCallee(defs, node.relPath);
        if (!local) continue;
        found.push({
          sym: local,
          prov: { from: sym.namePath, fromRelPath: node.relPath, direction: "called-by", line: edge.line },
        });
      }

      // Upstream: what calls this symbol. Grouped by (caller, file), so the
      // fanout budget buys distinct callers rather than repeat call sites.
      const leaf = sym.namePath.split(".").pop();
      if (leaf) {
        for (const group of store.getCallersOf(leaf, [node.repoId], opts.fanout)) {
          if (!group.callerNamePath) continue; // top-level call site: no symbol
          const caller = resolveCaller(store, node.repoId, group.callerNamePath, group.relPath);
          if (!caller) continue;
          found.push({
            sym: caller,
            prov: { from: sym.namePath, fromRelPath: node.relPath, direction: "calls", line: group.line },
          });
        }
      }

      if (found.length === 0) continue;
      const share = (node.score * opts.decay) / found.length;
      for (const { sym: target, prov } of found) visit(target, node, prov, share);
    }

    frontier = [...next.values()];
  }

  for (const node of nodes.values()) {
    node.reachedBy = reach.get(node.key)?.size ?? 1;
    // Deterministic, capped provenance: a symbol reached eleven ways needs the
    // first few edges for orientation, not a wall of them.
    node.via.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
    if (node.via.length > VIA_CAP) node.via = node.via.slice(0, VIA_CAP);
  }

  return [...nodes.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.hop - b.hop ||
        a.relPath.localeCompare(b.relPath) ||
        a.startLine - b.startLine,
    )
    .slice(0, opts.budget);
}

/** Max edges listed per node. Provenance is orientation, not an audit log. */
const VIA_CAP = 3;

/**
 * Map a call edge's `caller_name_path` back to the symbol that owns it.
 * Prefers the definition in the file the call was recorded in; a name path
 * that matches several files and none of them the call's own is ambiguous and
 * yields nothing rather than a guess.
 */
function resolveCaller(
  store: Store,
  repoId: number,
  callerNamePath: string,
  relPath: string,
): StoredSymbol | undefined {
  const candidates = store.querySymbols({
    repoIds: [repoId],
    pattern: callerNamePath,
    limit: CALLER_DEF_FETCH,
    // The same-file preference below can only pick from what the fetch
    // returned, and CALLER_DEF_FETCH is 4: without this, a name path defined in
    // more files than that resolves to nothing whenever the call's own file
    // sorts late.
    preferRelPath: relPath,
  });
  if (candidates.length === 0) return undefined;
  const sameFile = candidates.filter((c) => c.relPath === relPath);
  if (sameFile.length > 0) {
    // Innermost match wins, mirroring getEnclosingSymbol's smallest-span rule.
    return sameFile.reduce((best, c) =>
      c.endLine - c.startLine < best.endLine - best.startLine ? c : best,
    );
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
