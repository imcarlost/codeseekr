import { ArrowLeft, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename, dirname, formatBytes } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CodeBlock } from "@/components/CodeBlock";

export interface FileViewProps {
  anchor: Anchor;
  onBack: () => void;
}

/**
 * A whole file with the anchored span highlighted. Every result in codeseekr is
 * ultimately a `file:line`, so this is where the other three views terminate —
 * without it an outline block would be a dead end.
 */
export function FileView({ anchor, onBack }: FileViewProps) {
  const { data, error, loading } = useAsync(
    (signal) => api.file(anchor.repo, anchor.relPath, signal),
    [anchor.repo, anchor.relPath],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
          <ArrowLeft className="size-4" />
          Back
        </Button>
        <div className="min-w-0 font-mono text-sm">
          <span className="text-muted-foreground">{anchor.repo} / </span>
          <span className="text-muted-foreground opacity-70">{dirname(anchor.relPath)}</span>
          <span className="font-medium">{basename(anchor.relPath)}</span>
          <span className="text-muted-foreground">:{anchor.line}</span>
        </div>
        {data && (
          <div className="ml-auto flex items-center gap-2">
            <Badge variant="secondary" className="text-[10px]">
              {data.language}
            </Badge>
            <span className="text-muted-foreground text-xs">
              {data.lines.length} lines · {formatBytes(data.bytes)}
            </span>
          </div>
        )}
      </div>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert className="size-4" />
          <AlertTitle>Cannot open this file</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {loading && <Skeleton className="h-[60vh] w-full" />}

      {data && (
        <>
          {data.truncated && (
            <Alert>
              <TriangleAlert className="size-4" />
              <AlertTitle>Truncated</AlertTitle>
              <AlertDescription>
                This file is {formatBytes(data.bytes)}; only the beginning is shown.
              </AlertDescription>
            </Alert>
          )}
          <div className="bg-card overflow-hidden rounded-lg border">
            <CodeBlock
              code={data.lines.join("\n")}
              language={data.language}
              startLine={1}
              highlight={{ from: anchor.line, to: anchor.endLine ?? anchor.line }}
              scrollTo={anchor.line}
              className="max-h-[calc(100vh-14rem)] overflow-y-auto py-2"
            />
          </div>
        </>
      )}
    </div>
  );
}
