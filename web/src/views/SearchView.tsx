import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CircleCheck,
  CircleHelp,
  Loader2,
  Search,
  Target,
  TriangleAlert,
  Waypoints,
} from "lucide-react";
import { api, type FlowsResponse, type FusedBlock, type FusedResult, type RelatedRef } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Subgraph, blockId, graphCounts } from "@/components/Subgraph";
import { ResultRow } from "@/components/ResultRow";
import { FlowCard } from "@/components/FlowCard";
import { RelatedCard } from "@/components/RelatedCard";

export interface SearchViewProps {
  /** Repo scope from the sidebar; empty means every registered repo. */
  scope: string[];
  onOpen: (anchor: Anchor) => void;
}

/** Committed query state — a search only runs when submitted, never per keystroke. */
interface Query {
  q: string;
  depth: number;
  limit: number;
  mode: "hybrid" | "semantic" | "keyword";
  full: boolean;
}

const INITIAL: Query = { q: "", depth: 2, limit: 5, mode: "hybrid", full: false };

/** Traversed rows shown per section before the "+N more" affordance. */
const SECTION_VISIBLE = 4;

const MODE_LABEL: Record<Query["mode"], string> = {
  hybrid: "Hybrid search",
  semantic: "Semantic only",
  keyword: "Keyword only",
};
const MODE_SUB: Record<Query["mode"], string> = {
  hybrid: "Semantic + BM25",
  semantic: "Dense retrieval",
  keyword: "BM25",
};

interface Row {
  block: FusedBlock;
  repo: string;
  relPath: string;
  id: string;
}

interface RepoGroup {
  repo: string;
  matches: Row[];
  callers: Row[];
  callees: Row[];
  mixed: Row[];
}

const SECTION_META = [
  { key: "matches", label: "Matches", hint: "Symbols that matched the query", icon: Target },
  { key: "callers", label: "Callers", hint: "Code that calls the matches", icon: ArrowDownLeft },
  { key: "callees", label: "Calls", hint: "Code the matches call", icon: ArrowUpRight },
  { key: "mixed", label: "Related", hint: "Reached along mixed call lineage", icon: Waypoints },
] as const;

