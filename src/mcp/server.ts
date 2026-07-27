import { existsSync, readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Codeseekr, type IndexProgress } from "../index.js";
import {
  TOOLS,
  INSTRUCTIONS,
  SEARCH_TOOL,
  INDEX_TOOL,
  STATUS_TOOL,
  DOCTOR_TOOL,
  SYMBOLS_TOOL,
  INSPECT_TOOL,
  FLOWS_TOOL,
  formatStatusReport,
  formatDiagnostic,
  formatSymbols,
  formatIndexResults,
  formatSearchResult,
  formatInspectResult,
  formatFlowsResult,
  normalizeExts,
  clampLimit,
  REMOVED_SEARCH_PARAMS,
  type SearchParams,
  type IndexParams,
  type DoctorParams,
  type SymbolsParams,
  type InspectParams,
  type FlowsParams,
} from "./tools.js";

// Debounce window for search-triggered auto-refresh. 0 disables the debounce
// (every search refreshes); a huge value effectively disables refreshing.
const parsedTtl = Number.parseInt(process.env.CODESEEKR_MCP_REFRESH_TTL_MS ?? "", 10);
const REFRESH_TTL_MS = Number.isNaN(parsedTtl) ? 30000 : parsedTtl;

/**
 * Version resolution has to survive three layouts with different depths:
 * src/mcp/server.ts and dist/mcp/server.js (../../package.json is the repo
 * root) and the esbuild-flattened bin/codeseekr.js (../package.json is the
 * bundle's own package.json). Probe nearest-first, same contract as the CLI.
 */
function readVersion(): string {
  for (const rel of ["../package.json", "../../package.json"]) {
    const url = new URL(rel, import.meta.url);
    if (existsSync(url)) {
      return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
    }
  }
  throw new Error("codeseekr: could not locate package.json to read the version");
}

const version = readVersion();

function textContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorContent(error: string, code?: number, next?: string) {
  const payload = { error, ...(code !== undefined ? { code } : {}), ...(next ? { next } : {}) };
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], isError: true };
}

export interface McpServerState {
  server: Server;
  seekr: Codeseekr;
  /** Live view of the debounce clock (test hook). */
  readonly lastRefreshAt: number;
}

