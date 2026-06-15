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
 * Per-(dataDir, model) unix socket for the warm embedding daemon. Keyed by a
 * hash of the model so two models never share a socket (their dims differ).
 */
export function socketPathFor(dataDir, model) {
    const hash = crypto.createHash("sha256").update(model).digest("hex").slice(0, 8);
    return path.join(dataDir, `embed-${hash}.sock`);
}
//# sourceMappingURL=warmSocket.js.map