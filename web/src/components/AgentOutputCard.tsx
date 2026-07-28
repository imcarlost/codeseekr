import { useEffect, useState } from "react";
import { Check, Braces } from "lucide-react";
import type { FusedResult } from "@/lib/api";
import { Button } from "@/components/ui/button";

export function copyResultJson(data: FusedResult): void {
  void navigator.clipboard.writeText(JSON.stringify(data, null, 2));
}

/** The raw FusedResult payload — the same structured output agents consume. */
export function AgentOutputCard({ data }: { data: FusedResult }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);

  return (
    <div className="bg-card flex items-center gap-3 rounded-lg border p-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium">Agent-friendly output</p>
        <p className="text-muted-foreground text-xs">Structured subgraph JSON, ready for LLMs and tools.</p>
      </div>
      <Button
        variant="outline"
        size="icon"
        className="size-8 shrink-0"
        title="Copy result JSON"
        onClick={() => {
          copyResultJson(data);
          setCopied(true);
        }}
      >
        {copied ? <Check className="size-3.5 text-(--hop-0)" /> : <Braces className="size-3.5" />}
      </Button>
    </div>
  );
}
