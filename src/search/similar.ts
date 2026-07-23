import fs from "node:fs";
import path from "node:path";
import type { EmbeddingProvider, CodeseekrConfig, StoredChunk } from "../types.js";
import type { Store } from "../storage/store.js";
import { resolvePromptStyle, formatQueryText } from "../embedding/promptStyle.js";

/**
 * Search by example (the moat verb): input a snippet or a file:lines range,
 * return the vector neighborhood. Answers "is there already a util for this?"
 * and "what is the iOS counterpart of this Kotlin class?" with no query text at
 * all — only embeddings bridge languages that share no tokens.
 */

export interface SimilarOptions {
  /** Max results (default 5). */
  limit?: number;
  /** Restrict to these repo names — point at ANOTHER repo to find twins. */
  repos?: string[];
  /** Minimum cosine similarity (0..1) to include (default 0.5). */
  threshold?: number;
}

/** Resolved input: the text to embed, plus its origin for self-exclusion. */
export interface SimilarInput {
  text: string;
  /** Present when the input came from an indexed file (self-exclusion). */
  source?: { repoId?: number; relPath: string; startLine: number; endLine: number };
}

/** One neighbor: the chunk plus its cosine similarity to the input. */
export interface SimilarHit extends StoredChunk {
  similarity: number;
}

const DEFAULT_LIMIT = 5;
const DEFAULT_THRESHOLD = 0.5;
/** Extra candidates fetched to survive self-exclusion + per-file dedup. */
const CANDIDATE_MULTIPLIER = 4;

export class SimilarUnavailableError extends Error {
  constructor() {
    super("similar requires embeddings — the index is keyword-only; run `codeseekr index` to finish phase 2");
  }
}

/**
 * Parse a `file[:start-end]` target into an absolute path + line range,
 * resolving relative paths against the cwd first and then each registered repo
 * root (so agents can paste repo-relative paths straight from search output).
 */
export function resolveTarget(
  store: Store,
  target: string,
  cwd: string,
): { absPath: string; repoId?: number; relPath?: string; startLine?: number; endLine?: number } {
  let filePart = target;
  let startLine: number | undefined;
  let endLine: number | undefined;
  const m = target.match(/^(.*):(\d+)(?:-(\d+))?$/);
  if (m) {
    filePart = m[1];
    startLine = parseInt(m[2], 10);
    endLine = m[3] ? parseInt(m[3], 10) : startLine;
  }

  const candidates: { absPath: string; repoId?: number; relPath?: string }[] = [];
  if (path.isAbsolute(filePart)) {
    candidates.push({ absPath: filePart });
  } else {
    candidates.push({ absPath: path.resolve(cwd, filePart) });
  }
  for (const repo of store.listRepos()) {
    candidates.push({ absPath: path.join(repo.path, filePart), repoId: repo.id, relPath: filePart });
  }
  for (const c of candidates) {
    if (fs.existsSync(c.absPath)) {
      // A cwd-resolved path may still live inside a registered repo — map it so
      // self-exclusion works.
      if (c.repoId === undefined) {
        for (const repo of store.listRepos()) {
          const rel = path.relative(repo.path, c.absPath);
          if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
            return { ...c, repoId: repo.id, relPath: rel, startLine, endLine };
          }
        }
      }
      return { ...c, startLine, endLine };
    }
  }
  throw new Error(`cannot resolve "${filePart}" — not on disk relative to the cwd or any registered repo root`);
}

/** Read the input text for a resolved target (whole file when no range). */
export function readTarget(t: { absPath: string; startLine?: number; endLine?: number }): string {
  const lines = fs.readFileSync(t.absPath, "utf8").split("\n");
  const start = t.startLine ?? 1;
  const end = Math.min(t.endLine ?? lines.length, lines.length);
  return lines.slice(start - 1, end).join("\n");
}

/** Dense-only nearest-neighbor search around the input snippet. */
export async function similarSearch(
  store: Store,
  embedder: EmbeddingProvider,
  cfg: CodeseekrConfig,
  input: SimilarInput,
  opts: SimilarOptions = {},
): Promise<SimilarHit[]> {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const repoIds = resolveRepoIds(store, opts.repos);
  if (repoIds && repoIds.length === 0) return [];

  const style = resolvePromptStyle(embedder.model, cfg.embedding.promptStyle);
  const text = formatQueryText(input.text, style, cfg.embedding.similarInstruction);
  const [vec] = await embedder.embed([text]);
  assertDimsMatch(store, vec);

  const hits = store.denseSearch(vec, limit * CANDIDATE_MULTIPLIER, repoIds);
  const chunkMap = store.getChunks(hits.map((h) => h.chunkId));

  const { maxPerFile } = cfg.search;
  const perFile = new Map<string, number>();
  const out: SimilarHit[] = [];
  for (const h of hits) {
    const chunk = chunkMap.get(h.chunkId);
    if (!chunk) continue;
    const similarity = 1 - h.distance; // sqlite-vec cosine distance
    if (similarity < threshold) break; // hits are distance-ordered
    if (isSelf(chunk, input)) continue;
    const fileKey = `${chunk.repoId} ${chunk.relPath}`;
    const n = perFile.get(fileKey) ?? 0;
    if (n >= maxPerFile) continue;
    perFile.set(fileKey, n + 1);
    out.push({ ...chunk, similarity });
    if (out.length >= limit) break;
  }
  return out;
}

/** A model swap leaves stored vectors at the old dims — fail with the remedy. */
export function assertDimsMatch(store: Store, vec: number[]): void {
  if (vec.length !== store.embeddingDims) {
    throw new Error(
      `index was embedded with a different model (${store.embeddingDims}-dim vs ${vec.length}-dim) — run \`codeseekr reset\`, then re-index`,
    );
  }
}

/** The input's own chunk(s): same file, overlapping line range. */
function isSelf(chunk: StoredChunk, input: SimilarInput): boolean {
  const s = input.source;
  if (!s) return false;
  if (s.repoId !== undefined && chunk.repoId !== s.repoId) return false;
  if (chunk.relPath !== s.relPath) return false;
  return chunk.startLine <= s.endLine && chunk.endLine >= s.startLine;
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
