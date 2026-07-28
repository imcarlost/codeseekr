import { useCallback, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { api, type RepoRow, type StatusResponse } from "@/lib/api";
import type { Anchor } from "@/lib/anchors";
import { useAsync } from "@/lib/useAsync";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Sidebar } from "@/components/Sidebar";
import { SearchView } from "@/views/SearchView";
import { SymbolsView } from "@/views/SymbolsView";
import { DashboardView } from "@/views/DashboardView";
import { FileView } from "@/views/FileView";

type Tab = "search" | "symbols" | "index";

export default function App() {
  const [tab, setTab] = useState<Tab>("search");
  const [file, setFile] = useState<Anchor | null>(null);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  // Repo scope is app-level state, owned here and read by the sidebar, the
  // search, the symbol browser, and the language breakdown. It seeds from the
  // hash so a shared search link restores the scope it was run under.
  const [scope, setScope] = useState<string[]>(() =>
    new URLSearchParams(location.hash.replace(/^#/, "")).getAll("repo"),
  );

  const { data: status, error } = useAsync<StatusResponse>((signal) => api.status(signal), []);
  const { data: repos } = useAsync<RepoRow[]>((signal) => api.repos(signal), []);

  // The file viewer overlays whichever tab is open rather than replacing it, so
  // going back never loses a search that took a model load to produce.
  const openFile = useCallback((anchor: Anchor) => {
    setFile(anchor);
    window.scrollTo({ top: 0 });
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
  };

  return (
    <div className="min-h-screen">
      <header className="bg-background/80 sticky top-0 z-20 border-b backdrop-blur-sm">
        <div className="flex h-[calc(var(--header-h)-1px)] items-center">
          {/* The wordmark occupies exactly the sidebar's footprint, so the tabs
              begin on the same vertical as the content column beside it. */}
          <div className="flex w-52 shrink-0 items-baseline gap-2 px-6 lg:w-60">
            <span className="font-mono text-sm font-semibold tracking-tight">codeseekr</span>
            <span className="text-muted-foreground text-[11px]">local index</span>
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-6 px-6">
            <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
              <TabsList>
                <TabsTrigger value="search">Search</TabsTrigger>
                <TabsTrigger value="symbols">Symbols</TabsTrigger>
                <TabsTrigger value="index">Status</TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="ml-auto flex items-center gap-3">
            {status && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant={status.searchMode === "hybrid" ? "secondary" : "outline"} className="gap-1.5">
                    <span
                      className="size-1.5 rounded-full"
                      style={{ background: status.searchMode === "hybrid" ? "var(--hop-0)" : "var(--chart-5)" }}
                    />
                    {status.searchMode === "hybrid" ? "hybrid" : "keyword only"}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  {status.searchMode === "hybrid"
                    ? "BM25 + dense retrieval over the embedded index"
                    : "No vectors available — searches run as BM25 only"}
                </TooltipContent>
              </Tooltip>
            )}
              <Button variant="ghost" size="icon" className="size-8" onClick={toggleTheme} title="Toggle theme">
                {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="flex items-start">
        <Sidebar repos={repos} selected={scope} onChange={setScope} />

        <main className="min-w-0 flex-1 px-6 py-6">
          <div className="mx-auto max-w-7xl">
            {error && (
              <p className="text-destructive mb-4 text-sm">
                Cannot reach the codeseekr server: {error}
              </p>
            )}

            {file && <FileView anchor={file} onBack={() => setFile(null)} />}

            {/* The tab tree stays mounted (hidden) under the file viewer: a
                search took a model load to produce, and unmounting SearchView
                would re-run it the moment the user comes back. */}
            <div className={file ? "hidden" : undefined}>
              <div className={tab === "search" ? "" : "hidden"}>
                <SearchView scope={scope} onOpen={openFile} />
              </div>
              {tab === "symbols" && <SymbolsView scope={scope} onOpen={openFile} />}
              {tab === "index" && <DashboardView status={status} repos={repos} />}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