export function createServer(seekr?: Codeseekr): McpServerState {
  const s = seekr ?? new Codeseekr();
  let lastRefreshAt = 0;

  const server = new Server(
    { name: "codeseekr", version },
    {
      capabilities: { tools: {}, logging: {} },
      instructions: INSTRUCTIONS,
    },
  );

  const queue = new JobQueue();

  function shouldRefresh(): boolean {
    return Date.now() - lastRefreshAt >= REFRESH_TTL_MS;
  }

  // Refresh errors never fail the search: per-repo failures degrade to a log
  // message and the query runs against the existing index, same as the CLI.
  // The debounce clock is per-server and shared across repos: a refresh scoped
  // to repo A also suppresses repo B's refresh within the TTL.
  async function doRefresh(repos: string[] | undefined, embed: boolean): Promise<void> {
    const started = Date.now();
    const result = await s.refreshIndex({ repos, embed });
    for (const e of result.errors) {
      await server.sendLoggingMessage({ level: "warning", data: `refresh error on ${e.repo}: ${e.error}` });
    }
    lastRefreshAt = started;
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const progressToken = request.params._meta?.progressToken;

    // Forward indexer progress as MCP progress notifications when the client
    // supplied a progressToken; without one there is nothing to address them to.
    const onProgress = progressToken !== undefined
      ? (p: IndexProgress) => {
          const isEmbed = p.phase === "embed";
          void server.notification({
            method: "notifications/progress",
            params: {
              progressToken,
              progress: isEmbed ? (p.chunksDone ?? 0) : p.filesDone,
              ...(isEmbed && p.chunksTotal !== undefined ? { total: p.chunksTotal } : p.filesTotal > 0 ? { total: p.filesTotal } : {}),
              message: `${p.phase} ${p.repo}`,
            },
          }).catch(() => { /* progress is best-effort */ });
        }
      : undefined;

    try {
      switch (name) {
        case SEARCH_TOOL: {
          const p = args as unknown as SearchParams;
          if (!p.query) return errorContent("query is required");

          // Removed parameters fail loudly. The SDK passes unknown keys through
          // unvalidated, so without this a caller still sending queries[] gets
          // an answer to its first phrasing and no hint the rest was dropped.
          for (const [param, guidance] of Object.entries(REMOVED_SEARCH_PARAMS)) {
            if (args && param in (args as Record<string, unknown>)) {
              return errorContent(guidance);
            }
          }

          return queue.enqueue(async () => {
            const ready = s.searchReadiness();
            if (ready.code !== 0) {
              return errorContent(ready.status, ready.code, ready.next);
            }

            if (shouldRefresh()) {
              const mode = p.mode ?? "hybrid";
              await doRefresh(p.repos, mode !== "keyword" && s.runtimeReady());
            }

            const result = await s.searchFused(p.query, {
              limit: clampLimit(p.limit),
              mode: p.mode ?? "hybrid",
              full: p.full,
              ...(p.repos && p.repos.length > 0 ? { repos: p.repos } : {}),
              ...(typeof p.depth === "number" ? { depth: p.depth } : {}),
              ...(p.detail === "preview" ? { detail: "preview" as const } : {}),
            });

            return textContent(formatSearchResult(result));
          });
        }

        case INDEX_TOOL: {
          const p = args as unknown as IndexParams;
          const structuralOnly = p.structuralOnly === true;

          return queue.enqueue(async () => {
            if (p.paths && p.paths.length > 0) {
              const results = [];
              for (const repoPath of p.paths) {
                results.push(await s.indexRepo(repoPath, {
                  force: p.force,
                  skipExts: normalizeExts(p.skipExts),
                  excludes: p.excludes,
                  embed: !structuralOnly,
                  onProgress,
                }));
              }
              return textContent(formatIndexResults(results));
            }

            const results = await s.reindexAll({
              force: p.force,
              repos: p.repos,
              skipExts: normalizeExts(p.skipExts),
              excludes: p.excludes,
              embed: !structuralOnly,
              onProgress,
            });
            return textContent(formatIndexResults(results) || "No repos to reindex.");
          });
        }

        case STATUS_TOOL:
          return queue.enqueue(async () => textContent(formatStatusReport(s.statusReport())));

        case DOCTOR_TOOL: {
          const p = args as unknown as DoctorParams;
          return queue.enqueue(async () => {
            const d = s.doctor({ repos: p.repos });
            return { ...textContent(formatDiagnostic(d)), _meta: { code: d.code, next: d.next } };
          });
        }

        case SYMBOLS_TOOL: {
          const p = args as unknown as SymbolsParams;
          return queue.enqueue(async () => {
            const symbols = s.symbols(p.pattern, {
              repos: p.repos,
              kind: p.kind,
              pathGlob: p.pathGlob,
              language: p.language,
              limit: p.limit ?? 50,
            });
            return textContent(formatSymbols(symbols));
          });
        }

        case INSPECT_TOOL: {
          const p = args as unknown as InspectParams;
          if (!p.handles || p.handles.length === 0) return errorContent("handles is required and must be non-empty");
          return queue.enqueue(async () => {
            const entries = s.inspect(p.handles, { full: p.full });
            return textContent(formatInspectResult(entries));
          });
        }

        case FLOWS_TOOL: {
          const p = args as unknown as FlowsParams;
          return queue.enqueue(async () => {
            const flows = s.flows({ repos: p.repos, limit: p.limit });
            return textContent(formatFlowsResult(flows));
          });
        }

        default:
          return errorContent(`Unknown tool: ${name}`);
      }
    } catch (err) {
      return errorContent((err as Error).message || "Internal error");
    }
  });

  return {
    server,
    seekr: s,
    get lastRefreshAt() { return lastRefreshAt; },
  };
}

export async function serve(seekr?: Codeseekr): Promise<void> {
  const { server } = createServer(seekr);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

type Job<T> = () => Promise<T>;

class JobQueue {
  private queue: Job<unknown>[] = [];
  private running = false;

  enqueue<T>(job: Job<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push(async () => {
        try {
          resolve(await job());
        } catch (err) {
          reject(err);
        }
      });
      this.drain();
    });
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      await job();
    }
    this.running = false;
  }
}
