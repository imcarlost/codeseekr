import { useMemo, useState } from "react";
import type { FusedResult } from "@/lib/api";
import { basename, leafName } from "@/lib/anchors";
import { cn } from "@/lib/utils";

interface Metrics {
  nodeW: number;
  nodeH: number;
  colGap: number;
  rowGap: number;
}

/** Full-width layout, and the compact variant for the results sidebar. */
const FULL: Metrics = { nodeW: 210, nodeH: 54, colGap: 90, rowGap: 14 };
const COMPACT: Metrics = { nodeW: 136, nodeH: 40, colGap: 40, rowGap: 10 };

interface Node {
  id: string;
  label: string;
  file: string;
  hop: number;
  reachedBy: number;
  hasBody: boolean;
  col: number;
  row: number;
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
  /** Narrow-column variant: smaller nodes, single-line labels. */
  compact?: boolean;
}

/** Stable identity for a block, matching the engine's `repo:relPath:startLine`. */
export function blockId(repo: string, relPath: string, startLine: number): string {
  return `${repo}:${relPath}:${startLine}`;
}

/**
 * The assembled subgraph, laid out in columns by hop distance from a retrieval
 * seed.
 *
 * A force simulation is the reflex here and it is the wrong tool: the default
 * traversal budget is 12 nodes, and at that size a physics layout is both
 * non-deterministic between renders and worse at showing the one thing that
 * matters — how far a symbol sits from something that actually matched. Hop is
 * the x-axis, so distance is literal and the same query always draws the same
 * picture.
 *
 * Nodes are HTML positioned over an SVG edge layer rather than SVG `<text>`,
 * which buys real text truncation and hover states for free.
 */
export function Subgraph({ result, selectedId, onSelect, compact = false }: SubgraphProps) {
  const [hovered, setHovered] = useState<string | null>(null);

  const m = compact ? COMPACT : FULL;
  const { nodes, edges, width, height } = useMemo(() => buildGraph(result, m), [result, m]);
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
    <div className="overflow-x-auto">
      <div className="relative mx-auto" style={{ width, height, minWidth: width }}>
        <svg className="absolute inset-0 overflow-visible" width={width} height={height}>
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
                d={edgePath(a, b, m)}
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
              style={{ left: n.x, top: n.y, width: m.nodeW, height: m.nodeH, borderLeftColor: hopColor(n.hop) }}
              className={cn(
                "bg-card absolute flex flex-col justify-center gap-0.5 rounded-md border border-l-3 px-2.5 text-left transition-all",
                "hover:border-foreground/30 hover:shadow-md",
                selectedId === n.id && "ring-ring/60 ring-2",
                dim && "opacity-35",
              )}
              title={compact ? `${n.label} · ${n.file}` : undefined}
            >
              <div className="flex items-center gap-1.5">
                <span className="truncate font-mono text-xs font-medium">{n.label}</span>
                {n.reachedBy > 1 && (
                  <span
                    className="text-[10px] font-semibold tabular-nums"
                    style={{ color: hopColor(n.hop) }}
                    title={`${n.reachedBy} seeds converge here`}
                  >
                    ×{n.reachedBy}
                  </span>
                )}
              </div>
              {!compact && (
                <div className="text-muted-foreground flex items-center gap-1 truncate text-[10px]">
                  <span className="truncate">{n.file}</span>
                  {!n.hasBody && <span className="shrink-0 opacity-70">· outline</span>}
                </div>
              )}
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
 * A cubic bezier between the facing sides of two nodes. Edges can run backwards
 * (a `calls` edge points from a deeper symbol to the shallower one it invokes),
 * so the exit side is chosen per edge rather than assumed to be the right one.
 */
function edgePath(a: Node, b: Node, m: Metrics): string {
  const forward = b.x >= a.x;
  const x1 = forward ? a.x + m.nodeW : a.x;
  const x2 = forward ? b.x : b.x + m.nodeW;
  const y1 = a.y + m.nodeH / 2;
  const y2 = b.y + m.nodeH / 2;
  const dx = Math.max(30, Math.abs(x2 - x1) * 0.5) * (forward ? 1 : -1);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/**
 * Flatten the result into positioned nodes plus the edges its `via` records
 * describe. `via` names a parent by name path and file, so parents are looked
 * up through an index keyed the same way; an edge whose parent fell outside the
 * traversal budget simply doesn't render.
 */
/** Node and edge counts for a results header, without paying for a layout. */
export function graphCounts(result: FusedResult): { nodes: number; edges: number } {
  const { raw, edges } = collectGraph(result);
  return { nodes: raw.length, edges: edges.length };
}

function collectGraph(result: FusedResult): { raw: Omit<Node, "col" | "row" | "x" | "y">[]; edges: Edge[] } {
  const raw: Omit<Node, "col" | "row" | "x" | "y">[] = [];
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

function buildGraph(
  result: FusedResult,
  m: Metrics,
): { nodes: Node[]; edges: Edge[]; width: number; height: number } {
  const { raw, edges } = collectGraph(result);

  // Column by hop, ordered within a column by the order the engine emitted
  // (already best-first), so the strongest symbols sit at the top of each ring.
  const rows = new Map<number, number>();
  const nodes: Node[] = raw.map((n) => {
    const row = rows.get(n.hop) ?? 0;
    rows.set(n.hop, row + 1);
    return {
      ...n,
      col: n.hop,
      row,
      x: n.hop * (m.nodeW + m.colGap),
      y: row * (m.nodeH + m.rowGap),
    };
  });

  const cols = Math.max(...nodes.map((n) => n.col), 0) + 1;
  const maxRows = Math.max(...rows.values(), 1);
  return {
    nodes,
    edges,
    width: cols * m.nodeW + (cols - 1) * m.colGap,
    height: maxRows * m.nodeH + (maxRows - 1) * m.rowGap,
  };
}
