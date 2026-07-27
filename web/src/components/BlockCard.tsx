import { ArrowDownLeft, ArrowUpRight, Copy, FileCode2, FlaskConical, Layers } from "lucide-react";
import type { FusedBlock } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename, dirname, leafName } from "@/lib/anchors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CodeBlock } from "@/components/CodeBlock";
import { cn } from "@/lib/utils";

export interface BlockCardProps {
  block: FusedBlock;
  repo: string;
  relPath: string;
  id: string;
  selected: boolean;
  onOpen: (anchor: Anchor) => void;
}

/**
 * One symbol from the subgraph.
 *
 * The source/outline split is load-bearing, not cosmetic: an outline block
 * carries no source at all, only an anchor and its 1-hop graph. Rendering it in
 * anything that looks like a code frame would invite reading behavior off a
 * name, so outline blocks get a labelled, obviously-empty affordance instead.
 */
export function BlockCard({ block, repo, relPath, id, selected, onOpen }: BlockCardProps) {
  const anchor: Anchor = { repo, relPath, line: block.startLine, endLine: block.endLine };
  const name = block.symbol ? leafName(block.symbol) : basename(relPath);

  return (
    <div
      id={`block-${id}`}
      className={cn(
        "bg-card scroll-mt-24 overflow-hidden rounded-lg border transition-shadow",
        selected && "ring-ring/60 ring-2",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: `var(--hop-${Math.min(block.hop, 2)})` }}
          title={block.hop === 0 ? "matched the query" : `${block.hop} hop(s) from a match`}
        />
        <span className="font-mono text-sm font-medium">{block.symbol ?? name}</span>
        <Badge variant="secondary" className="text-[10px]">
          {block.kind}
        </Badge>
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

        <button
          onClick={() => onOpen(anchor)}
          className="text-muted-foreground hover:text-foreground ml-auto truncate font-mono text-xs transition-colors"
          title={`${relPath}:${block.startLine}`}
        >
          <span className="opacity-60">{dirname(relPath)}</span>
          {basename(relPath)}:{block.startLine}
        </button>
        {block.body && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => navigator.clipboard.writeText(block.body!)}
            title="Copy source"
          >
            <Copy className="size-3.5" />
          </Button>
        )}
      </div>

      {block.via.length > 0 && (
        <div className="text-muted-foreground px-4 pb-2 text-xs">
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

      {block.body ? (
        <>
          <Separator />
          <CodeBlock
            code={block.body}
            language={block.language}
            startLine={block.startLine}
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
            outline only — no source loaded. Open {basename(relPath)}:{block.startLine}, or re-run with “full
            source”.
          </button>
        </>
      )}

      {(block.callers.length > 0 || block.callees.length > 0 || block.definitions.length > 0) && (
        <>
          <Separator />
          <div className="grid gap-x-6 gap-y-3 px-4 py-3 text-xs sm:grid-cols-2">
            <RefList
              icon={<ArrowDownLeft className="size-3" />}
              title="called by"
              items={block.callers.map((c) => ({
                label: c.callerNamePath ? leafName(c.callerNamePath) : "(top level)",
                detail: `${basename(c.relPath)}:${c.line}${c.count > 1 ? ` ×${c.count}` : ""}`,
                anchor: { repo, relPath: c.relPath, line: c.line },
              }))}
              onOpen={onOpen}
            />
            <RefList
              icon={<ArrowUpRight className="size-3" />}
              title="calls"
              items={block.callees.map((c) => ({
                label: c.name,
                detail: c.definition ? `${basename(c.definition.relPath)}:${c.definition.startLine}` : "external",
                anchor: c.definition
                  ? { repo: c.definition.repo, relPath: c.definition.relPath, line: c.definition.startLine }
                  : undefined,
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
            {block.coverage.tests.length > 0 && (
              <RefList
                icon={<FlaskConical className="size-3" />}
                title="covered by"
                items={block.coverage.tests.map((t) => ({
                  label: t.callerNamePath ? leafName(t.callerNamePath) : basename(t.relPath),
                  detail: `${basename(t.relPath)}:${t.line}`,
                  anchor: { repo, relPath: t.relPath, line: t.line },
                }))}
                onOpen={onOpen}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

interface RefItem {
  label: string;
  detail: string;
  anchor?: Anchor;
}

/**
 * A group of graph references. These are answers with a location attached, not
 * a to-do list of files to open — but in a GUI the location may as well be
 * clickable, so anything with a resolved definition navigates. An unresolved
 * (external) callee stays inert rather than pretending to lead somewhere.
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
    <div>
      <div className="text-muted-foreground mb-1.5 flex items-center gap-1.5 font-medium">
        {icon}
        {title}
      </div>
      <ul className="space-y-1">
        {items.map((item, i) => (
          <li key={i}>
            {item.anchor ? (
              <button
                onClick={() => onOpen(item.anchor!)}
                className="hover:bg-muted -mx-1 flex w-[calc(100%+0.5rem)] items-baseline gap-2 rounded px-1 py-0.5 text-left transition-colors"
              >
                <span className="truncate font-mono">{item.label}</span>
                <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px]">{item.detail}</span>
              </button>
            ) : (
              <div className="-mx-1 flex items-baseline gap-2 px-1 py-0.5">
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
