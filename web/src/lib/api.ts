import type { FusedResult } from "@core/search/fused.js";
import type { CallerSite, Diagnostic, StatusReport, Flow } from "@core/index.js";
import type { StoredSymbol } from "@core/types.js";

/*
 * The engine's own types, imported type-only so nothing from src/ is pulled
 * into the bundle (it would drag better-sqlite3 with it). This is what keeps
 * the GUI from drifting out of sync with what `search` actually returns: if a
 * FusedBlock field changes, this app stops compiling.
 */
export type {
  FusedResult,
  FusedBlock,
  FusedFileGroup,
  CallerRef,
  CalleeRef,
  SymbolRef,
  BlockRole,
  RelatedMatch,
  RelatedRef,
} from "@core/search/fused.js";
export type { Provenance } from "@core/search/traverse.js";
export type { Diagnostic, StatusReport, Flow, FlowMember, CallerSite } from "@core/index.js";
export type { StoredSymbol } from "@core/types.js";

/** `status`, plus the readiness verdict the CLI branches on. */
export interface StatusResponse extends StatusReport {
  readiness: { code: number; status: string; next?: string };
  autoRefresh: boolean;
}

export interface RepoRow {
  id: number;
  name: string;
  path: string;
  files: number;
  chunks: number;
  lastIndexedAt: number | null;
  changed: number;
  deleted: number;
  stale: boolean;
}

export interface LanguageRow {
  language: string;
  files: number;
  /** Indexed lines attributed to this language. */
  lines: number;
  /** Fraction of `totalLines`, computed server-side over every language. */
  share: number;
}

export interface LanguagesResponse {
  totalLines: number;
  languages: LanguageRow[];
}

export interface SymbolsResponse {
  symbols: StoredSymbol[];
  limit: number;
  truncated: boolean;
}

export interface FileResponse {
  repo: string;
  relPath: string;
  absPath: string;
  language: string;
  lines: string[];
  bytes: number;
  truncated: boolean;
}

export interface FlowsResponse {
  flows: Flow[];
}

export interface CallersResponse {
  /** The symbol the callers were resolved for, echoed back. */
  symbol: string;
  callers: CallerSite[];
}

export interface SearchParams {
  q: string;
  repos?: string[];
  depth?: number;
  limit?: number;
  mode?: "hybrid" | "semantic" | "keyword";
  full?: boolean;
}

/** An API response that came back with a non-2xx status. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function get<T>(path: string, params?: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const qs = params && [...params].length > 0 ? `?${params}` : "";
  const res = await fetch(`/api${path}${qs}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

export const api = {
  status: (signal?: AbortSignal) => get<StatusResponse>("/status", undefined, signal),

  doctor: (signal?: AbortSignal) => get<Diagnostic>("/doctor", undefined, signal),

  repos: (signal?: AbortSignal) => get<RepoRow[]>("/repos", undefined, signal),

  languages: (repos: string[] | undefined, signal?: AbortSignal) => {
    const p = new URLSearchParams();
    for (const r of repos ?? []) p.append("repo", r);
    return get<LanguagesResponse>("/languages", p, signal);
  },

  symbols: (
    opts: { q?: string; repos?: string[]; kind?: string; language?: string; pathGlob?: string; limit?: number },
    signal?: AbortSignal,
  ) => {
    const p = new URLSearchParams();
    if (opts.q) p.set("q", opts.q);
    if (opts.kind) p.set("kind", opts.kind);
    if (opts.language) p.set("language", opts.language);
    if (opts.pathGlob) p.set("pathGlob", opts.pathGlob);
    if (opts.limit) p.set("limit", String(opts.limit));
    for (const r of opts.repos ?? []) p.append("repo", r);
    return get<SymbolsResponse>("/symbols", p, signal);
  },

  search: (opts: SearchParams, signal?: AbortSignal) => {
    const p = new URLSearchParams({ q: opts.q });
    if (opts.depth !== undefined) p.set("depth", String(opts.depth));
    if (opts.limit !== undefined) p.set("limit", String(opts.limit));
    if (opts.mode) p.set("mode", opts.mode);
    if (opts.full) p.set("full", "true");
    for (const r of opts.repos ?? []) p.append("repo", r);
    return get<FusedResult>("/search", p, signal);
  },

  /** Who calls `symbol` — one level up the call chain, scoped to a repo. */
  callers: (symbol: string, repo: string, limit?: number, signal?: AbortSignal) => {
    const p = new URLSearchParams({ symbol, repo });
    if (limit !== undefined) p.set("limit", String(limit));
    return get<CallersResponse>("/callers", p, signal);
  },

  flows: (repos: string[] | undefined, limit: number | undefined, signal?: AbortSignal) => {
    const p = new URLSearchParams();
    if (limit !== undefined) p.set("limit", String(limit));
    for (const r of repos ?? []) p.append("repo", r);
    return get<FlowsResponse>("/flows", p, signal);
  },

  file: (repo: string, path: string, signal?: AbortSignal) =>
    get<FileResponse>("/file", new URLSearchParams({ repo, path }), signal),
};
