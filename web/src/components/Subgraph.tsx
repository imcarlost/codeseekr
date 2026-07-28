import { useMemo, useState } from "react";
import type { FusedResult } from "@/lib/api";
import { basename, leafName } from "@/lib/anchors";
import { cn } from "@/lib/utils";

/** Row height, vertical gap, left rail reserved for edge arcs, indent per hop. */
const ROW_H = 34;
const ROW_GAP = 6;
const RAIL_W = 26;
const HOP_INDENT = 14;

interface Node {
  id: string;
  label: string;
  file: string;
  hop: number;
  reachedBy: number;
  hasBody: boolean;
  x: number;
  y: number;
}

interface Edge {
  from: string;
  to: string;
  label: string;
  line: number;
}

export interface SubgraphProps {
  result: FusedResult;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** Stable identity for a block, matching the engine's `repo:relPath:startLine`. */
export function blockId(repo: string, relPath: string, startLine: number): string {
  return `${repo}:${relPath}:${startLine}`;
}

/**
 * The assembled subgraph as a vertical rail, sized for a narrow sidebar.
 *
 * The earlier hop-per-column layout put distance on the x-axis, which reads
 * well full-width but forces horizontal scrolling inside a ~330px card — the
 * one gesture a sidebar must never demand. Here the list runs top-to-bottom
 * (seeds first, then each hop ring), hop shows as indent + the colored left
 * edge, and call edges are arcs drawn commit-graph-style in the left rail.
 * Same information, one scroll axis, and deterministic: the same query always
 * draws the same picture.
 */
export function Subgraph({ result, selectedId, onSelect }: SubgraphProps) {
  const [hovered, setHovered] = useState<string | null>(null);

  const { nodes, edges, height } = useMemo(() => buildGraph(result), [result]);
  if (nodes.length === 0) return null;

  const active = hovered ?? selectedId;
  const connected = new Set<string>();
  if (active) {
    connected.add(active);
    for (const e of edges) {
      if (e.from === active) connected.add(e.to);
      if (e.to === active) connected.add(e.from);
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const maxHop = Math.max(...nodes.map((n) => n.hop));

  return (
    <div>
      <div className="relative w-full" style={{ height }}>
        <svg className="absolute inset-0 h-full w-full overflow-visible">
          <defs>
            <marker id="sg-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
            </marker>
          </defs>
          {edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const lit = active !== null && (e.from === active || e.to === active);
            return (
              <path
                key={i}
                d={edgePath(a, b)}
                fill="none"
                stroke="currentColor"
                strokeWidth={lit ? 1.75 : 1}
                markerEnd="url(#sg-arrow)"
                className={cn(
                  "transition-opacity",
                  lit ? "text-foreground/70" : active ? "text-border opacity-30" : "text-border",
                )}
              />
            );
          })}
        </svg>

        {nodes.map((n) => {
          const dim = active !== null && !connected.has(n.id);
          return (
            <button
              key={n.id}
              onClick={() => onSelect(n.id)}
              onMouseEnter={() => setHovered(n.id)}
              onMouseLeave={() => setHovered(null)}
              style={{ left: n.x, right: 0, top: n.y, height: ROW_H, borderLeftColor: hopColor(n.hop) }}
              className={cn(
                "bg-card absolute flex items-center gap-1.5 rounded-md border border-l-3 px-2.5 text-left transition-all",
                "hover:border-foreground/30 hover:shadow-md",
                selectedId === n.id && "ring-ring/60 ring-2",
                dim && "opacity-35",
              )}
              title={`${n.label} · ${n.file}`}
            >
              <span className="min-w-0 truncate font-mono text-xs font-medium">{n.label}</span>
              {n.reachedBy > 1 && (
                <span
                  className="shrink-0 text-[10px] font-semibold tabular-nums"
                  style={{ color: hopColor(n.hop) }}
                  title={`${n.reachedBy} seeds converge here`}
                >
                  ×{n.reachedBy}
                </span>
              )}
              {!n.hasBody && <span className="text-muted-foreground shrink-0 text-[10px] opacity-70">outline</span>}
            </button>
          );
        })}
      </div>

      <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        {Array.from({ length: maxHop + 1 }, (_, hop) => (
          <span key={hop} className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: hopColor(hop) }} />
            {hop === 0 ? "matched the query" : `${hop} hop${hop > 1 ? "s" : ""} away`}
          </span>
        ))}
        <span className="opacity-70">×N = seeds converging on that symbol</span>
      </div>
    </div>
  );
}

