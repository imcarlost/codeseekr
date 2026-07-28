import { ArrowRight, Waypoints } from "lucide-react";
import type { Flow } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename } from "@/lib/anchors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const KIND_LABEL: Record<Flow["kind"], string> = {
  http_route: "HTTP route",
  event_topic: "event topic",
  graphql_op: "GraphQL op",
  rpc_method: "RPC method",
  schema_ref: "schema type",
};

export interface FlowCardProps {
  flow: Flow;
  onOpen: (anchor: Anchor) => void;
}

/**
 * One cross-repo contract bridge. The declaration side is the anchor ("View
 * match" jumps there); the uses side is a lexical proposal at fixed low
 * confidence, so it is labelled "proposed", never claimed as proven.
 */
export function FlowCard({ flow, onOpen }: FlowCardProps) {
  const declare = flow.declares[0];
  return (
    <div className="bg-card space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Waypoints className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-xs font-medium">Cross-repo match</span>
        <Badge variant="secondary" className="ml-auto text-[10px]">
          {KIND_LABEL[flow.kind]}
        </Badge>
      </div>

      <p className="truncate font-mono text-sm font-medium" title={flow.handle}>
        {flow.handle}
      </p>

      <div className="flex flex-wrap gap-1">
        {flow.repos.map((r) => (
          <Badge key={r} variant="outline" className="font-mono text-[10px]">
            {r}
          </Badge>
        ))}
      </div>

      <p className="text-muted-foreground text-xs">
        declared in{" "}
        <span className="font-mono">
          {declare.repo}/{basename(declare.relPath)}:{declare.line}
        </span>
        {flow.uses.length > 0 && (
          <>
            {" "}
            ·{" "}
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="underline decoration-dotted underline-offset-2">
                  {flow.uses.length} proposed use{flow.uses.length === 1 ? "" : "s"}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                Lexical matches on the token, proposed rather than proven call sites
              </TooltipContent>
            </Tooltip>
          </>
        )}
      </p>

      <Button
        variant="outline"
        size="sm"
        className="h-7 w-full gap-1.5 text-xs"
        onClick={() => onOpen({ repo: declare.repo, relPath: declare.relPath, line: declare.line })}
      >
        View match
        <ArrowRight className="size-3" />
      </Button>
    </div>
  );
}
