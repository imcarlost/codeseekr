import { MoveRight } from "lucide-react";
import type { RelatedMatch, RelatedRef } from "@/lib/api";
import { basename, leafName } from "@/lib/anchors";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface RelatedCardProps {
  related: RelatedMatch[];
  onSelect: (ref: RelatedRef) => void;
}

/**
 * Matches in different repos whose embeddings sit unusually close — likely
 * counterparts (the same feature per platform, a client and its server).
 *
 * Shown as a band, never a percentage: the statistic says the similarity
 * would be rare by chance, which is a lead to verify rather than a
 * probability that the two are actually related.
 */
export function RelatedCard({ related, onSelect }: RelatedCardProps) {
  return (
    <div className="bg-card space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Related across repos</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="text-muted-foreground cursor-help text-[10px] underline decoration-dotted underline-offset-2">
              what is this?
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            Matches whose code embeds unusually close to a match in another repo. A lead to verify, not a
            probability that they are counterparts.
          </TooltipContent>
        </Tooltip>
      </div>

      <ul className="space-y-2.5">
        {related.map((r, i) => (
          <li key={i} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Side ref={r.a} onSelect={onSelect} />
              <MoveRight className="text-muted-foreground size-3 shrink-0" />
              <Side ref={r.b} onSelect={onSelect} />
            </div>
            <Badge
              variant="outline"
              className="gap-1.5 text-[10px]"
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
    </div>
  );
}

function Side({ ref, onSelect }: { ref: RelatedRef; onSelect: (ref: RelatedRef) => void }) {
  const name = ref.symbol ? leafName(ref.symbol) : basename(ref.relPath);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={() => onSelect(ref)}
          className="hover:text-foreground text-muted-foreground min-w-0 flex-1 truncate text-left font-mono text-xs transition-colors"
        >
          {name}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <span className="font-mono text-xs">
          {ref.repo}/{ref.relPath}:{ref.startLine}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
