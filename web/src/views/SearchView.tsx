import { useEffect, useMemo, useState } from "react";
import { Loader2, Search, TriangleAlert } from "lucide-react";
import { api, type FusedResult, type RepoRow } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { dirname, basename } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Subgraph, blockId } from "@/components/Subgraph";
import { BlockCard } from "@/components/BlockCard";
import { ScopeSelect } from "@/components/ScopeSelect";

export interface SearchViewProps {
  repos: RepoRow[] | null;
  /** Repo scope, app-level; empty means every registered repo. */
  scope: string[];
  onScopeChange: (next: string[]) => void;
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

export function SearchView({ repos, scope, onScopeChange, onOpen }: SearchViewProps) {
  const [draft, setDraft] = useState<Query>(() => ({ ...INITIAL, ...readHash() }));
  const [committed, setCommitted] = useState<Query | null>(() => {
    const fromHash = readHash();
    return fromHash.q ? { ...INITIAL, ...fromHash } : null;
  });
  const [selected, setSelected] = useState<string | null>(null);

  // Searches are expensive (model load, graph walk), so they are explicitly
  // submitted rather than debounced off the input — and the committed query
  // lives in the hash so a reload or a shared link reproduces the result.
  useEffect(() => {
    if (committed) writeHash(committed, scope);
  }, [committed, scope]);

  // Scope is a dependency of the search, not of the form: narrowing the sidebar
  // re-runs the committed query against the new scope rather than leaving
  // results on screen that no longer match what the sidebar says is selected.
  const { data, error, loading } = useAsync<FusedResult>(
    (signal) => api.search({ ...committed!, repos: scope }, signal),
    [committed, scope.join(",")],
    { skip: !committed },
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.q.trim()) setCommitted({ ...draft, q: draft.q.trim() });
  };

  const blockCount = useMemo(
    () => data?.files.reduce((n, f) => n + f.blocks.length, 0) ?? 0,
    [data],
  );

  const onSelectNode = (id: string) => {
    setSelected(id);
    document.getElementById(`block-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="space-y-6">
      <form onSubmit={submit} className="space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <Input
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              placeholder="Ask one question in prose — “how does PIN blocking work”"
              className="h-11 pl-9"
              autoFocus
            />
          </div>
          <Button type="submit" className="h-11 px-6" disabled={!draft.q.trim() || loading}>
            {loading ? <Loader2 className="size-4 animate-spin" /> : "Search"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <ScopeSelect repos={repos} selected={scope} onChange={onScopeChange} />

          <Select
            value={String(draft.depth)}
            onValueChange={(v) => setDraft({ ...draft, depth: Number(v) })}
          >
            <SelectTrigger className="w-[140px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">No traversal</SelectItem>
              <SelectItem value="1">Depth 1</SelectItem>
              <SelectItem value="2">Depth 2</SelectItem>
              <SelectItem value="3">Depth 3 · blast radius</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={draft.mode}
            onValueChange={(v) => setDraft({ ...draft, mode: v as Query["mode"] })}
          >
            <SelectTrigger className="w-[150px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="hybrid">Hybrid</SelectItem>
              <SelectItem value="semantic">Semantic only</SelectItem>
              <SelectItem value="keyword">Keyword only</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={String(draft.limit)}
            onValueChange={(v) => setDraft({ ...draft, limit: Number(v) })}
          >
            <SelectTrigger className="w-[120px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[3, 5, 8, 12, 20].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n} seeds
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="flex items-center gap-2">
            <Switch
              id="full"
              checked={draft.full}
              onCheckedChange={(v) => setDraft({ ...draft, full: v })}
            />
            <Label htmlFor="full" className="text-muted-foreground text-xs font-normal">
              Full source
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
        <div className="space-y-3">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-52 w-full" />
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

      {!loading && data && data.files.length === 0 && (
        <div className="text-muted-foreground rounded-lg border border-dashed py-16 text-center text-sm">
          Nothing matched “{committed?.q}”.
        </div>
      )}

      {!loading && data && data.files.length > 0 && (
        <div className="space-y-6">
          {data.degraded === "keyword-only" && (
            <Alert>
              <TriangleAlert className="size-4" />
              <AlertTitle>Keyword-only results</AlertTitle>
              <AlertDescription>
                {data.hint ?? "The embedding runtime is unavailable, so this ran as BM25 only."}
              </AlertDescription>
            </Alert>
          )}

          <div className="bg-card rounded-lg border p-4">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium">Assembled subgraph</h2>
              <p className="text-muted-foreground text-xs">
                {blockCount} symbol{blockCount === 1 ? "" : "s"} · {data.seeds} seed
                {data.seeds === 1 ? "" : "s"} · depth {data.depth}
              </p>
            </div>
            <Subgraph result={data} selectedId={selected} onSelect={onSelectNode} />
          </div>

          <div className="space-y-6">
            {data.files.map((file) => (
              <section key={`${file.repo}:${file.relPath}`} className="space-y-2">
                <button
                  onClick={() => onOpen({ repo: file.repo, relPath: file.relPath, line: 1 })}
                  className="text-muted-foreground hover:text-foreground group flex items-baseline gap-2 font-mono text-xs transition-colors"
                >
                  <span className="opacity-60">{file.repo}</span>
                  <span>/</span>
                  <span>
                    <span className="opacity-60">{dirname(file.relPath)}</span>
                    <span className="group-hover:underline">{basename(file.relPath)}</span>
                  </span>
                </button>
                <div className="space-y-3">
                  {file.blocks.map((block) => {
                    const id = blockId(file.repo, file.relPath, block.startLine);
                    return (
                      <BlockCard
                        key={id}
                        id={id}
                        block={block}
                        repo={file.repo}
                        relPath={file.relPath}
                        selected={selected === id}
                        onOpen={onOpen}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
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
