import { useState } from "react";
import { ChevronRight, Ellipsis, FlaskConical, Loader2, Repeat } from "lucide-react";
import { api, type CallerRef, type CallerSite, type CallersResponse } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename, leafName } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { cn } from "@/lib/utils";

export interface CallerTreeProps {
  /** Repo the block lives in — the walk stays inside it. */
  repo: string;
  /** The block's own symbol, so immediate recursion is caught at the first level. */
  symbol?: string;
  callers: CallerRef[];
  onOpen: (a: Anchor) => void;
}

/**
 * Hops the chain can be walked before the UI stops offering to go further.
 * Not a correctness bound — each level is one cheap indexed lookup — but past
 * this the indentation has eaten the row and a person tracing a chain this long
 * wants a search, not more chevrons.
 */
const MAX_DEPTH = 6;

/** Caller groups fetched per level. Deliberately below the API's cap of 100. */
const FANOUT = 20;

/**
 * The callers list, walkable upward: every entry whose call site sits inside a
 * named definition can be expanded to show what calls *that*, recursively.
 *
 * A block only ever carries its direct callers, which answers "who calls this"
 * and immediately raises "and who calls them" — previously a second search.
 * Each level is a single `call_edges` lookup, so it is expanded on demand
 * rather than pre-fetched: a search result has many callers and almost none of
 * them get opened.
 */
export function CallerTree({ repo, symbol, callers, onOpen }: CallerTreeProps) {
  const root = symbol ? [leafName(symbol)] : [];
  return (
    <ul className="min-w-0 flex-1 space-y-1">
      {callers.map((c, i) => (
        <CallerBranch
          key={`${c.relPath}:${c.line}:${i}`}
          site={{
            repo,
            callerNamePath: c.callerNamePath,
            relPath: c.relPath,
            line: c.line,
            count: c.count,
            test: false,
          }}
          chain={root}
          depth={0}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}

function CallerBranch({
  site,
  chain,
  depth,
  onOpen,
}: {
  site: CallerSite;
  /** Leaf names already on this branch, so a call cycle stops expanding. */
  chain: string[];
  depth: number;
  onOpen: (a: Anchor) => void;
}) {
  const [open, setOpen] = useState(false);
  const name = site.callerNamePath ? leafName(site.callerNamePath) : null;
  // A top-level call site has no enclosing definition to be called in turn, and
  // a name already on this branch would just walk the cycle forever.
  const cyclic = name !== null && chain.includes(name);
  const expandable = name !== null && !cyclic && depth < MAX_DEPTH;

  const { data, error, loading } = useAsync<CallersResponse>(
    (signal) => api.callers(site.callerNamePath!, site.repo, FANOUT, signal),
    [site.repo, site.callerNamePath],
    { skip: !open || !expandable },
  );

  return (
    <li>
      <div className="flex items-baseline gap-1">
        {expandable ? (
          <button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="text-muted-foreground hover:text-foreground -ml-0.5 shrink-0 self-center rounded p-0.5 transition-colors"
            title={open ? `Hide what calls ${name}` : `Show what calls ${name}`}
          >
            {loading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
            )}
          </button>
        ) : (
          // Same footprint as the chevron, so labels stay on one column
          // whether or not a row can be walked further.
          <span
            className="flex size-4 shrink-0 items-center justify-center self-center"
            title={
              cyclic
                ? `${name} is already on this branch — the chain loops back`
                : name === null
                  ? "called at file top level — nothing encloses it"
                  : "chain depth limit — open the file to keep tracing"
            }
          >
            {cyclic ? (
              <Repeat className="text-muted-foreground/50 size-3" />
            ) : (
              name !== null && <Ellipsis className="text-muted-foreground/50 size-3" />
            )}
          </span>
        )}

        <button
          onClick={() => onOpen({ repo: site.repo, relPath: site.relPath, line: site.line })}
          className="hover:bg-muted -mx-1 flex min-w-0 flex-1 items-baseline gap-3 rounded px-1 py-0.5 text-left transition-colors"
          title={`Open ${site.relPath}:${site.line}`}
        >
          <span className={cn("truncate font-mono", name === null && "text-muted-foreground italic")}>
            {name ?? "(top level)"}
          </span>
          <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1 font-mono text-[11px]">
            {site.test && <FlaskConical className="size-3" />}
            {basename(site.relPath)}:{site.line}
            {site.count > 1 && ` ×${site.count}`}
          </span>
        </button>
      </div>

      {open && expandable && (
        // The rule is the branch: it makes "these are the callers of the row
        // above" readable at a glance, which plain indentation does not once
        // two levels are open at once.
        <ul className="border-border/60 mt-1 ml-1.5 space-y-1 border-l pl-2.5">
          {error && <li className="text-destructive text-[11px]">{error}</li>}
          {!loading && data?.callers.length === 0 && (
            <li className="text-muted-foreground/70 text-[11px] italic">
              nothing calls {name} — entry point, or reached from outside the index
            </li>
          )}
          {data?.callers.map((c, i) => (
            <CallerBranch
              key={`${c.relPath}:${c.line}:${i}`}
              site={c}
              chain={name ? [...chain, name] : chain}
              depth={depth + 1}
              onOpen={onOpen}
            />
          ))}
          {/* A level that comes back full was cut at the fanout, and a silently
              trimmed caller list reads as a complete one. */}
          {data?.callers.length === FANOUT && (
            <li className="text-muted-foreground/70 text-[11px] italic">
              first {FANOUT} call sites — {name} has more
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
