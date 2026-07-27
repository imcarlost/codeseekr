import type { StoredSymbol } from "../types.js";
import type { Store } from "../storage/store.js";

/**
 * Self-describing, stateless location reference:
 * `<repo>#<relPath>@<startLine>:<symbolPath>:<chunkHash8>`
 *
 * No result-set id, no server session state, no index snapshot — the store
 * doesn't have any of those to resolve against (autoRefresh is on by default,
 * chunk ids are AUTOINCREMENT rowids, refreshIndex mutates in place). A
 * handle instead carries enough of its own history to relocate itself: an
 * exact location to try first, a symbol path to fall back on when the line
 * moved, and a content hash to tell "still there" apart from "something else
 * is there now".
 */
export interface Handle {
  repo: string;
  relPath: string;
  startLine: number;
  symbolPath: string;
  /** First 8 hex chars of the source chunk's sha256 content hash. */
  chunkHash8: string;
}

const HANDLE_RE = /^([^#]+)#([^@]+)@(\d+):(.+):([0-9a-f]{8})$/;

export function encodeHandle(h: Handle): string {
  return `${h.repo}#${h.relPath}@${h.startLine}:${h.symbolPath}:${h.chunkHash8}`;
}

export function parseHandle(raw: string): Handle | null {
  const m = HANDLE_RE.exec(raw);
  if (!m) return null;
  const startLine = Number(m[3]);
  if (!Number.isInteger(startLine) || startLine < 1) return null;
  return { repo: m[1], relPath: m[2], startLine, symbolPath: m[4], chunkHash8: m[5] };
}

/** Build a handle for a chunk-backed location, or undefined if no chunk hash is on file (pre-upgrade row). */
export function handleFor(
  store: Store,
  repoName: string,
  repoId: number,
  relPath: string,
  startLine: number,
  symbolPath: string,
): string | undefined {
  const hash = store.getChunkContentHash(repoId, relPath, startLine);
  if (hash === undefined) return undefined;
  return encodeHandle({ repo: repoName, relPath, startLine, symbolPath, chunkHash8: hash.slice(0, 8) });
}

export type ResolveStatus = "exact" | "moved" | "changed" | "gone";

export interface ResolveResult {
  raw: string;
  status: ResolveStatus;
  parsed?: Handle;
  symbol?: StoredSymbol;
}

/**
 * Resolve a handle back to a symbol. Three tiers, tried in order, each
 * cheaper to trust than the last: exact (repo, relPath, startLine); same
 * file by symbol path (the line moved); anywhere in the repo by symbol path
 * (the file moved). The content hash then separates "found, unchanged"
 * (`exact`/`moved`) from "found, but the content differs now" (`changed`,
 * which still returns the body — the caller asked for that location's
 * current answer, not a guarantee nothing happened to it). No hash on file
 * (pre-upgrade row) is treated the same as a mismatch: `changed`, never a
 * silent `exact`. Nothing found at any tier is `gone`.
 */
export function resolveHandle(store: Store, raw: string): ResolveResult {
  const parsed = parseHandle(raw);
  if (!parsed) return { raw, status: "gone" };

  const repo = store.getRepoByName(parsed.repo) ?? store.getRepoByPath(parsed.repo);
  if (!repo) return { raw, status: "gone", parsed };

  const matches = (relPath: string, line: number): boolean => {
    const hash = store.getChunkContentHash(repo.id, relPath, line);
    return hash !== undefined && hash.startsWith(parsed.chunkHash8);
  };

  const exact = store.findSymbolByLocation(repo.id, parsed.relPath, parsed.startLine);
  if (exact) {
    return { raw, status: matches(exact.relPath, exact.startLine) ? "exact" : "changed", parsed, symbol: exact };
  }

  // No symbol recorded exactly at the minted line — a common, benign cause
  // is that the line was a leading doc comment pulled into the chunk (a
  // chunk's own start can precede its symbol's; chunker.ts never adjusts the
  // symbol row for it). Before assuming drift, check whether the covering
  // chunk's content still matches at the ORIGINAL minted line: if so, this
  // is unchanged, just resolved by symbol path rather than by line.
  if (matches(parsed.relPath, parsed.startLine)) {
    const bySymbolPath = store.findSymbolInFile(repo.id, parsed.relPath, parsed.symbolPath);
    if (bySymbolPath) return { raw, status: "exact", parsed, symbol: bySymbolPath };
  }

  const sameFile = store.findSymbolInFile(repo.id, parsed.relPath, parsed.symbolPath);
  if (sameFile) {
    return { raw, status: matches(sameFile.relPath, sameFile.startLine) ? "moved" : "changed", parsed, symbol: sameFile };
  }

  // File moved: search the whole repo by symbol path. Ambiguous matches pick
  // the innermost span, mirroring resolveCaller in traverse.ts.
  const candidates = store.querySymbols({ repoIds: [repo.id], pattern: parsed.symbolPath, limit: 8 });
  if (candidates.length > 0) {
    const innermost = candidates.reduce((best, c) =>
      c.endLine - c.startLine < best.endLine - best.startLine ? c : best,
    );
    return { raw, status: matches(innermost.relPath, innermost.startLine) ? "moved" : "changed", parsed, symbol: innermost };
  }

  return { raw, status: "gone", parsed };
}
