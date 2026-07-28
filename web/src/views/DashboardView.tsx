import { CheckCircle2, CircleAlert, CircleX, Database, FileText, Hash, Server } from "lucide-react";
import { api, type Diagnostic, type RepoRow, type StatusResponse } from "@/lib/api";
import { formatBytes, formatCount, formatWhen } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LanguageStats } from "@/components/LanguageStats";
import { cn } from "@/lib/utils";

export interface DashboardViewProps {
  status: StatusResponse | null;
  /** Fetched once by App and shared with the sidebar; null while in flight. */
  repos: RepoRow[] | null;
}

/**
 * Index health, rendered from the same `status` and `doctor` payloads the CLI
 * prints. Read-only by design: a failing check shows the command that fixes it
 * rather than a button, because fixing it means writing to the index and this
 * surface never does.
 */
export function DashboardView({ status, repos }: DashboardViewProps) {
  const { data: doctor } = useAsync<Diagnostic>((signal) => api.doctor(signal), []);

  if (!status) return <Skeleton className="h-96 w-full" />;

  return (
    <div className="space-y-6">
      {status.readiness.code !== 0 && (
        <Alert>
          <CircleAlert className="size-4" />
          <AlertTitle className="capitalize">{status.readiness.status}</AlertTitle>
          <AlertDescription>
            {status.readiness.next ? (
              <>
                Run <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">{status.readiness.next}</code>{" "}
                in a terminal, then reload.
              </>
            ) : (
              "This environment cannot run the embedding model."
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat icon={<Database className="size-4" />} label="Repositories" value={String(status.repos.length)} />
        <Stat
          icon={<FileText className="size-4" />}
          label="Files"
          value={formatCount(status.repos.reduce((n, r) => n + r.files, 0))}
        />
        <Stat icon={<Hash className="size-4" />} label="Symbols" value={formatCount(status.symbols)} />
        <Stat
          icon={<Server className="size-4" />}
          label="Search mode"
          value={status.searchMode === "hybrid" ? "Hybrid" : "Keyword only"}
          hint={
            status.pendingEmbeds > 0 ? `${formatCount(status.pendingEmbeds)} chunks pending embed` : undefined
          }
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Repositories</CardTitle>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {!repos ? (
            <Skeleton className="mx-6 mb-6 h-32" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Name</TableHead>
                  <TableHead>Path</TableHead>
                  <TableHead className="text-right">Files</TableHead>
                  <TableHead className="text-right">Chunks</TableHead>
                  <TableHead className="text-right">Indexed</TableHead>
                  <TableHead className="w-32">Drift</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(repos ?? []).map((r) => (
                  <TableRow key={r.id} className="hover:bg-transparent">
                    <TableCell className="font-mono text-xs font-medium">{r.name}</TableCell>
                    <TableCell className="text-muted-foreground max-w-xs truncate font-mono text-xs">
                      {r.path}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">{formatCount(r.files)}</TableCell>
                    <TableCell className="text-right text-xs tabular-nums">{formatCount(r.chunks)}</TableCell>
                    <TableCell className="text-muted-foreground text-right text-xs">
                      {formatWhen(r.lastIndexedAt)}
                    </TableCell>
                    <TableCell>
                      {r.stale ? (
                        <Badge variant="outline" className="text-[10px]">
                          {r.changed > 0 && `${r.changed} changed`}
                          {r.changed > 0 && r.deleted > 0 && ", "}
                          {r.deleted > 0 && `${r.deleted} deleted`}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground text-xs">up to date</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Whole-index view on purpose: the Index tab reports the store, not the
            current scope, so the breakdown ignores the search scope. */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Languages</CardTitle>
          </CardHeader>
          <CardContent>
            <LanguageStats repos={[]} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Health checks</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {doctor ? (
              Object.entries(doctor.checks).map(([name, check]) => (
                <div key={name} className="flex items-start gap-2.5 text-sm">
                  {check.ok ? (
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-(--hop-0)" />
                  ) : (
                    <CircleX className="text-destructive mt-0.5 size-4 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <span className="capitalize">{name}</span>
                    <p className="text-muted-foreground truncate text-xs">{check.detail}</p>
                  </div>
                </div>
              ))
            ) : (
              <Skeleton className="h-40" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Index</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2 text-sm">
              <Row label="Model" value={status.model ?? "not set"} mono />
              <Row label="Dimensions" value={status.dims ? String(status.dims) : "—"} />
              <Row label="Data directory" value={status.dataDir} mono />
              <Row label="Embed cache" value={`${formatCount(status.cache.entries)} · ${formatBytes(status.cache.bytes)}`} />
              <Row
                label="Auto refresh"
                value={status.autoRefresh ? "on (--refresh)" : "off — this server is read-only"}
              />
            </dl>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card>
      <CardContent className="pt-1">
        <div className="text-muted-foreground flex items-center gap-2 text-xs">
          {icon}
          {label}
        </div>
        <p className="mt-1.5 text-2xl font-semibold tabular-nums">{value}</p>
        {hint && <p className="text-muted-foreground mt-1 text-xs">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground shrink-0 text-xs">{label}</dt>
      <dd className={cn("truncate text-right text-xs", mono && "font-mono")} title={value}>
        {value}
      </dd>
    </div>
  );
}
