import type { StoredSymbol } from "../types.js";

/**
 * Resolve a callee leaf name to its most plausible definition, seen from the
 * file the call happens in. Name-global resolution is the failure mode this
 * exists to avoid ("onAction" resolving to an unrelated ViewModel), so the
 * preference order is deliberately conservative:
 *
 *  1. a definition in the same file;
 *  2. the definition sharing the most leading path segments (same module) —
 *     at least one segment must be shared;
 *  3. a repo-unique definition (only one candidate anywhere);
 *  4. otherwise undefined — the callee is treated as external/ambiguous, which
 *     renders as `(external)` instead of a confidently wrong edge.
 */
export function resolveCallee(defs: StoredSymbol[], fromRelPath: string): StoredSymbol | undefined {
  if (defs.length === 0) return undefined;

  const sameFile = defs.find((d) => d.relPath === fromRelPath);
  if (sameFile) return sameFile;

  let best: StoredSymbol | undefined;
  let bestShared = 0;
  let tied = false;
  for (const d of defs) {
    const shared = sharedDirSegments(d.relPath, fromRelPath);
    if (shared > bestShared) {
      best = d;
      bestShared = shared;
      tied = false;
    } else if (shared === bestShared && shared > 0) {
      tied = true;
    }
  }
  // Two candidates at the same depth (e.g. both under `feature/`) are not a
  // module match — that would be first-wins guessing.
  if (best && !tied) return best;

  return defs.length === 1 ? defs[0] : undefined;
}

/** Number of leading directory segments two repo-relative paths share. */
function sharedDirSegments(a: string, b: string): number {
  const as = a.split("/").slice(0, -1);
  const bs = b.split("/").slice(0, -1);
  let n = 0;
  while (n < as.length && n < bs.length && as[n] === bs[n]) n++;
  return n;
}
