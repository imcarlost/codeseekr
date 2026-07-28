import { useMemo, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { FusedResult } from "@/lib/api";
import { basename, leafName } from "@/lib/anchors";
import { cn } from "@/lib/utils";

interface Node {
  id: string;
  label: string;
  repo: string;
  file: string;
  hop: number;
  reachedBy: number;
  hasBody: boolean;
  band: "callers" | "matches" | "callees" | "mixed";
}

interface Edge {
  from: string;
  to: string;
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

const BANDS = [
  { key: "callers", label: "Callers", note: "call into the matches" },
  { key: "matches", label: "Matches", note: "matched the query" },
  { key: "callees", label: "Calls", note: "called by the matches" },
  { key: "mixed", label: "Related", note: "mixed call lineage" },
] as const;

/**
 * The assembled subgraph as directional flow bands: callers on top, matches in
 * the middle, calls below — the same split the results column uses, so the two
 * read as one structure.
 *
 * This replaced a node-and-arc diagram laid out by hop distance. That version
 * was honest but unusable here: at any real depth its columns overflowed a
 * ~330px sidebar, so the one thing it was supposed to show (shape) could only
 * be seen by scrolling sideways through it. Vertical position carries call
 * direction instead, which is the relation people actually trace, and chips
 * wrap to whatever width the column has.
 *
 * Edges are not drawn — a dozen arcs between wrapped chips is noise at this
 * size. They are surfaced on interaction instead: hovering or selecting a
 * symbol lights everything it calls or is called by and dims the rest, which
 * is the adjacency question the arcs existed to answer.
 */
export function Subgraph({ result, selectedId, onSelect }: SubgraphProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const { nodes, edges } = useMemo(() => collectGraph(result), [result]);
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

  const multiRepo = new Set(nodes.map((n) => n.repo)).size > 1;
  const bands = BANDS.map((b) => ({ ...b, items: nodes.filter((n) => n.band === b.key) })).filter(
    (b) => b.items.length > 0,
  );

  return (
    <div className="space-y-2">
      {bands.map((band, i) => (
        <div key={band.key}>
          <div className="mb-1.5 flex items-baseline gap-1.5">
            <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
              {band.label}
            </span>
            <span className="text-muted-foreground text-[10px] tabular-nums opacity-60">{band.items.length}</span>
            <span className="text-muted-foreground/70 truncate text-[10px]">{band.note}</span>
          </div>

          <div className="flex flex-wrap gap-1">
            {band.items.map((n) => {
              const dim = active !== null && !connected.has(n.id);
              return (
                <button
                  key={n.id}
                  onClick={() => onSelect(n.id)}
                  onMouseEnter={() => setHovered(n.id)}
                  onMouseLeave={() => setHovered(null)}
                  style={{ borderLeftColor: hopColor(n.hop) }}
                  title={`${multiRepo ? `${n.repo}/` : ""}${n.file}${n.hasBody ? "" : " · outline"}`}
                  className={cn(
                    "bg-card flex max-w-full items-center gap-1 rounded border border-l-2 px-1.5 py-1 transition-all",
                    "hover:border-foreground/30 hover:shadow-sm",
                    selectedId === n.id && "ring-ring/60 ring-2",
                    dim && "opacity-30",
                    !n.hasBody && "border-dashed",
                  )}
                >
                  <span className="truncate font-mono text-[11px] font-medium">{n.label}</span>
                  {n.reachedBy > 1 && (
                    <span
                      className="shrink-0 text-[9px] font-semibold tabular-nums"
                      style={{ color: hopColor(n.hop) }}
                      title={`${n.reachedBy} matches converge here`}
                    >
                      ×{n.reachedBy}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* The flow marker sits between bands, so direction is read off the
              layout rather than off a legend. */}
          {i < bands.length - 1 && (
            <div className="text-muted-foreground/40 flex justify-center py-1">
              <ArrowDown className="size-3" />
            </div>
          )}
        </div>
      ))}

      <p className="text-muted-foreground/70 border-t pt-2 text-[10px]">
        Hover a symbol to light what it calls and what calls it. Dashed = outline, no source loaded.
      </p>
    </div>
  );
}

function hopColor(hop: number): string {
  return `var(--hop-${Math.min(hop, 2)})`;
}

/** Node and edge counts for a results header, without paying for a layout. */
export function graphCounts(result: FusedResult): { nodes: number; edges: number } {
  const { nodes, edges } = collectGraph(result);
  return { nodes: nodes.length, edges: edges.length };
}

/**
 * Flatten the result into banded nodes plus the edges its `via` records
 * describe. `via` names a parent by name path and file, so parents are looked
 * up through an index keyed the same way; an edge whose parent fell outside
 * the traversal budget simply doesn't render.
 */
function collectGraph(result: FusedResult): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  /** `namePath\0relPath` → node id, for resolving Provenance.from. */
  const bySymbol = new Map<string, string>();
  const edges: Edge[] = [];

  for (const file of result.files) {
    for (const block of file.blocks) {
      const id = blockId(file.repo, file.relPath, block.startLine);
      nodes.push({
        id,
        label: block.symbol ? leafName(block.symbol) : `${basename(file.relPath)}:${block.startLine}`,
        repo: file.repo,
        file: basename(file.relPath),
        hop: block.hop,
        reachedBy: block.reachedBy,
        hasBody: Boolean(block.body),
        band:
          block.hop === 0
            ? "matches"
            : block.role === "caller"
              ? "callers"
              : block.role === "callee"
                ? "callees"
                : "mixed",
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
        // invokes the parent, so the edge runs from here to there.
        edges.push(v.direction === "calls" ? { from: id, to: parent } : { from: parent, to: id });
      }
    }
  }

  return { nodes, edges };
}
