import type { FusedBlock } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const BAND_COLOR: Record<string, string> = {
  high: "var(--hop-0)",
  medium: "var(--chart-5)",
  low: "var(--muted-foreground)",
};

const BAND_LABEL: Record<string, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

export interface ConfidenceMeterProps {
  block: FusedBlock;
  /** `full` renders the numeric card; `mini` a compact bar for collapsed rows. */
  size: "full" | "mini";
}

/**
 * Calibrated retrieval confidence, in three honest tiers:
 *
 * - Seeds from the dense arm carry `distinctiveness` and `band` — those get the
 *   numeric display. The number is how unusual the similarity is against a
 *   random-chunk baseline, NOT a probability the block is relevant.
 * - Keyword-mode (and degraded) seeds have no distinctiveness. On machines
 *   without an embedding runtime that is the default, not an edge case.
 * - Traversed blocks (hop > 0) are here because of graph proximity, so distance
 *   is the only truthful thing to show. `FusedBlock.score` is unnormalized and
 *   cross-tier incomparable — never rendered as a number or percentage.
 */
export function ConfidenceMeter({ block, size }: ConfidenceMeterProps) {
  if (block.hop > 0) {
    if (size === "mini") {
      return (
        <span className="text-muted-foreground text-[11px] whitespace-nowrap">
          {block.hop} hop{block.hop > 1 ? "s" : ""}
        </span>
      );
    }
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="gap-1.5 text-[10px]">
            <span className="size-1.5 rounded-full" style={{ background: `var(--hop-${Math.min(block.hop, 2)})` }} />
            {block.hop} hop{block.hop > 1 ? "s" : ""} from a match
          </Badge>
        </TooltipTrigger>
        <TooltipContent>Reached by walking the call graph, not by matching the query</TooltipContent>
      </Tooltip>
    );
  }

  if (block.distinctiveness === undefined) {
    if (size === "mini") {
      return <span className="text-muted-foreground text-[11px] whitespace-nowrap">keyword</span>;
    }
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="text-[10px]">
            keyword match
          </Badge>
        </TooltipTrigger>
        <TooltipContent>
          BM25 match — no calibrated confidence without the embedding runtime
        </TooltipContent>
      </Tooltip>
    );
  }

  const d = block.distinctiveness;
  const color = BAND_COLOR[block.band ?? "low"];
  const label = BAND_LABEL[block.band ?? "low"];

  if (size === "mini") {
    return (
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="text-xs font-medium tabular-nums">{d.toFixed(2)}</span>
        <SegmentBar value={d} segments={5} color={color} className="w-12" />
      </span>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="shrink-0 cursor-default rounded-md border px-3 py-2">
          <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">Confidence</div>
          <div className="flex items-center gap-2">
            <span className="text-lg font-semibold tabular-nums">{d.toFixed(2)}</span>
            <Badge
              variant="outline"
              className="gap-1.5 text-[10px]"
              style={{ color, borderColor: "color-mix(in oklab, currentColor 40%, transparent)" }}
            >
              {label}
            </Badge>
          </div>
          <SegmentBar value={d} segments={10} color={color} className="mt-1.5 w-full" />
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        How unusual this similarity is against a random-chunk baseline from the same repo — not a probability
        that the result is relevant.
      </TooltipContent>
    </Tooltip>
  );
}

function SegmentBar({
  value,
  segments,
  color,
  className,
}: {
  value: number;
  segments: number;
  color: string;
  className?: string;
}) {
  const filled = Math.round(Math.min(1, Math.max(0, value)) * segments);
  return (
    <span className={cn("flex gap-px", className)} aria-hidden>
      {Array.from({ length: segments }, (_, i) => (
        <span
          key={i}
          className="h-1 flex-1 rounded-[1px]"
          style={{ background: i < filled ? color : "var(--border)" }}
        />
      ))}
    </span>
  );
}
