import type { FusedBlock } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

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

const BAND_SHORT: Record<string, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

export interface ConfidenceMeterProps {
  block: FusedBlock;
  /** `full` for the expanded card's badge row; `mini` for collapsed rows. */
  size: "full" | "mini";
}

/**
 * Calibrated retrieval confidence, in three honest tiers:
 *
 * - Seeds from the dense arm carry a `band` — how unusual the similarity is
 *   against a random-chunk baseline, deliberately coarse (high/medium/low)
 *   because the underlying number is NOT a probability of relevance.
 * - A bandless seed is shown as unrated, NOT as a keyword match. A missing
 *   band means only that nothing could be computed, and the payload does not
 *   say which arm surfaced the block (`evidence` is preview-mode only), so
 *   naming BM25 here asserts something this component cannot know. It used to,
 *   which made a dense hit whose repo had no usable null sample read as a
 *   keyword hit — and a repo in that state renders every result that way,
 *   which looks exactly like a dead dense arm.
 * - Traversed blocks (hop > 0) are here because of graph proximity, so distance
 *   is the only truthful thing to show.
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

  if (!block.band) {
    if (size === "mini") {
      return <span className="text-muted-foreground text-[11px] whitespace-nowrap">unrated</span>;
    }
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="text-[10px]">
            unrated
          </Badge>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">
          No calibrated confidence for this match — either it came from the keyword arm, or this repo has no
          usable baseline to score it against
        </TooltipContent>
      </Tooltip>
    );
  }

  const color = BAND_COLOR[block.band];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="gap-1.5 text-[10px] whitespace-nowrap"
          style={{ borderColor: "color-mix(in oklab, currentColor 25%, transparent)" }}
        >
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
          {size === "mini" ? BAND_SHORT[block.band] : BAND_LABEL[block.band]}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        How unusual this match's similarity is against a random-chunk baseline from the same repo — not a
        probability that the result is relevant.
      </TooltipContent>
    </Tooltip>
  );
}
