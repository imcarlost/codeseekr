import { useEffect, useState } from "react";
import { ChevronDown, Layers } from "lucide-react";
import type { RepoRow } from "@/lib/api";
import { formatCount } from "@/lib/anchors";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LanguageStats } from "@/components/LanguageStats";

export interface SidebarProps {
  repos: RepoRow[] | null;
  /** Selected repo names. Empty means every registered repo, as `--repo` does. */
  selected: string[];
  onChange: (next: string[]) => void;
}

/**
 * Below this viewport height the language panel starts collapsed (and
 * re-collapses when the window shrinks past it) so the repo list — the part
 * the sidebar exists for — keeps its space on small screens.
 */
const TALL_VIEWPORT = "(min-height: 720px)";

/**
 * Repo scope for the whole app.
 *
 * Scope is global rather than per-view because it is a property of *what you
 * are looking at*, not of one query: the MCP guidance is to scope searches to
 * the repo you're in, and the same holds for the symbol browser and the
 * language breakdown below. Changing it re-runs whatever the current view is
 * showing.
 *
 * Two affordances on purpose: clicking a row selects that repo alone (the
 * common case), while its checkbox adds or removes it from a multi-repo scope.
 */
export function Sidebar({ repos, selected, onChange }: SidebarProps) {
  const all = selected.length === 0;
  const [langOpen, setLangOpen] = useState(() => window.matchMedia(TALL_VIEWPORT).matches);

  // Track viewport height: manual toggles win until the next crossing of the
  // threshold, at which point the panel follows the viewport again.
  useEffect(() => {
    const mq = window.matchMedia(TALL_VIEWPORT);
    const onResize = (e: MediaQueryListEvent) => setLangOpen(e.matches);
    mq.addEventListener("change", onResize);
    return () => mq.removeEventListener("change", onResize);
  }, []);

  const toggle = (name: string) =>
    onChange(selected.includes(name) ? selected.filter((r) => r !== name) : [...selected, name]);

  // Clicking the only selected repo clears back to "all" — otherwise a
  // single-repo scope would need a trip to the All row to undo.
  const only = (name: string) =>
    onChange(selected.length === 1 && selected[0] === name ? [] : [name]);

  const totalFiles = (repos ?? []).reduce((n, r) => n + r.files, 0);

  // self-start is load-bearing: a stretched flex child fills the row and has no
  // slack left to stick within, so the fixed height has to come with it. Inside
  // that height the repo list scrolls and the language panel stays pinned to
  // the bottom of the viewport.
  return (
    <aside className="bg-sidebar sticky top-(--header-h) flex h-[calc(100vh-var(--header-h))] w-52 shrink-0 flex-col self-start border-r lg:w-60">
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <h2 className="text-muted-foreground mb-2 px-2 text-[11px] font-medium tracking-wide uppercase">
          Repositories
        </h2>

        <button
          onClick={() => onChange([])}
          className={cn(
            "hover:bg-sidebar-accent flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
            all && "bg-sidebar-accent text-sidebar-accent-foreground font-medium",
          )}
        >
          <Layers className="size-3.5 shrink-0 opacity-60" />
          <span className="flex-1 truncate">All repos</span>
          {repos && <span className="text-muted-foreground shrink-0 tabular-nums">{formatCount(totalFiles)}</span>}
        </button>

        <div className="mt-1 space-y-0.5">
          {!repos &&
            [0, 1, 2].map((i) => <Skeleton key={i} className="h-7 w-full" />)}

          {repos?.map((r) => {
            const on = selected.includes(r.name);
            return (
              <div
                key={r.id}
                onClick={() => only(r.name)}
                className={cn(
                  "hover:bg-sidebar-accent flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
                  on && "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
              >
                <Checkbox
                  checked={on}
                  onCheckedChange={() => toggle(r.name)}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`Include ${r.name} in the scope`}
                  className="size-3.5 shrink-0"
                />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className={cn("min-w-0 flex-1 truncate font-mono", on && "font-medium")}>{r.name}</span>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <span className="font-mono text-xs">{r.path}</span>
                  </TooltipContent>
                </Tooltip>
                {r.stale && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="size-1.5 shrink-0 rounded-full bg-(--chart-5)" />
                    </TooltipTrigger>
                    <TooltipContent side="right">
                      {r.changed} changed, {r.deleted} deleted since the last index
                    </TooltipContent>
                  </Tooltip>
                )}
                <span className="text-muted-foreground shrink-0 tabular-nums">{formatCount(r.files)}</span>
              </div>
            );
          })}

          {repos?.length === 0 && (
            <p className="text-muted-foreground px-2 py-3 text-xs">
              No repos indexed yet. Run <code className="font-mono">codeseekr index &lt;path&gt;</code>.
            </p>
          )}
        </div>
      </div>

      {/* Capped so a short window can't let the breakdown squeeze the repo list
          to nothing — past the cap it scrolls and the repos keep their space. */}
      <Collapsible open={langOpen} onOpenChange={setLangOpen} className="max-h-[45%] shrink-0 overflow-y-auto border-t">
        <CollapsibleTrigger className="hover:bg-sidebar-accent flex w-full items-center justify-between px-5 py-2.5 transition-colors">
          <span className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">Languages</span>
          <ChevronDown
            className={cn("text-muted-foreground size-3.5 transition-transform", langOpen && "rotate-180")}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="px-3 pb-3">
          <LanguageStats repos={selected} title={false} top={5} />
        </CollapsibleContent>
      </Collapsible>
    </aside>
  );
}
