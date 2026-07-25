import path from "node:path";
import crypto from "node:crypto";

/**
 * Pure, side-effect-free helpers shared by the warm client and the warm daemon.
 *
 * These live apart from warmServer.ts on purpose: warmServer.ts ends in a
 * main-module guard that launches the daemon, so importing *anything* from it
 * drags that guard into the importer's module graph. When the CLI is bundled
 * into a single file, `import.meta.url` collapses to the bundle's path and the
 * guard would wrongly fire. Keeping the shared bits here lets the client import
 * them without pulling in the daemon's entry point.
 */

/** Default idle TTL: unload the model this long after the last request. */
export const DEFAULT_IDLE_MS = 180_000;

/**
 * U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR. `JSON.stringify` emits
 * both raw — legal JSON, but Node's `readline` counts them as line terminators.
 */
const JSON_SAFE_LINE_SEPARATORS = /[\u2028\u2029]/g;

/**
 * Serialize one newline-delimited-JSON frame.
 *
 * Escaping the two separators above is what keeps a frame on a single line. A
 * lone U+2028 inside a chunk (one appears in iOS-mach) used to split a request
 * into two fragments, neither of which parsed as JSON; both were dropped in
 * silence, so the peer never answered, the batch hit its 30s timeout, and the
 * whole embed drain aborted with every remaining chunk still pending. The
 * escaped form is still valid JSON and parses back to the identical string.
 */
export function ndjson(value: unknown): string {
  const json = JSON.stringify(value).replace(JSON_SAFE_LINE_SEPARATORS, (c) =>
    c === "\u2028" ? "\\u2028" : "\\u2029",
  );
  return json + "\n";
}

/**
 * Per-(dataDir, model) unix socket for the warm embedding daemon. Keyed by a
 * hash of the model so two models never share a socket (their dims differ).
 */
export function socketPathFor(dataDir: string, model: string): string {
  const hash = crypto.createHash("sha256").update(model).digest("hex").slice(0, 8);
  return path.join(dataDir, `embed-${hash}.sock`);
}
