import { useMemo } from "react";
import { api, type LanguagesResponse } from "@/lib/api";
import { formatCount } from "@/lib/anchors";
import { languageHue, languageLabel } from "@/lib/languages";
import { useAsync } from "@/lib/useAsync";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Languages listed individually before the tail collapses into "Other". */
const TOP_N = 7;

export interface LanguageStatsProps {
  /** Repo scope; empty means every registered repo. */
  repos: string[];
  /** Hide the "Languages" heading (the sidebar's collapsible header names the section instead). */
  title?: boolean;
  /** Languages listed before the tail rolls up into "Other" (default 7). */
  top?: number;
}

/**
 * Language composition of whatever is in scope, measured in indexed lines.
 *
 * The shares come from the API already divided by the *full* total, so the
 * rolled-up tail is a real remainder rather than a rounding artifact: the rows
 * on screen plus "Other" always sum to 100%.
 */
export function LanguageStats({ repos, title = true, top = TOP_N }: LanguageStatsProps) {
  const { data, error, loading } = useAsync<LanguagesResponse>(
    (signal) => api.languages(repos.length ? repos : undefined, signal),
    [repos.join(",")],
  );

  const { rows, other } = useMemo(() => {
    const all = data?.languages ?? [];
    const head = all.slice(0, top);
    const tail = all.slice(top);
    return {
      rows: head,
      other: tail.length
        ? { count: tail.length, share: tail.reduce((n, l) => n + l.share, 0) }
        : null,
    };
  }, [data, top]);

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        {title ? (
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">Languages</h2>
        ) : (
          <span className="text-muted-foreground text-[10px]">indexed</span>
        )}
        {data && data.totalLines > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-muted-foreground text-[10px] tabular-nums">
                {formatCount(data.totalLines)} lines
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">
              Indexed lines — the chunk spans codeseekr actually stores, not a file line count
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      {error && <p className="text-muted-foreground text-xs">Language stats unavailable.</p>}

      {loading && !data && (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      )}

      {data && data.languages.length === 0 && (
        <p className="text-muted-foreground text-xs">Nothing indexed in this scope.</p>
      )}

      {rows.map((l) => (
        <Bar
          key={l.language}
          label={languageLabel(l.language)}
          share={l.share}
          hue={languageHue(l.language)}
          detail={`${formatCount(l.lines)} lines · ${formatCount(l.files)} file${l.files === 1 ? "" : "s"}`}
        />
      ))}

      {other && (
        <Bar
          label="Other"
          share={other.share}
          detail={`${other.count} more language${other.count === 1 ? "" : "s"}`}
        />
      )}
    </div>
  );
}

/**
 * One language's share. The track keeps its full width at every share so the
 * rows read as a comparable set; a bar sized to its own content would make 2%
 * and 60% look like different components.
 */
function Bar({
  label,
  share,
  hue,
  detail,
}: {
  label: string;
  share: number;
  hue?: number;
  detail: string;
}) {
  // Sub-percent languages still get a visible sliver — rounding them to 0 width
  // would silently drop the row's only signal.
  const width = Math.max(share * 100, share > 0 ? 1.5 : 0);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-[11px]">
            <span className="truncate">{label}</span>
            <span className="text-muted-foreground shrink-0 tabular-nums">{formatShare(share)}</span>
          </div>
          <div className="bg-muted h-1.5 overflow-hidden rounded-full">
            <div
              className={hue === undefined ? "bg-muted-foreground/40 h-full rounded-full" : "lang-swatch h-full rounded-full"}
              style={{ width: `${width}%`, ...(hue !== undefined && { "--lang-hue": hue }) } as React.CSSProperties}
            />
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent side="right">{detail}</TooltipContent>
    </Tooltip>
  );
}

/** Percentages under 1% round to "<1%" rather than a misleading "0%". */
function formatShare(share: number): string {
  const pct = share * 100;
  if (pct > 0 && pct < 1) return "<1%";
  return `${pct.toFixed(pct < 10 ? 1 : 0)}%`;
}
