import type { EmbeddingProvider, CodeseekrConfig, StoredChunk } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolvePromptStyle, formatQueryText } from "../embedding/promptStyle.js";
import { pathClass } from "./pathClass.js";
import { SimilarUnavailableError, assertDimsMatch } from "./similar.js";

/**
 * Drift/duplicate reporting over the existing vectors (the moat, batch form):
 *
 *  - `dupesReport`: pairwise near-neighbor scan. Near-dupes within a repo are
 *    copy-paste debt; high-similarity pairs across repos are cross-platform
 *    twins (and, below the dupe threshold, drift candidates — the Android/iOS
 *    pair that used to match and no longer does).
 *  - `dupesDiff`: the PR hook. Embed a unified diff's added hunks and flag
 *    existing code that already does the same thing.
 */

export interface DupesOptions {
  /** Restrict the scan to these repo names. */
  repos?: string[];
  /** Minimum cosine similarity for a reported pair (default 0.88). */
  threshold?: number;
  /** Max pairs reported (default 50). */
  limit?: number;
}

/** One near-duplicate pair (a.id < b.id; deduped symmetrically). */
export interface DupePair {
  kind: "duplicate" | "twin"; // same repo vs cross-repo
  similarity: number;
  a: ChunkRef;
  b: ChunkRef;
}

export interface ChunkRef {
  repo: string;
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  symbol?: string;
}

/** One added-hunk match from the diff hook. */
export interface DiffMatch {
  /** Where the added lines live in the diff. */
  file: string;
  startLine: number;
  endLine: number;
  /** Existing indexed code that already does this. */
  existing: ChunkRef & { similarity: number };
}

const DEFAULT_THRESHOLD = 0.88;
const DEFAULT_LIMIT = 50;
const DIFF_THRESHOLD = 0.9; // PLAN: PR hook flags >= 0.9
/** Added-hunk blocks smaller than this are noise (imports, one-liners). */
const MIN_BLOCK_LINES = 3;
const MIN_BLOCK_CHARS = 80;

/**
 * Batch near-neighbor scan over every embedded src chunk in scope. O(N) dense
 * queries against the vec index; blobs are fed back verbatim (no re-embedding,
 * no model load).
 */
export function dupesReport(store: Store, opts: DupesOptions = {}): DupePair[] {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const repoIds = resolveRepoIds(store, opts.repos);

  const seen = new Set<string>();
  const pairs: DupePair[] = [];

  for (const row of store.iterateEmbedded(repoIds)) {
    // Tests and docs duplicate on purpose; only src chunks are debt.
    if (pathClass(row.relPath) !== "src") continue;
    const hits = store.denseSearch(row.embedding, 6, repoIds);
    for (const h of hits) {
      if (h.chunkId === row.chunkId) continue;
      const similarity = 1 - h.distance;
      if (similarity < threshold) break; // distance-ordered
      const key = row.chunkId < h.chunkId ? `${row.chunkId}:${h.chunkId}` : `${h.chunkId}:${row.chunkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const chunks = store.getChunks([row.chunkId, h.chunkId]);
      const a = chunks.get(row.chunkId);
      const b = chunks.get(h.chunkId);
      if (!a || !b) continue;
      if (pathClass(b.relPath) !== "src") continue;
      // Adjacent/overlapping chunks of one file are chunking artifacts, not dupes.
      if (a.repoId === b.repoId && a.relPath === b.relPath) continue;
      pairs.push({
        kind: a.repoId === b.repoId ? "duplicate" : "twin",
        similarity,
        a: toRef(a),
        b: toRef(b),
      });
    }
  }

  pairs.sort((x, y) => y.similarity - x.similarity);
  return pairs.slice(0, limit);
}

/**
 * PR hook: parse a unified diff, embed each substantial block of added lines,
 * and flag indexed code with >= threshold similarity — "this already exists",
 * with the existing symbol's location for the review comment.
 */
export async function dupesDiff(
  store: Store,
  embedder: EmbeddingProvider,
  cfg: CodeseekrConfig,
  diffText: string,
  opts: DupesOptions = {},
): Promise<DiffMatch[]> {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const threshold = opts.threshold ?? DIFF_THRESHOLD;
  const repoIds = resolveRepoIds(store, opts.repos);
  const blocks = addedBlocks(diffText);
  if (blocks.length === 0) return [];

  const style = resolvePromptStyle(embedder.model, cfg.embedding.promptStyle);
  const texts = blocks.map((b) => formatQueryText(b.text, style, cfg.embedding.similarInstruction));
  const vectors = await embedder.embed(texts);
  if (vectors[0]) assertDimsMatch(store, vectors[0]);

  const out: DiffMatch[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const hits = store.denseSearch(vectors[i], 3, repoIds);
    for (const h of hits) {
      const similarity = 1 - h.distance;
      if (similarity < threshold) break;
      const chunk = store.getChunks([h.chunkId]).get(h.chunkId);
      if (!chunk) continue;
      // The diff's own file: an edit legitimately resembles its surroundings.
      if (blocks[i].file.endsWith(chunk.relPath) || chunk.relPath.endsWith(blocks[i].file)) continue;
      out.push({
        file: blocks[i].file,
        startLine: blocks[i].startLine,
        endLine: blocks[i].endLine,
        existing: { ...toRef(chunk), similarity },
      });
    }
  }
  out.sort((x, y) => y.existing.similarity - x.existing.similarity);
  return out.slice(0, opts.limit ?? DEFAULT_LIMIT);
}

/** Contiguous runs of added lines per file in a unified diff, noise-filtered. */
export function addedBlocks(diffText: string): { file: string; startLine: number; endLine: number; text: string }[] {
  const out: { file: string; startLine: number; endLine: number; text: string }[] = [];
  let file = "";
  let newLine = 0; // current line number on the + side
  let run: string[] = [];
  let runStart = 0;

  const flush = () => {
    if (run.length >= MIN_BLOCK_LINES && run.join("\n").trim().length >= MIN_BLOCK_CHARS) {
      out.push({ file, startLine: runStart, endLine: runStart + run.length - 1, text: run.join("\n") });
    }
    run = [];
  };

  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      flush();
      file = line.slice(4).replace(/^b\//, "").trim();
    } else if (line.startsWith("@@")) {
      flush();
      const m = line.match(/\+(\d+)/);
      newLine = m ? parseInt(m[1], 10) : 0;
    } else if (line.startsWith("+")) {
      if (run.length === 0) runStart = newLine;
      run.push(line.slice(1));
      newLine++;
    } else {
      flush();
      if (!line.startsWith("-") && !line.startsWith("\\")) newLine++;
    }
  }
  flush();
  return out;
}

function toRef(c: StoredChunk): ChunkRef {
  return {
    repo: c.repoName,
    relPath: c.relPath,
    absPath: c.absPath,
    startLine: c.startLine,
    endLine: c.endLine,
    ...(c.symbol ? { symbol: c.symbol } : {}),
  };
}

function resolveRepoIds(store: Store, names?: string[]): number[] | undefined {
  if (!names || names.length === 0) return undefined;
  const ids: number[] = [];
  for (const n of names) {
    const repo = store.getRepoByName(n) ?? store.getRepoByPath(n);
    if (repo) ids.push(repo.id);
  }
  return ids;
}