function hopColor(hop: number): string {
  return `var(--hop-${Math.min(hop, 2)})`;
}

/**
 * A commit-graph-style arc between two rows, bowing into the left rail. Both
 * endpoints sit on each node's left edge; the bow deepens a little with row
 * distance so stacked long edges stay distinguishable, clamped so it never
 * leaves the rail.
 */
function edgePath(a: Node, b: Node): string {
  const x1 = a.x;
  const y1 = a.y + ROW_H / 2;
  const x2 = b.x;
  const y2 = b.y + ROW_H / 2;
  const rows = Math.abs(y2 - y1) / (ROW_H + ROW_GAP);
  const bow = Math.min(RAIL_W - 2, 10 + rows * 4);
  const cx = Math.max(2, Math.min(x1, x2) - bow);
  return `M${x1},${y1} C${cx},${y1} ${cx},${y2} ${x2},${y2}`;
}

/** Node and edge counts for a results header, without paying for a layout. */
export function graphCounts(result: FusedResult): { nodes: number; edges: number } {
  const { raw, edges } = collectGraph(result);
  return { nodes: raw.length, edges: edges.length };
}

/**
 * Flatten the result into nodes plus the edges its `via` records describe.
 * `via` names a parent by name path and file, so parents are looked up through
 * an index keyed the same way; an edge whose parent fell outside the traversal
 * budget simply doesn't render.
 */
function collectGraph(result: FusedResult): { raw: Omit<Node, "x" | "y">[]; edges: Edge[] } {
  const raw: Omit<Node, "x" | "y">[] = [];
  /** `namePath\0relPath` → node id, for resolving Provenance.from. */
  const bySymbol = new Map<string, string>();
  const edges: Edge[] = [];

  for (const file of result.files) {
    for (const block of file.blocks) {
      const id = blockId(file.repo, file.relPath, block.startLine);
      raw.push({
        id,
        label: block.symbol ? leafName(block.symbol) : `${basename(file.relPath)}:${block.startLine}`,
        file: basename(file.relPath),
        hop: block.hop,
        reachedBy: block.reachedBy,
        hasBody: Boolean(block.body),
      });
      if (block.symbol) bySymbol.set(`${block.symbol}\0${file.relPath}`, id);
    }
  }

  for (const file of result.files) {
    for (const block of file.blocks) {
      const id = blockId(file.repo, file.relPath, block.startLine);
      for (const v of block.via) {
        const parent = bySymbol.get(`${v.from}\0${v.fromRelPath}`);
        if (!parent || parent === id) continue;
        // Direction is stated from this block's side: `calls` means this symbol
        // invokes the parent, so the arrow runs from here to there.
        edges.push(
          v.direction === "calls"
            ? { from: id, to: parent, label: "calls", line: v.line }
            : { from: parent, to: id, label: "calls", line: v.line },
        );
      }
    }
  }

  return { raw, edges };
}

function buildGraph(result: FusedResult): { nodes: Node[]; edges: Edge[]; height: number } {
  const { raw, edges } = collectGraph(result);

  // Seeds first, then each hop ring, keeping the engine's emission order
  // (already best-first) within a ring — the strongest symbols sit at the top.
  const ordered = raw
    .map((n, i) => ({ n, i }))
    .sort((a, b) => a.n.hop - b.n.hop || a.i - b.i)
    .map(({ n }) => n);

  const nodes: Node[] = ordered.map((n, row) => ({
    ...n,
    x: RAIL_W + n.hop * HOP_INDENT,
    y: row * (ROW_H + ROW_GAP),
  }));

  return {
    nodes,
    edges,
    height: nodes.length * (ROW_H + ROW_GAP) - ROW_GAP,
  };
}
