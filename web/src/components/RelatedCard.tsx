import { FileSymlink, MoveRight } from "lucide-react";
import type { RelatedMatch, RelatedRef } from "@/lib/api";
import { basename, dirname, leafName } from "@/lib/anchors";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface RelatedCardProps {
  related: RelatedMatch[];
  onSelect: (ref: RelatedRef) => void;
  /** Whether this side has a row in the result list; false means clicking opens the file. */
  isListed: (ref: RelatedRef) => boolean;
}

/**
 * Matches in different repos whose embeddings sit unusually close — likely
 * counterparts (the same feature per platform, a client and its server).
 *
 * Shown as a band, never a percentage: the statistic says the similarity
 * would be rare by chance, which is a lead to verify rather than a
 * probability that the two are actually related.
 */
export function RelatedCard({ related, onSelect, isListed }: RelatedCardProps) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b pb-1.5">
        <h2 className="text-sm font-semibold">Related across repos</h2>
        <span className="text-muted-foreground text-xs">
          {related.length} pair{related.length === 1 ? "" : "s"}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="text-muted-foreground ml-auto cursor-help text-[11px] underline decoration-dotted underline-offset-2">
              how is this measured?
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-72">
            How far these two matches' code embeds above a random-chunk baseline, in standard deviations. A lead
            to verify, not a probability that they are counterparts.
          </TooltipContent>
        </Tooltip>
      </div>

      <ul className="space-y-2">
        {related.map((r, i) => (
          <li
            key={i}
            className="bg-card flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:gap-3"
          >
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
              <Side side={r.a} onSelect={onSelect} listed={isListed(r.a)} />
              <MoveRight className="text-muted-foreground hidden size-3.5 shrink-0 sm:block" />
              <Side side={r.b} onSelect={onSelect} listed={isListed(r.b)} />
            </div>
            <Badge
              variant="outline"
              className="shrink-0 gap-1.5 self-start text-[10px] sm:self-center"
              style={{ borderColor: "color-mix(in oklab, currentColor 25%, transparent)" }}
            >
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: r.band === "high" ? "var(--hop-0)" : "var(--chart-5)" }}
              />
              {r.band === "high" ? "strongly related" : "possibly related"}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Side({
  side,
  onSelect,
  listed,
}: {
  side: RelatedRef;
  onSelect: (ref: RelatedRef) => void;
  listed: boolean;
}) {
  const name = side.symbol ? leafName(side.symbol) : basename(side.relPath);
  return (
    <button
      onClick={() => onSelect(side)}
      className="hover:bg-muted -mx-1 min-w-0 rounded px-1 py-0.5 text-left transition-colors"
      title={
        listed
          ? `Go to ${side.repo}/${side.relPath}:${side.startLine} in the results`
          : `Not in the results below — opens ${side.repo}/${side.relPath}:${side.startLine}`
      }
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-mono text-xs font-medium">{name}</span>
        <Badge variant="secondary" className="shrink-0 font-mono text-[10px]">
          {side.repo}
        </Badge>
        {/* Matched, but ranked outside the results shown — clicking opens the
            file rather than scrolling to a row that isn't there. */}
        {!listed && <FileSymlink className="text-muted-foreground size-3 shrink-0 opacity-70" />}
      </div>
      <div className="text-muted-foreground flex min-w-0 font-mono text-[11px]">
        <span className="truncate opacity-60">{dirname(side.relPath)}</span>
        <span className="shrink-0">
          {basename(side.relPath)}:{side.startLine}
        </span>
      </div>
    </button>
  );
}