export function SearchView({ scope, onOpen }: SearchViewProps) {
  const [draft, setDraft] = useState<Query>(() => ({ ...INITIAL, ...readHash() }));
  const [committed, setCommitted] = useState<Query | null>(() => {
    const fromHash = readHash();
    return fromHash.q ? { ...INITIAL, ...fromHash } : null;
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Sections the user expanded past their cap, keyed `repo:section`. */
  const [shownAll, setShownAll] = useState<Set<string>>(new Set());

  // Searches are expensive (model load, graph walk), so they are explicitly
  // submitted rather than debounced off the input — and the committed query
  // lives in the hash so a reload or a shared link reproduces the result.
  useEffect(() => {
    if (committed) writeHash(committed, scope);
  }, [committed, scope]);

  // Scope is a dependency of the search, not of the form: narrowing the scope
  // re-runs the committed query against the new selection rather than leaving
  // results on screen that no longer match what the sidebar says is selected.
  const { data, error, loading, elapsedMs } = useAsync<FusedResult>(
    (signal) => api.search({ ...committed!, repos: scope }, signal),
    [committed, scope.join(",")],
    { skip: !committed },
  );

  // Flows are query-independent contract bridges, so they refetch on scope
  // changes only — which also keeps their per-call lexical scans bounded.
  const { data: flowsData } = useAsync<FlowsResponse>(
    (signal) => api.flows(scope.length ? scope : undefined, 8, signal),
    [scope.join(",")],
    { skip: !committed },
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.q.trim()) setCommitted({ ...draft, q: draft.q.trim() });
  };

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const flat = data.files.flatMap((f) =>
      f.blocks.map((block) => ({
        block,
        repo: f.repo,
        relPath: f.relPath,
        id: blockId(f.repo, f.relPath, block.startLine),
      })),
    );
    flat.sort((a, b) => a.block.hop - b.block.hop || b.block.score - a.block.score);
    return flat;
  }, [data]);

  // One section per repo (repos in rank order of their best match), with the
  // traversed context split by the call direction the engine derived. Score is
  // only comparable within a hop tier, so it orders inside a section, never
  // across them.
  const groups = useMemo<RepoGroup[]>(() => {
    const byRepo = new Map<string, RepoGroup>();
    const out: RepoGroup[] = [];
    for (const row of rows) {
      let g = byRepo.get(row.repo);
      if (!g) {
        g = { repo: row.repo, matches: [], callers: [], callees: [], mixed: [] };
        byRepo.set(row.repo, g);
        out.push(g);
      }
      if (row.block.hop === 0) g.matches.push(row);
      else if (row.block.role === "caller") g.callers.push(row);
      else if (row.block.role === "callee") g.callees.push(row);
      else g.mixed.push(row);
    }
    return out;
  }, [rows]);

  // Each new result opens the top match of every repo and collapses the rest,
  // so a multi-repo answer doesn't hide one side behind a chevron.
  useEffect(() => {
    setExpanded(new Set(groups.map((g) => g.matches[0]?.id).filter((id): id is string => Boolean(id))));
    setShownAll(new Set());
    setSelected(null);
  }, [groups]);

  const counts = useMemo(() => (data ? graphCounts(data) : { nodes: 0, edges: 0 }), [data]);

  const flows = useMemo(() => {
    const all = flowsData?.flows ?? [];
    if (all.length === 0) return [];
    // Bridges touching the current result surface first, the rest capped.
    const inResults = new Set(data?.files.map((f) => `${f.repo}:${f.relPath}`) ?? []);
    const touches = (f: FlowsResponse["flows"][number]) =>
      [...f.declares, ...f.uses].some((m) => inResults.has(`${m.repo}:${m.relPath}`));
    const related = all.filter(touches);
    const other = all.filter((f) => !related.includes(f)).slice(0, 3);
    return [...related, ...other];
  }, [flowsData, data]);

  const setRowOpen = (id: string, open: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  /** Reveal, expand and scroll to a row — from a graph node or a related pair. */
  const revealRow = (id: string) => {
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    setSelected(id);
    setExpanded((prev) => new Set(prev).add(id));
    // Uncap whichever section holds it, or the row stays unmounted.
    const section = row.block.hop === 0 ? "matches" : (row.block.role ?? "mixed");
    setShownAll((prev) => new Set(prev).add(`${row.repo}:${section === "caller" ? "callers" : section === "callee" ? "callees" : section}`));
    // The row may not be mounted until the state above lands.
    requestAnimationFrame(() =>
      document.getElementById(`block-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }),
    );
  };

  /** Ids of every block currently on screen, so a related pair can tell whether it points at one. */
  const rowIds = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);

  /**
   * Relatedness is computed over more matches than the result list shows, so a
   * pair can name a symbol that has no row here. Scrolling to a row that does
   * not exist would just do nothing, so those open the file at the anchor
   * instead — the pair carries one for exactly this case.
   */
  const onSelectRelated = (ref: RelatedRef) => {
    const id = blockId(ref.repo, ref.relPath, ref.startLine);
    if (rowIds.has(id)) revealRow(id);
    else onOpen({ repo: ref.repo, relPath: ref.relPath, line: ref.startLine });
  };

  return (
    <div className="space-y-5">
      <form onSubmit={submit} className="space-y-3">
        <h1 className="text-base font-semibold tracking-tight">Semantic search across your code</h1>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <Input
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              placeholder="Ask one question in prose — “how does PIN blocking work”"
              className="h-12 pl-9 text-sm"
              autoFocus
            />
          </div>
          <Button type="submit" className="h-12 px-6" disabled={!draft.q.trim() || loading}>
            {loading ? <Loader2 className="size-4 animate-spin" /> : "Search"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <LabeledControl label="Mode">
            <Select
              value={draft.mode}
              onValueChange={(v) => setDraft({ ...draft, mode: v as Query["mode"] })}
            >
              <SelectTrigger className="min-w-[170px]">
                <span className="flex flex-col items-start leading-tight">
                  <span className="text-xs font-medium">{MODE_LABEL[draft.mode]}</span>
                  <span className="text-muted-foreground text-[10px]">{MODE_SUB[draft.mode]}</span>
                </span>
              </SelectTrigger>
              {/* position="popper" is load-bearing: the default item-aligned
                  placement cannot measure these two-line items and renders the
                  open list off-screen. */}
              <SelectContent position="popper">
                {(Object.keys(MODE_LABEL) as Query["mode"][]).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    <span className="flex flex-col items-start leading-tight">
                      <span>{MODE_LABEL[mode]}</span>
                      <span className="text-muted-foreground text-[10px]">{MODE_SUB[mode]}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </LabeledControl>

          <LabeledControl label="Max depth">
            <Select
              value={String(draft.depth)}
              onValueChange={(v) => setDraft({ ...draft, depth: Number(v) })}
            >
              <SelectTrigger className="w-[150px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">No traversal</SelectItem>
                <SelectItem value="1">1 level</SelectItem>
                <SelectItem value="2">2 levels</SelectItem>
                <SelectItem value="3">3 levels</SelectItem>
              </SelectContent>
            </Select>
          </LabeledControl>

          <LabeledControl
            label="Results"
            hint="How many top matches the search starts from. The call-graph context around them grows from these, so more results also means a wider subgraph."
          >
            <Select
              value={String(draft.limit)}
              onValueChange={(v) => setDraft({ ...draft, limit: Number(v) })}
            >
              <SelectTrigger className="w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[3, 5, 8, 12, 20].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n} matches
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </LabeledControl>

          <div className="flex items-center gap-2 self-center">
            <Switch
              id="full"
              checked={draft.full}
              onCheckedChange={(v) => setDraft({ ...draft, full: v })}
            />
            <Label htmlFor="full" className="text-muted-foreground text-xs font-normal">
              Include code
            </Label>
          </div>
        </div>
      </form>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert className="size-4" />
          <AlertTitle>Search failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {loading && (
        <div className="space-y-4">
          <Skeleton className="h-4 w-44" />
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
            <div className="space-y-3">
              <Skeleton className="h-64 w-full" />
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-11 w-full" />
              ))}
            </div>
            <Skeleton className="hidden h-80 w-full lg:block" />
          </div>
        </div>
      )}

      {!loading && !committed && (
        <div className="text-muted-foreground rounded-lg border border-dashed py-16 text-center text-sm">
          <p>Search assembles a call subgraph, not a ranked list.</p>
          <p className="mt-1 text-xs">
            Ask one question in prose. Two unrelated things are two searches, not one padded query.
          </p>
        </div>
      )}

      {!loading && data && rows.length === 0 && (
        <div className="text-muted-foreground rounded-lg border border-dashed py-16 text-center text-sm">
          Nothing matched “{committed?.q}”.
        </div>
      )}

      {!loading && data && rows.length > 0 && (
        <div className="space-y-4">
          {data.degraded === "keyword-only" && (
            <Alert>
              <TriangleAlert className="size-4" />
              <AlertTitle>Keyword-only results</AlertTitle>
              <AlertDescription>
                {data.hint ?? "The embedding runtime is unavailable, so this ran as BM25 only."}
              </AlertDescription>
            </Alert>
          )}

          <p className="flex items-center gap-1.5 text-xs">
            <CircleCheck className="size-3.5 text-(--hop-0)" />
            Found {rows.length} result{rows.length === 1 ? "" : "s"}
            {elapsedMs !== null && <span className="text-muted-foreground">in {elapsedMs}ms</span>}
          </p>

          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
            <div className="space-y-6">
              {/* First, because it is the cross-cutting answer: which matches
                  in different repos look like counterparts. Per-repo sections
                  below can only speak for one repo at a time. */}
              {data.related && data.related.length > 0 && (
                <RelatedCard
                  related={data.related}
                  onSelect={onSelectRelated}
                  isListed={(ref) => rowIds.has(blockId(ref.repo, ref.relPath, ref.startLine))}
                />
              )}

              {groups.map((g) => (
                <section key={g.repo} className="space-y-3">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b pb-1.5">
                    <h2 className="font-mono text-sm font-semibold">{g.repo}</h2>
                    <span className="text-muted-foreground text-xs">
                      {g.matches.length} match{g.matches.length === 1 ? "" : "es"}
                      {g.callers.length > 0 && ` · ${g.callers.length} caller${g.callers.length === 1 ? "" : "s"}`}
                      {g.callees.length > 0 && ` · ${g.callees.length} call${g.callees.length === 1 ? "" : "s"}`}
                      {g.mixed.length > 0 && ` · ${g.mixed.length} related`}
                    </span>
                  </div>

                  {SECTION_META.map(({ key, label, hint, icon: Icon }) => {
                    const section = g[key];
                    if (section.length === 0) return null;
                    const sectionKey = `${g.repo}:${key}`;
                    // Matches are the answer, so they are never capped; the
                    // traversed context is, or one hot repo buries the next.
                    const capped = key !== "matches" && !shownAll.has(sectionKey);
                    const visible = capped ? section.slice(0, SECTION_VISIBLE) : section;
                    return (
                      <div key={key} className="space-y-2">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <h3 className="text-muted-foreground flex w-fit cursor-help items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
                              <Icon className="size-3" />
                              {label}
                              <span className="tabular-nums opacity-60">{section.length}</span>
                            </h3>
                          </TooltipTrigger>
                          <TooltipContent>{hint}</TooltipContent>
                        </Tooltip>
                        <div className="space-y-2">
                          {visible.map((row, i) => (
                            <ResultRow
                              key={row.id}
                              rank={key === "matches" ? i + 1 : undefined}
                              block={row.block}
                              repo={row.repo}
                              relPath={row.relPath}
                              id={row.id}
                              open={expanded.has(row.id)}
                              onOpenChange={(open) => setRowOpen(row.id, open)}
                              selected={selected === row.id}
                              onOpen={onOpen}
                            />
                          ))}
                          {capped && section.length > SECTION_VISIBLE && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-muted-foreground h-7 w-full text-xs"
                              onClick={() => setShownAll((prev) => new Set(prev).add(sectionKey))}
                            >
                              + {section.length - SECTION_VISIBLE} more
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>

            <div className="space-y-4 lg:sticky lg:top-[calc(var(--header-h)+1rem)]">
              <div className="bg-card rounded-lg border p-4">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-medium">Assembled subgraph</h2>
                  <p className="text-muted-foreground text-xs">
                    {counts.nodes} node{counts.nodes === 1 ? "" : "s"} · {counts.edges} edge
                    {counts.edges === 1 ? "" : "s"}
                  </p>
                </div>
                <Subgraph result={data} selectedId={selected} onSelect={revealRow} />
              </div>

              {flows.map((flow) => (
                <FlowCard key={flow.handle} flow={flow} onOpen={onOpen} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function LabeledControl({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground flex items-center gap-1 text-xs">
        {label}
        {hint && (
          <Tooltip>
            <TooltipTrigger asChild>
              <CircleHelp className="size-3 cursor-help opacity-70" />
            </TooltipTrigger>
            <TooltipContent className="max-w-60">{hint}</TooltipContent>
          </Tooltip>
        )}
      </span>
      {children}
    </div>
  );
}

/**
 * Persist the committed query in the location hash so results survive a reload.
 * Scope rides along even though it is owned by the sidebar — a link that
 * reproduces the query but not the repos it ran against reproduces a different
 * result. App reads it back on mount.
 */
function writeHash(q: Query, scope: string[]): void {
  const p = new URLSearchParams({ q: q.q });
  if (q.depth !== INITIAL.depth) p.set("depth", String(q.depth));
  if (q.limit !== INITIAL.limit) p.set("limit", String(q.limit));
  if (q.mode !== INITIAL.mode) p.set("mode", q.mode);
  if (q.full) p.set("full", "1");
  for (const r of scope) p.append("repo", r);
  history.replaceState(null, "", `#${p}`);
}

function readHash(): Partial<Query> {
  const p = new URLSearchParams(location.hash.replace(/^#/, ""));
  const q = p.get("q");
  if (!q) return {};
  const mode = p.get("mode");
  return {
    q,
    depth: p.has("depth") ? Number(p.get("depth")) : INITIAL.depth,
    limit: p.has("limit") ? Number(p.get("limit")) : INITIAL.limit,
    mode: mode === "semantic" || mode === "keyword" ? mode : "hybrid",
    full: p.get("full") === "1",
  };
}
