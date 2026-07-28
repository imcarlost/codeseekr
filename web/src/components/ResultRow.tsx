import { ArrowDownLeft, ArrowUpRight, ChevronDown, FileCode2, FlaskConical, Layers } from "lucide-react";
import type { FusedBlock } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename, dirname, leafName } from "@/lib/anchors";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CodeBlock } from "@/components/CodeBlock";
import { ConfidenceMeter } from "@/components/ConfidenceMeter";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";

export interface ResultRowProps {
  /** 1-based position among a repo's matches; absent on traversed context. */
  rank?: number;
  block: FusedBlock;
  repo: string;
  relPath: string;
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selected: boolean;
  onOpen: (anchor: Anchor) => void;
}

/**
 * One ranked symbol from the subgraph: a compact header row that expands into
 * the full card (confidence, source, graph references).
 *
 * The source/outline split is load-bearing, not cosmetic: an outline block
 * carries no source at all, only an anchor and its 1-hop graph. Rendering it in
 * anything that looks like a code frame would invite reading behavior off a
 * name, so outline blocks get a labelled, obviously-empty affordance instead.
 */
export function ResultRow({
  rank,
  block,
  repo,
  relPath,
  id,
  open,
  onOpenChange,
  selected,
  onOpen,
}: ResultRowProps) {
  const anchor: Anchor = { repo, relPath, line: block.startLine, endLine: block.endLine };
  const name = block.symbol ?? basename(relPath);

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} asChild>
      <div
        id={`block-${id}`}
        className={cn(
          "bg-card scroll-mt-24 overflow-hidden rounded-lg border transition-shadow",
          selected && "ring-ring/60 ring-2",
        )}
      >
        <div
          onClick={() => onOpenChange(!open)}
          className="hover:bg-muted/40 cursor-pointer space-y-1 px-4 py-2.5 transition-colors"
        >
          <div className="flex items-center gap-2">
            {rank !== undefined && (
              <span className="text-muted-foreground w-4 shrink-0 text-right font-mono text-xs tabular-nums">
                {rank}
              </span>
            )}
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ background: `var(--hop-${Math.min(block.hop, 2)})` }}
              title={block.hop === 0 ? "matched the query" : `${block.hop} hop(s) from a match`}
            />
            <span className="truncate font-mono text-sm font-medium">{name}</span>
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              {languageLabel(block.language)}
            </Badge>
            {!open && block.coverage.covered && <FlaskConical className="text-muted-foreground size-3 shrink-0" />}

            <span className="ml-auto flex shrink-0 items-center gap-2">
              <ConfidenceMeter block={block} size="mini" />
              <ChevronDown
                className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-180")}
              />
            </span>
          </div>

          {/* min-w-0 on the directory is what lets it actually truncate; the
              filename and line never give way, since that is the part being
              cited. Plain text while collapsed: the whole row is the expand
              target, and a nested link made expanding a pixel hunt. */}
          {open ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onOpen(anchor);
              }}
              className="text-muted-foreground hover:text-foreground flex w-full min-w-0 font-mono text-xs transition-colors"
              title={`Open ${relPath}:${block.startLine}`}
            >
              <span className="truncate opacity-60">{dirname(relPath)}</span>
              <span className="shrink-0">
                {basename(relPath)}:{block.startLine}
              </span>
            </button>
          ) : (
            <div
              className="text-muted-foreground flex min-w-0 font-mono text-xs"
              title={`${relPath}:${block.startLine}`}
            >
              <span className="truncate opacity-60">{dirname(relPath)}</span>
              <span className="shrink-0">
                {basename(relPath)}:{block.startLine}
              </span>
            </div>
          )}
        </div>

        <CollapsibleContent>
          <div className="space-y-2 px-4 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="text-[10px]">
                {block.kind}
              </Badge>
              <ConfidenceMeter block={block} size="full" />
                {block.reachedBy > 1 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge variant="outline" className="text-[10px]">
                        ×{block.reachedBy}
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>{block.reachedBy} retrieval seeds converge on this symbol</TooltipContent>
                  </Tooltip>
                )}
                {block.coverage.covered && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge variant="outline" className="gap-1 text-[10px]">
                        <FlaskConical className="size-3" />
                        tested
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>
                      covered by {block.coverage.tests.length} test call site
                      {block.coverage.tests.length === 1 ? "" : "s"}
                    </TooltipContent>
                  </Tooltip>
                )}
              {block.body && (
                <Badge variant="outline" className="gap-1 text-[10px]">
                  <FileCode2 className="size-3" />
                  source attached
                </Badge>
              )}
            </div>

            {block.via.length > 0 && (
              <div className="text-muted-foreground text-xs">
                reached because{" "}
                {block.via.slice(0, 2).map((v, i) => (
                  <span key={i}>
                    {i > 0 && ", "}
                    <span className="font-mono">{leafName(v.from)}</span>{" "}
                    {v.direction === "calls" ? "is called by this" : "calls this"}
                  </span>
                ))}
              </div>
            )}
          </div>

          {block.body ? (
            <>
              <Separator />
              <CodeBlock
                code={block.body}
                language={block.language}
                startLine={block.startLine}
                highlight={block.hop === 0 ? { from: block.startLine, to: block.startLine } : undefined}
                className="bg-muted/25 py-2"
              />
              {block.truncated && (
                <div className="text-muted-foreground bg-muted/40 border-t px-4 py-2 text-xs">
                  truncated at line {block.truncated.atLine} of {block.truncated.symbolEndLine} —{" "}
                  <button className="text-foreground underline underline-offset-2" onClick={() => onOpen(anchor)}>
                    open the file
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <Separator />
              <button
                onClick={() => onOpen(anchor)}
                className="text-muted-foreground hover:bg-muted/40 hover:text-foreground flex w-full items-center gap-2 px-4 py-2.5 text-xs transition-colors"
              >
                <FileCode2 className="size-3.5" />
                outline only — no source loaded. Open {basename(relPath)}:{block.startLine}, or re-run with “include
                code”.
              </button>
            </>
          )}

          {(block.callers.length > 0 || block.callees.length > 0 || block.coverage.tests.length > 0) && (
            <>
              <Separator />
              {/* Rows, not columns: these lists are independently sized, and
                  side-by-side columns left the short ones padding out to the
                  tallest while every label truncated in a narrow cell. */}
              <div className="divide-border/60 divide-y px-4 text-xs">
                <RefList
                  icon={<ArrowDownLeft className="size-3" />}
                  title={`callers (${block.callers.length})`}
                  items={block.callers.map((c) => ({
                    label: c.callerNamePath ? leafName(c.callerNamePath) : "(top level)",
                    detail: `${basename(c.relPath)}:${c.line}${c.count > 1 ? ` ×${c.count}` : ""}`,
                    anchor: { repo, relPath: c.relPath, line: c.line },
                  }))}
                  onOpen={onOpen}
                />
                <RefList
                  icon={<ArrowUpRight className="size-3" />}
                  title={`callees (${block.callees.length})`}
                  items={block.callees.map((c) => ({
                    label: c.name,
                    detail: c.definition ? `${basename(c.definition.relPath)}:${c.definition.startLine}` : "external",
                    anchor: c.definition
                      ? { repo: c.definition.repo, relPath: c.definition.relPath, line: c.definition.startLine }
                      : undefined,
                  }))}
                  onOpen={onOpen}
                />
                <RefList
                  icon={<FlaskConical className="size-3" />}
                  title={`tests (${block.coverage.tests.length})`}
                  items={block.coverage.tests.map((t) => ({
                    label: t.callerNamePath ? leafName(t.callerNamePath) : basename(t.relPath),
                    detail: `${basename(t.relPath)}:${t.line}`,
                    anchor: { repo, relPath: t.relPath, line: t.line },
                  }))}
                  onOpen={onOpen}
                />
                {block.definitions.length > 0 && (
                  <RefList
                    icon={<Layers className="size-3" />}
                    title="also defined"
                    items={block.definitions.map((d) => ({
                      label: d.namePath,
                      detail: `${basename(d.relPath)}:${d.startLine}`,
                      anchor: { repo: d.repo, relPath: d.relPath, line: d.startLine },
                    }))}
                    onOpen={onOpen}
                  />
                )}
              </div>
            </>
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

interface RefItem {
  label: string;
  detail: string;
  anchor?: Anchor;
}

/**
 * One labelled group of graph references, as a full-width row: the label sits
 * in a fixed left gutter and the entries flow beside it.
 *
 * These are answers with a location attached, not a to-do list of files to
 * open — but in a GUI the location may as well be clickable, so anything with
 * a resolved definition navigates. An unresolved (external) callee stays inert
 * rather than pretending to lead somewhere.
 */
function RefList({
  icon,
  title,
  items,
  onOpen,
}: {
  icon: React.ReactNode;
  title: string;
  items: RefItem[];
  onOpen: (a: Anchor) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:gap-4">
      <div className="text-muted-foreground flex shrink-0 items-center gap-1.5 font-medium sm:w-28 sm:pt-0.5">
        {icon}
        {title}
      </div>
      <ul className="min-w-0 flex-1 space-y-1">
        {items.map((item, i) => (
          <li key={i}>
            {item.anchor ? (
              <button
                onClick={() => onOpen(item.anchor!)}
                className="hover:bg-muted -mx-1 flex w-[calc(100%+0.5rem)] items-baseline gap-3 rounded px-1 py-0.5 text-left transition-colors"
              >
                <span className="truncate font-mono">{item.label}</span>
                <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px]">{item.detail}</span>
              </button>
            ) : (
              <div className="-mx-1 flex items-baseline gap-3 px-1 py-0.5">
                <span className="text-muted-foreground truncate font-mono">{item.label}</span>
                <span className="text-muted-foreground/60 ml-auto shrink-0 font-mono text-[11px]">
                  {item.detail}
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
