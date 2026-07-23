import type { StoredSymbol } from "../types.js";
import type { Store } from "../storage/store.js";

/**
 * `codeseekr graph`: transitive caller graph of a symbol — `callers` applied
 * recursively. Structural only (no model load), pure query-time traversal over
 * the existing call_edges/symbols tables.
 *
 * Edges are name-global leaf matches (no type resolution), so ambiguity
 * compounds multiplicatively per hop. Every guard here exists to keep that in
 * check rather than to bound cost — the queries are indexed and cheap:
 *   - depth is capped and defaults low (2);
 *   - a caller whose leaf name has many definitions is marked `ambiguous` and
 *     NOT expanded (its callers would likely belong to a different symbol with
 *     the same name — confidently wrong edges are worse than none);
 *   - each leaf name is expanded at most once (`repeat` elsewhere), which also
 *     makes cycles terminate;
 *   - per-node and whole-graph caps bound the output size.
 */

export interface GraphOptions {
  repoIds?: number[];
  /** Caller hops to expand (default 2, clamped to 1..4). */
  depth?: number;
  /** Max caller groups expanded per node (default 5). */
  perNode?: number;
  /** Whole-graph node budget (default 50). */
  maxNodes?: number;
  /** A caller leaf with more definitions than this is not expanded (default 3). */
  ambiguityCap?: number;
}

/** Why a node's callers were not explored. Absent = genuine root (no callers). */
export type GraphStop =
  | "depth" // frontier of the requested depth; verified to have more callers
  | "ambiguous" // leaf resolves to too many definitions to trust another hop
  | "repeat" // this leaf was already expanded elsewhere (includes cycles)
  | "top-level" // module-level call site: no enclosing symbol to recurse on
  | "budget"; // whole-graph maxNodes cap reached

export interface GraphNode {
  /** Enclosing symbol path at the call site; null = file top level. */
  callerNamePath: string | null;
  relPath: string;
  absPath: string;
  repoName: string;
  /** First call line of this (caller, file) group. */
  line: number;
  /** Call sites in this group. */
  count: number;
  /** 1 = direct caller of the target. */
  depth: number;
  /** Definitions the caller leaf resolves to (set when resolution was attempted). */
  definitions?: number;
  stop?: GraphStop;
  /** Children were cut at perNode. */
  truncated?: boolean;
  /** Callers of this caller. */
  children: GraphNode[];
}

export interface CallerGraph {
  /** Leaf name the traversal runs on. */
  callee: string;
  /** Definitions of the target (dotted input filters these, not the traversal). */
  definitions: StoredSymbol[];
  /** Direct callers of the target, each with its own caller subtree. */
  roots: GraphNode[];
  /** Total nodes in the graph. */
  nodes: number;
  /** Any cap (perNode at the root, or maxNodes) cut the result. */
  truncated: boolean;
}

const DEFAULT_DEPTH = 2;
const MAX_DEPTH = 4;
const DEFAULT_PER_NODE = 5;
const DEFAULT_MAX_NODES = 50;
const DEFAULT_AMBIGUITY_CAP = 3;
const DEFINITIONS_SHOWN = 10;

export function buildCallerGraph(store: Store, name: string, opts: GraphOptions = {}): CallerGraph {
  const depth = clamp(opts.depth ?? DEFAULT_DEPTH, 1, MAX_DEPTH);
  const perNode = Math.max(opts.perNode ?? DEFAULT_PER_NODE, 1);
  const maxNodes = Math.max(opts.maxNodes ?? DEFAULT_MAX_NODES, 1);
  const ambiguityCap = Math.max(opts.ambiguityCap ?? DEFAULT_AMBIGUITY_CAP, 1);
  const repoIds = opts.repoIds;

  const leaf = name.split(".").pop()!;
  let definitions = store.getSymbolsByName(leaf, repoIds, DEFINITIONS_SHOWN);
  if (name.includes(".")) {
    definitions = definitions.filter((d) => d.namePath === name || d.namePath.endsWith(`.${name}`));
  }

  // Seeding with the target makes direct recursion show up as `repeat` instead
  // of re-walking the target's own callers a second time.
  const expandedLeafs = new Set<string>([leaf]);
  let nodes = 0;
  let budgetHit = false;

  /** Callers of `calleeLeaf` as nodes at `level`, expanded per the guards. */
  const expand = (calleeLeaf: string, level: number): { children: GraphNode[]; truncated: boolean } => {
    // +1 row only distinguishes "exactly perNode" from "more than perNode".
    const groups = store.getCallersOf(calleeLeaf, repoIds, perNode + 1);
    const truncated = groups.length > perNode;
    const children: GraphNode[] = [];

    for (const g of groups.slice(0, perNode)) {
      if (nodes >= maxNodes) {
        budgetHit = true;
        break;
      }
      nodes++;
      const node: GraphNode = {
        callerNamePath: g.callerNamePath,
        relPath: g.relPath,
        absPath: g.absPath,
        repoName: g.repoName,
        line: g.line,
        count: g.count,
        depth: level,
        children: [],
      };
      children.push(node);

      const callerLeaf = g.callerNamePath?.split(".").pop();
      if (!callerLeaf) {
        node.stop = "top-level";
        continue;
      }
      if (expandedLeafs.has(callerLeaf)) {
        node.stop = "repeat";
        continue;
      }
      if (nodes >= maxNodes) {
        node.stop = "budget";
        budgetHit = true;
        continue;
      }
      const defs = store.getSymbolsByName(callerLeaf, repoIds, ambiguityCap + 1);
      node.definitions = defs.length;
      if (defs.length > ambiguityCap) {
        node.stop = "ambiguous";
        continue;
      }
      if (level >= depth) {
        // Only claim "more beyond the frontier" when there actually is more —
        // a leaf node at max depth stays unmarked.
        if (store.getCallersOf(callerLeaf, repoIds, 1).length > 0) node.stop = "depth";
        continue;
      }
      expandedLeafs.add(callerLeaf);
      const r = expand(callerLeaf, level + 1);
      node.children = r.children;
      if (r.truncated) node.truncated = true;
    }
    return { children, truncated };
  };

  const root = expand(leaf, 1);
  return {
    callee: leaf,
    definitions,
    roots: root.children,
    nodes,
    truncated: budgetHit || root.truncated,
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}
