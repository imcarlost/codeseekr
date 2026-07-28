import type { Codeseekr } from "../index.js";
import type { SearchMode } from "../search/hybrid.js";
import { readRepoFile, FileAccessError } from "./files.js";

/** An error carrying the HTTP status the server should answer with. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiOptions {
  /**
   * Allow the pre-search incremental refresh. Off by default: refreshing
   * *writes* to the index, and `serve` is a read-only surface. The dashboard
   * surfaces staleness instead so a stale index is visible rather than silently
   * corrected.
   */
  refresh: boolean;
}

/**
 * The read-only HTTP API. Every handler is a thin projection of a `Codeseekr`
 * method — no retrieval, ranking, or traversal logic lives here, so the GUI can
 * never drift from what the CLI and the MCP server return.
 */
export class Api {
  /**
   * Search is serialized. `better-sqlite3` is synchronous and an embed call is
   * a blocking round-trip to one MLX worker, so overlapping searches would
   * queue on the model anyway — chaining them keeps that explicit and stops a
   * browser firing several requests from stacking work on the socket.
   */
  private searchQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly seekr: Codeseekr,
    private readonly opts: ApiOptions,
  ) {}

  /** Route a GET path + query to its handler. Returns the JSON body. */
  async handle(pathname: string, params: URLSearchParams): Promise<unknown> {
    switch (pathname) {
      case "/api/status":
        return this.status();
      case "/api/doctor":
        return this.seekr.doctor();
      case "/api/repos":
        return this.repos();
      case "/api/languages":
        return this.languages(params);
      case "/api/symbols":
        return this.symbols(params);
      case "/api/search":
        return this.search(params);
      case "/api/callers":
        return this.callers(params);
      case "/api/flows":
        return this.flows(params);
      case "/api/file":
        return this.file(params);
      default:
        throw new ApiError(404, `no such endpoint: ${pathname}`);
    }
  }

  /**
   * Status plus the readiness code, so the UI can render the same "run
   * `codeseekr setup`" guidance the CLI gives instead of an empty dashboard.
   */
  private status() {
    return {
      ...this.seekr.statusReport(),
      readiness: this.seekr.searchReadiness(),
      autoRefresh: this.opts.refresh,
    };
  }

  /** Registered repos joined with their file/chunk counts and drift state. */
  private repos() {
    const stale = new Map(this.seekr.checkStale().map((d) => [d.repo.name, d]));
    return this.seekr.store.repoStats().map((r) => {
      const drift = stale.get(r.name);
      return {
        ...r,
        changed: drift?.changed ?? 0,
        deleted: drift?.deleted ?? 0,
        stale: Boolean(drift && drift.changed + drift.deleted > 0),
      };
    });
  }

  /**
   * Language composition, scoped by `?repo=`. The share is computed here rather
   * than in the browser so every caller divides by the same total — including
   * the languages trimmed off a "top N" display, which would otherwise make the
   * visible percentages add up to more than they should.
   */
  private languages(params: URLSearchParams) {
    const names = listParam(params, "repo");
    const repoIds = names && this.knownRepoIds(names);
    const rows = this.seekr.store.languageStats(repoIds);
    const lines = rows.reduce((n, r) => n + r.lines, 0);
    return {
      totalLines: lines,
      languages: rows.map((r) => ({ ...r, share: lines > 0 ? r.lines / lines : 0 })),
    };
  }

  private symbols(params: URLSearchParams) {
    const limit = intParam(params, "limit", 100, 1, 1000);
    const rows = this.seekr.symbols(params.get("q") || undefined, {
      repos: listParam(params, "repo"),
      kind: params.get("kind") || undefined,
      language: params.get("language") || undefined,
      pathGlob: params.get("pathGlob") || undefined,
      limit,
    });
    // The caller needs to know whether it is looking at a truncated view, and
    // querySymbols has no total — a full row at the cap means "there is more".
    return { symbols: rows, limit, truncated: rows.length === limit };
  }

  private async search(params: URLSearchParams) {
    const query = (params.get("q") ?? "").trim();
    if (!query) throw new ApiError(400, "q is required");

    const mode = params.get("mode") ?? "hybrid";
    if (mode !== "hybrid" && mode !== "semantic" && mode !== "keyword") {
      throw new ApiError(400, `invalid mode: ${mode}`);
    }

    const run = async () => {
      if (this.opts.refresh) await this.seekr.refreshIndex({ embed: mode !== "keyword" });
      return this.seekr.searchFused(query, {
        limit: intParam(params, "limit", 5, 1, 50),
        depth: params.has("depth") ? intParam(params, "depth", 2, 0, 5) : undefined,
        repos: listParam(params, "repo"),
        mode: mode as SearchMode,
        full: params.get("full") === "true",
      });
    };

    const queued = this.searchQueue.then(run, run);
    // Keep the chain alive regardless of outcome, but don't let a rejected
    // search leave an unhandled rejection behind on the queue itself.
    this.searchQueue = queued.catch(() => undefined);
    return queued;
  }

  /**
   * Callers of one symbol. Structural and model-free, so it bypasses the search
   * queue — this backs walking the call chain upward from a result, which is a
   * click-by-click interaction and must not wait behind a search.
   */
  private callers(params: URLSearchParams) {
    const symbol = (params.get("symbol") ?? "").trim();
    if (!symbol) throw new ApiError(400, "symbol is required");
    const names = listParam(params, "repo");
    // Unknown names 404 rather than silently widening: a caller walk is scoped
    // to the repo the row came from, and answering it from every repo instead
    // would look like a real result.
    if (names) this.knownRepoIds(names);
    return {
      symbol,
      callers: this.seekr.callersOf(symbol, { repos: names, limit: intParam(params, "limit", 20, 1, 100) }),
    };
  }

  /** Resolve repo names to ids, 404-ing on any the index does not know. */
  private knownRepoIds(names: string[]): number[] {
    const known = new Map(this.seekr.listRepos().map((r) => [r.name, r.id]));
    return names.map((name) => {
      const id = known.get(name);
      if (id === undefined) throw new ApiError(404, `unknown repo: ${name}`);
      return id;
    });
  }

  /**
   * Cross-repo contract flows. Synchronous and model-free (lexical scans over
   * the store), so it bypasses the search queue. Unknown repo names are
   * silently skipped to match search's scoping, not languages' 404.
   */
  private flows(params: URLSearchParams) {
    return {
      flows: this.seekr.flows({
        repos: listParam(params, "repo"),
        limit: intParam(params, "limit", 20, 1, 50),
      }),
    };
  }

  private file(params: URLSearchParams) {
    const repo = params.get("repo");
    const relPath = params.get("path");
    if (!repo) throw new ApiError(400, "repo is required");
    if (!relPath) throw new ApiError(400, "path is required");
    try {
      return readRepoFile(this.seekr.listRepos(), repo, relPath);
    } catch (err) {
      if (err instanceof FileAccessError) throw new ApiError(err.status, err.message);
      throw err;
    }
  }
}

/** Repeated `?repo=a&repo=b` params, or undefined when none were given. */
function listParam(params: URLSearchParams, key: string): string[] | undefined {
  const values = params.getAll(key).filter(Boolean);
  return values.length > 0 ? values : undefined;
}

/** A bounded integer param; rejects garbage rather than silently defaulting. */
function intParam(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const raw = params.get(key);
  if (raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ApiError(400, `${key} must be an integer in [${min}, ${max}]`);
  }
  return n;
}
