import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Codeseekr } from "../index.js";
import { Api, ApiError } from "./api.js";

/**
 * Built UI assets, resolved as a sibling of this module — the same convention
 * `src/embedding/mlx.ts` uses for the Python worker, and it holds in both
 * layouts for the same reason: tsc emits `dist/serve/server.js` with the assets
 * copied to `dist/serve/web/`, and esbuild flattens the CLI to `bin/codeseekr.js`
 * with them vendored at `bin/web/`. Sibling position is the one thing both have
 * in common.
 */
const WEB_ROOT = fileURLToPath(new URL("./web/", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface ServeOptions {
  host: string;
  port: number;
  /** Allow the pre-search index refresh (a write). Off by default. */
  refresh: boolean;
}

/**
 * Build the HTTP server. Split from `listen` so tests can bind an ephemeral
 * port without going through the CLI's port-scanning path.
 */
export function createServer(seekr: Codeseekr, opts: ServeOptions): http.Server {
  const api = new Api(seekr, { refresh: opts.refresh });

  return http.createServer(async (req, res) => {
    // The UI is same-origin with its API, so a browser never needs CORS to
    // reach it. Staying closed means another page in the user's browser cannot
    // read this one's responses — which include local source code.
    if (!isAllowedHost(req.headers.host, opts)) {
      send(res, 403, { error: "host not allowed" });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      // Read-only by construction: there is no write path to reach.
      res.setHeader("Allow", "GET, HEAD");
      send(res, 405, { error: "this server is read-only" });
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      send(res, 400, { error: "malformed url" });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        send(res, 200, await api.handle(url.pathname, url.searchParams));
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 500;
        if (status >= 500) console.error(`serve: ${url.pathname} failed:`, err);
        send(res, status, { error: (err as Error).message });
      }
      return;
    }

    serveStatic(url.pathname, res);
  });
}

/**
 * Bind, walking forward from the requested port when it is taken so a second
 * `serve` (or a leftover process) doesn't just fail. Resolves with the address
 * actually bound.
 */
export function listen(
  server: http.Server,
  opts: ServeOptions,
  attempts = 10,
): Promise<{ host: string; port: number }> {
  return new Promise((resolve, reject) => {
    let port = opts.port;
    let left = attempts;

    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && left-- > 0) {
        port++;
        server.listen(port, opts.host);
        return;
      }
      server.off("error", onError);
      reject(err);
    };

    server.on("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(
        typeof addr === "object" && addr !== null
          ? { host: opts.host, port: addr.port }
          : { host: opts.host, port },
      );
    });
    server.listen(port, opts.host);
  });
}

/** True when the UI bundle is present; false means the build step was skipped. */
export function hasWebAssets(): boolean {
  return fs.existsSync(path.join(WEB_ROOT, "index.html"));
}

/**
 * Reject requests whose Host header isn't one this server was bound for. A
 * page on any origin can point a request at 127.0.0.1, and DNS rebinding lets
 * an attacker-controlled name resolve there; checking Host means those requests
 * are refused before they can read anything off the local index.
 */
function isAllowedHost(header: string | undefined, opts: ServeOptions): boolean {
  if (!header) return false;
  // Strip the port: the hostname is the part that matters.
  const name = header.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1" || name === opts.host.toLowerCase();
}

/**
 * Serve a built asset, falling back to index.html so client-side routes survive
 * a reload. Paths are resolved and contained under WEB_ROOT for the same reason
 * repo files are: a request is untrusted input.
 */
function serveStatic(pathname: string, res: http.ServerResponse): void {
  if (!hasWebAssets()) {
    send(res, 503, {
      error: "UI assets are missing — run `npm run build:web` (or reinstall the plugin)",
    });
    return;
  }

  const rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  const target = path.resolve(WEB_ROOT, rel);
  const contained = target === path.resolve(WEB_ROOT) || target.startsWith(path.resolve(WEB_ROOT) + path.sep);
  const file = contained && rel !== "" && fs.existsSync(target) && fs.statSync(target).isFile()
    ? target
    : path.join(WEB_ROOT, "index.html");

  const ext = path.extname(file);
  res.setHeader("Content-Type", CONTENT_TYPES[ext] ?? "application/octet-stream");
  // Vite fingerprints everything under /assets/, so those are immutable; the
  // entry document must never be cached or a rebuilt UI won't load.
  res.setHeader(
    "Cache-Control",
    file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  );
  res.writeHead(200);
  fs.createReadStream(file).pipe(res);
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}
