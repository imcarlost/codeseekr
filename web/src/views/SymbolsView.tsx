import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { api, type RepoRow } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { basename, dirname } from "@/lib/anchors";
import { useAsync, useDebounced } from "@/lib/useAsync";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScopeSelect } from "@/components/ScopeSelect";

const ANY = "__any__";

export interface SymbolsViewProps {
  repos: RepoRow[] | null;
  /** Repo scope, app-level; empty means every registered repo. */
  scope: string[];
  onScopeChange: (next: string[]) => void;
  onOpen: (anchor: Anchor) => void;
}

/**
 * Structural symbol lookup. This is the cheap path — no model load, no
 * embedding round-trip — so unlike search it can safely run on every keystroke
 * (debounced) rather than on submit.
 */
export function SymbolsView({ repos, scope, onScopeChange, onOpen }: SymbolsViewProps) {
  const [q, setQ] = useState("");
  const [pathGlob, setPathGlob] = useState("");
  const [kind, setKind] = useState(ANY);
  const [language, setLanguage] = useState(ANY);

  const debouncedQ = useDebounced(q, 200);
  const debouncedGlob = useDebounced(pathGlob, 300);

  const { data, error, loading } = useAsync(
    (signal) =>
      api.symbols(
        {
          q: debouncedQ || undefined,
          repos: scope.length ? scope : undefined,
          kind: kind === ANY ? undefined : kind,
          language: language === ANY ? undefined : language,
          pathGlob: debouncedGlob || undefined,
          limit: 200,
        },
        signal,
      ),
    [debouncedQ, debouncedGlob, kind, language, scope.join(",")],
  );

  // Filter options come from the rows on screen: the API has no facet endpoint,
  // and inventing a fixed list would show kinds this index doesn't contain.
  const { kinds, languages } = useMemo(() => {
    const k = new Set<string>();
    const l = new Set<string>();
    for (const s of data?.symbols ?? []) {
      k.add(s.kind);
      l.add(s.language);
    }
    return { kinds: [...k].sort(), languages: [...l].sort() };
  }, [data]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-64 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Symbol name — exact, or use % as a wildcard"
            className="pl-9"
            autoFocus
          />
        </div>
        <Input
          value={pathGlob}
          onChange={(e) => setPathGlob(e.target.value)}
          placeholder="Path glob — */src/*"
          className="w-48 font-mono text-xs"
        />
        <FacetSelect value={kind} onChange={setKind} options={kinds} label="Any kind" />
        <FacetSelect value={language} onChange={setLanguage} options={languages} label="Any language" />
        <ScopeSelect repos={repos} selected={scope} onChange={onScopeChange} />
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}

      {loading && !data ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <div className="rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[36%]">Symbol</TableHead>
                <TableHead className="w-44">Kind</TableHead>
                <TableHead>Location</TableHead>
                <TableHead className="w-20 text-right">Lines</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.symbols ?? []).map((s) => (
                <TableRow
                  key={s.id}
                  onClick={() => onOpen({ repo: s.repoName, relPath: s.relPath, line: s.startLine, endLine: s.endLine })}
                  className="cursor-pointer"
                >
                  {/* max-w-0 is what makes truncate work inside a fixed table
                      layout — without it a long signature sets the column's
                      intrinsic width and pushes the later columns off-screen. */}
                  <TableCell className="max-w-0 font-mono text-xs">
                    <div className="flex items-baseline gap-2">
                      <span className="shrink-0 font-medium">{s.namePath}</span>
                      {s.signature && (
                        <span className="text-muted-foreground truncate opacity-70">{s.signature}</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-0">
                    <Badge variant="secondary" className="max-w-full text-[10px]">
                      <span className="truncate">{s.kind}</span>
                    </Badge>
                  </TableCell>
                  {/* The directory prefix is what gets sacrificed, never the
                      filename and line — that's the part you came here for. */}
                  <TableCell className="max-w-0 font-mono text-xs" title={`${s.relPath}:${s.startLine}`}>
                    <div className="flex items-baseline">
                      <span className="text-muted-foreground truncate opacity-60">
                        {s.repoName} / {dirname(s.relPath)}
                      </span>
                      <span className="shrink-0">
                        {basename(s.relPath)}:{s.startLine}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
                    {s.endLine - s.startLine + 1}
                  </TableCell>
                </TableRow>
              ))}
              {data && data.symbols.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="text-muted-foreground py-12 text-center text-sm">
                    No symbols match those filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {data?.truncated && (
        <p className="text-muted-foreground text-xs">
          Showing the first {data.limit} matches — narrow the filters to see the rest.
        </p>
      )}
    </div>
  );
}

function FacetSelect({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  label: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-[150px]">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>{label}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
