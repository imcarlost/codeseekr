import { ChevronDown, Layers } from "lucide-react";
import type { RepoRow } from "@/lib/api";
import { formatCount } from "@/lib/anchors";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface ScopeSelectProps {
  repos: RepoRow[] | null;
  /** Selected repo names. Empty means every registered repo, as `--repo` does. */
  selected: string[];
  onChange: (next: string[]) => void;
}

/**
 * Repo scope for the whole app, as a compact dropdown.
 *
 * Scope is global rather than per-view because it is a property of *what you
 * are looking at*, not of one query: the MCP guidance is to scope searches to
 * the repo you're in, and the same holds for the symbol browser. Changing it
 * re-runs whatever the current view is showing.
 */
export function ScopeSelect({ repos, selected, onChange }: ScopeSelectProps) {
  const all = selected.length === 0;
  const label = all
    ? `All repositories${repos ? ` (${repos.length})` : ""}`
    : selected.length === 1
      ? selected[0]
      : `${selected.length} repositories`;

  const toggle = (name: string) =>
    onChange(selected.includes(name) ? selected.filter((r) => r !== name) : [...selected, name]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="justify-between gap-2 font-normal">
          <Layers className="size-3.5 shrink-0 opacity-60" />
          <span className={cn("truncate", !all && "font-mono")}>{label}</span>
          <ChevronDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuItem onSelect={() => onChange([])} className={cn(all && "bg-accent")}>
          <Layers className="size-3.5 opacity-60" />
          <span className="flex-1">All repos</span>
          {repos && (
            <span className="text-muted-foreground text-xs tabular-nums">
              {formatCount(repos.reduce((n, r) => n + r.files, 0))}
            </span>
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {repos?.map((r) => (
          <DropdownMenuCheckboxItem
            key={r.id}
            checked={selected.includes(r.name)}
            onCheckedChange={() => toggle(r.name)}
            // Multi-select: keep the menu open while composing a scope.
            onSelect={(e) => e.preventDefault()}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{r.name}</span>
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
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{formatCount(r.files)}</span>
          </DropdownMenuCheckboxItem>
        ))}
        {repos?.length === 0 && (
          <p className="text-muted-foreground px-2 py-3 text-xs">
            No repos indexed yet. Run <code className="font-mono">codeseekr index &lt;path&gt;</code>.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
