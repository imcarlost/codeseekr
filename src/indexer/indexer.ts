import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { EmbeddingProvider, CodeseekrConfig, Repo } from "../types.js";
import { STRUCTURAL_VERSION, type Store, type EmbeddingRow, type FileState } from "../storage/store.js";
import { chunkFile } from "../chunking/chunker.js";
import { walkRepo } from "./walk.js";
import { classRank } from "../search/pathClass.js";
import { normalizeToken } from "../search/normalize.js";
import { resolvePromptStyle, formatDocText, type PromptStyle } from "../embedding/promptStyle.js";

export interface IndexProgress {
  /**
   * scan: walking + hashing · structure: phase 1 (parse/chunk, no model) ·
   * embed: phase 2 (chunk-based progress) · done.
   */
  phase: "scan" | "structure" | "embed" | "done";
  repo: string;
  /** Files processed so far in the changed-set (structure phase). */
  filesDone: number;
  filesTotal: number;
  chunks: number;
  /** Symbols extracted so far (structure phase). */
  symbols?: number;
  /** Chunk-based progress for the embed phase. */
  chunksDone?: number;
  chunksTotal?: number;
  currentFile?: string;
}

export interface IndexResult {
  repo: Repo;
  filesScanned: number;
  filesChanged: number;
  filesDeleted: number;
  chunks: number;
  skipped: number;
  /** Structural rows written during phase 1. */
  symbols: number;
  callEdges: number;
  /** Phase-2 outcome: chunks embedded this run (incl. cache hits) and still pending. */
  chunksEmbedded: number;
  chunksPending: number;
  /** How many of chunksEmbedded came from the embed cache (no model call). */
  fromCache: number;
  /** Why phase 2 stopped early, when it did. Absent on a complete drain. */
  embedError?: string;
}

/** Outcome of a phase-2 embedding drain (also the library API for the bench). */
export interface EmbedResult {
  embedded: number;
  fromCache: number;
  /** Chunks still pending after the run (non-zero after an aborted drain). */
  pending: number;
  /**
   * The failure that aborted the drain, if one did. An aborted drain is not an
   * exception (the run keeps everything it embedded, and the next run resumes),
   * so without this the abort is indistinguishable from an ordinary partial
   * pass — which is exactly how a batch that could never succeed stayed
   * invisible through repeated full-repo runs.
   */
  error?: string;
}

/** Outcome of a read-only drift check (no embedding). */
export interface DriftResult {
  repo: Repo;
  /** Files currently on disk under the repo. */
  scanned: number;
  /** Files new or whose content hash differs from the index. */
  changed: number;
  /** Files in the index but no longer on disk. */
  deleted: number;
}

export type ProgressFn = (p: IndexProgress) => void;

/** How many pending chunk bodies to hydrate per phase-2 window. */
const EMBED_WINDOW = 512;

/**
 * Racily-clean guard (git-style): a file whose (mtime, size) match the stored
 * row is trusted as unchanged without reading it — unless its mtime is within
 * this window of the row's indexed_at, where a write landing in the same mtime
 * granule as the index pass could be invisible to stat. Such files are hashed
 * once more; updateFileStat then bumps indexed_at so they age out of the
 * window and fast-path from the next run.
 */
const RACY_MTIME_MS = 2000;

/**
 * Indexes repositories into the store in two phases:
 *
 *  - Phase 1 (structural, no model load): walk, hash, parse, chunk; write
 *    chunks + FTS + symbols + call_edges. The repo is BM25-searchable and
 *    structurally queryable the moment this ends.
 *  - Phase 2 (embedding): drain the derived pending set (chunks absent from
 *    vec_chunks, D1) in cross-file batches, consulting the embed cache first
 *    (D7). Resumable: Ctrl-C loses at most one batch, and the next run
 *    recomputes pending from scratch.
 *
 * Unchanged files are skipped; files removed from disk are pruned.
 */
export class Indexer {
  constructor(
    private readonly store: Store,
    private readonly embedder: EmbeddingProvider,
    private readonly cfg: CodeseekrConfig,
  ) {}

  /** Index (or re-index) a repository rooted at `repoPath`. */
  async indexRepo(
    repoPath: string,
    name?: string,
    onProgress?: ProgressFn,
    opts: {
      force?: boolean;
      ignoreGitignore?: boolean;
      skipExts?: Set<string>;
      excludes?: string[];
      /** false = phase 1 only (structural), leaving all chunks pending. */
      embed?: boolean;
      /** Skip cache lookups in phase 2 (fresh embeds repair suspect entries). */
      noCache?: boolean;
    } = {},
  ): Promise<IndexResult> {
    const root = path.resolve(repoPath);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`Not a directory: ${root}`);
    }
    const repoName = name ?? path.basename(root);
    const repo = this.store.upsertRepo(repoName, root);

    // Effective filters: an explicitly passed flag replaces what's stored;
    // otherwise inherit the repo's persisted settings so re-runs don't forget.
    const skipExts = opts.skipExts ?? (repo.skipExts ? new Set(repo.skipExts) : undefined);
    const excludes = opts.excludes ?? repo.excludes;
    this.store.setRepoSettings(repo.id, {
      skipExts: skipExts ? [...skipExts] : undefined,
      excludes,
    });
    // Reflect the effective settings on the returned repo (e.g. for a later
    // checkRepo on the same object after a first-time index).
    repo.skipExts = skipExts ? [...skipExts] : undefined;
    repo.excludes = excludes;

    // D7: seed the embed cache from existing vec rows BEFORE any structural
    // write — the re-parse below deletes vec rows via replaceFileChunks, so
    // seeding later would find nothing to copy. Pure SQLite + hashing.
    // Disabling the cache in config opts out (and accepts re-embeds on
    // structural upgrades — that trade is the user's).
    if (this.cfg.embedding.cache.enabled) this.seedCache();

    const files = walkRepo(root, { ignoreGitignore: opts.ignoreGitignore, skipExts, excludes });
    const known = this.store.getFileState(repo.id);
    const seen = new Set<string>();

    // Candidates = files that fail the (mtime, size) stat fast path. Hashing
    // is deferred to phase 1 so each candidate is read exactly once — the hash
    // and the chunk text come from the same buffer. Stat-clean files are never
    // read at all, which keeps a no-op reindex proportional to the changed
    // set, not the repo size.
    const candidates: { absPath: string; relPath: string; mtime: number; size: number }[] = [];
    for (const f of files) {
      seen.add(f.relPath);
      const mtime = Math.floor(f.mtimeMs);
      const prev = known.get(f.relPath);
      // The fast path additionally requires the current structural version —
      // a stat-clean file still re-parses across a structural upgrade (D5).
      if (
        !opts.force &&
        prev &&
        (prev.structuralVersion ?? 0) >= STRUCTURAL_VERSION &&
        statClean(prev, mtime, f.size)
      ) {
        continue;
      }
      candidates.push({ absPath: f.absPath, relPath: f.relPath, mtime, size: f.size });
    }

    // Prune files that disappeared from disk.
    let deleted = 0;
    for (const relPath of known.keys()) {
      if (!seen.has(relPath)) {
        this.store.deleteFile(repo.id, relPath);
        deleted++;
      }
    }

    onProgress?.({
      phase: "scan",
      repo: repoName,
      filesDone: 0,
      filesTotal: candidates.length,
      chunks: 0,
    });

    // ---- phase 1: structural (no model load) ------------------------------
    let filesChanged = 0;
    let totalChunks = 0;
    let totalSymbols = 0;
    let totalEdges = 0;
    let skipped = 0;
    for (let i = 0; i < candidates.length; i++) {
      const file = candidates[i];
      try {
        const buf = readBytes(file.absPath);
        if (buf === null) {
          skipped++;
        } else {
          const hash = sha256Buf(buf);
          const prev = known.get(file.relPath);
          if (
            !opts.force &&
            prev &&
            prev.hash === hash &&
            (prev.structuralVersion ?? 0) >= STRUCTURAL_VERSION
          ) {
            // Touched but identical (or a pre-`size` row): refresh the stat
            // columns so the next run takes the fast path without a read.
            this.store.updateFileStat(repo.id, file.relPath, file.mtime, file.size);
          } else {
            const source = decodeText(buf);
            if (source === null) {
              skipped++; // binary (NUL bytes in the probe window)
            } else {
              const { chunks, symbols, callEdges, contractEdges } = await chunkFile(
                file.absPath,
                file.relPath,
                source,
                this.cfg.chunking,
              );
              this.store.replaceFileChunks(repo.id, file.relPath, hash, file.mtime, chunks, {
                symbols,
                callEdges,
                contractEdges: contractEdges?.map((e) => ({
                  line: e.line,
                  kind: e.kind,
                  direction: e.direction,
                  rawToken: e.token,
                  normalizedToken: normalizeToken(e.kind, e.token),
                  confidence: e.confidence,
                })),
                size: file.size,
              });
              filesChanged++;
              totalChunks += chunks.length;
              totalSymbols += symbols.length;
              totalEdges += callEdges.length;
            }
          }
        }
      } catch {
        // A parse timeout on one file must not abort the whole run. Count it as
        // skipped; the hash is not recorded so the file is retried next run.
        skipped++;
      }
      onProgress?.({
        phase: "structure",
        repo: repoName,
        filesDone: i + 1,
        filesTotal: candidates.length,
        chunks: totalChunks,
        symbols: totalSymbols,
        currentFile: file.relPath,
      });
    }

    // ---- phase 2: embed pending (cache-first, resumable) ------------------
    let embedded: EmbedResult = { embedded: 0, fromCache: 0, pending: this.store.pendingCount(repo.id) };
    if (opts.embed !== false && embedded.pending > 0) {
      embedded = await this.embedPending({ repoId: repo.id, repoName, noCache: opts.noCache, onProgress });
    }

    onProgress?.({
      phase: "done",
      repo: repoName,
      filesDone: candidates.length,
      filesTotal: candidates.length,
      chunks: totalChunks,
      symbols: totalSymbols,
    });

    return {
      repo,
      filesScanned: files.length,
      filesChanged,
      filesDeleted: deleted,
      chunks: totalChunks,
      skipped,
      symbols: totalSymbols,
      callEdges: totalEdges,
      chunksEmbedded: embedded.embedded,
      chunksPending: embedded.pending,
      fromCache: embedded.fromCache,
      ...(embedded.error ? { embedError: embedded.error } : {}),
    };
  }

  /**
   * Phase 2: embed every pending chunk (optionally scoped to a repo), cache
   * first. Pending is drained in priority order (src before tests before
   * docs, then by path) so the highest-signal chunks become dense-searchable
   * first; resume keeps that order automatically since pending is recomputed
   * each run. Batches across files at cfg.embedding.batchSize. A failed batch
   * is retried once, then the drain aborts reporting the remaining pending
   * count — the next run recomputes pending and resumes. Public so
   * `codeseekr index` after a structural-only run, and the bench, can drive
   * it directly. `noCache` skips cache lookups (fresh embeds overwrite any
   * suspect entries) — the escape hatch for corrupt vectors.
   */
  async embedPending(
    opts: { repoId?: number; repoName?: string; noCache?: boolean; onProgress?: ProgressFn } = {},
  ): Promise<EmbedResult> {
    const { repoId, onProgress } = opts;
    const repoName = opts.repoName ?? "index";
    const model = this.embedder.model;

    // Fail fast on a model swap against an already-embedded store: stored
    // vectors carry the old model's dimensionality and affixes, so continuing
    // would crash on insert (different dims) or silently mix incompatible
    // vector spaces (same dims). Surface the remedy instead of a raw sqlite
    // "Dimension mismatch" error.
    const storedModel = this.store.getMeta("embedding_model");
    if (storedModel && storedModel !== model && this.store.hasVectors) {
      throw new Error(
        `Index was embedded with ${storedModel}, but the current model is ${model}. ` +
          `Vectors from different models are incompatible, so the index must be rebuilt: ` +
          `run \`codeseekr reset\` to erase it (the Python runtime and downloaded models are kept), ` +
          `then re-run \`codeseekr index\` for each project; ` +
          `or pass --model ${storedModel} to keep using the existing index.`,
      );
    }

    const cacheCfg = this.cfg.embedding.cache;
    const lookupCache = cacheCfg.enabled && !opts.noCache;
    if (cacheCfg.enabled) this.seedCache();

    // Prioritized backfill: sort pending by (class, path). The JS sort is
    // deliberate — the test regex is not expressible in SQLite.
    const refs = this.store.pendingChunkRefs(repoId);
    refs.sort((a, b) => classRank(a.relPath) - classRank(b.relPath) || (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    const pendingIds = refs.map((r) => r.id);
    if (pendingIds.length === 0) return { embedded: 0, fromCache: 0, pending: 0 };

    /** Prune on the way out of every exit path, so limits always apply. */
    const finish = (result: EmbedResult): EmbedResult => {
      if (cacheCfg.enabled) {
        this.store.pruneEmbedCache({ maxAgeDays: cacheCfg.maxAgeDays, maxBytes: cacheCfg.maxBytes });
      }
      // Cheap no-op once a sample exists for the current model; (re)draws it
      // the first time this model has vectors, or after a model swap.
      this.store.ensureVectorSample();
      return result;
    };

    // Vector-table setup, deferring model load when the dims are already known
    // (meta from a previous run, or any cache row for the configured model).
    const knownDims = this.store.getMeta("embedding_dims");
    const dims = knownDims
      ? Number(knownDims)
      : this.store.cacheDimsFor(model) ?? (await this.embedder.dimensions());
    this.store.ensureVectorTable(dims, model);

    const style = resolvePromptStyle(model, this.cfg.embedding.promptStyle);
    const batchSize = this.cfg.embedding.batchSize;
    const total = pendingIds.length;
    let done = 0;
    let fromCache = 0;

    const progress = (currentFile?: string) =>
      onProgress?.({
        phase: "embed",
        repo: repoName,
        filesDone: 0,
        filesTotal: 0,
        chunks: total,
        chunksDone: done,
        chunksTotal: total,
        currentFile,
      });
    progress();

    // Misses accumulate across windows so they re-pack into FULL batches
    // regardless of cache-hit interleaving.
    type Miss = { chunkId: number; repoId: number; relPath: string; text: string; hash: string };
    let misses: Miss[] = [];
    /** Set by drainMisses when a batch fails; names the file it died on. */
    let abortError: string | undefined;

    const drainMisses = async (flushAll: boolean): Promise<boolean> => {
      while (misses.length >= batchSize || (flushAll && misses.length > 0)) {
        const batch = misses.slice(0, batchSize);
        let vectors: number[][];
        try {
          vectors = await this.embedBatchWithRetry(batch.map((m) => m.text));
        } catch (err) {
          // Aborted drain: leave the rest pending; the next run resumes. Record
          // why, and which files were in the batch — a batch that fails
          // deterministically will fail again next run, so the caller needs
          // enough to act on rather than just a pending count that never drops.
          const files = [...new Set(batch.map((m) => m.relPath))];
          const shown = files.slice(0, 3).join(", ");
          abortError =
            `embedding stopped: ${(err as Error).message} ` +
            `(batch of ${batch.length} from ${shown}${files.length > 3 ? `, +${files.length - 3} more` : ""})`;
          return false;
        }
        // Same rebuild remedy for the corner the meta check can't see (an
        // index whose embedding_model meta predates being recorded): a dims
        // mismatch must not surface as a raw sqlite insert error.
        if (vectors[0] && vectors[0].length !== dims) {
          throw new Error(
            `Model ${model} produces ${vectors[0].length}-dim vectors, but the index stores ${dims}-dim vectors. ` +
              `The index must be rebuilt: run \`codeseekr reset\` to erase it, ` +
              `then re-run \`codeseekr index\` for each project.`,
          );
        }
        const rows: EmbeddingRow[] = [];
        const cacheRows: { hash: string; dims: number; embedding: Buffer }[] = [];
        for (let i = 0; i < batch.length; i++) {
          const blob = Buffer.from(new Float32Array(vectors[i]).buffer);
          rows.push({ chunkId: batch[i].chunkId, repoId: batch[i].repoId, embedding: blob });
          cacheRows.push({ hash: batch[i].hash, dims, embedding: blob });
        }
        this.store.insertEmbeddings(rows);
        // Fresh embeds always populate the cache (unless disabled outright);
        // under --no-cache they REPLACE existing rows, repairing corruption.
        if (cacheCfg.enabled) {
          this.store.putCachedEmbeddings(model, cacheRows, { replace: opts.noCache });
        }
        done += batch.length;
        misses = misses.slice(batchSize);
        progress(batch[batch.length - 1].relPath);
      }
      return true;
    };

    for (let i = 0; i < pendingIds.length; i += EMBED_WINDOW) {
      const slice = pendingIds.slice(i, i + EMBED_WINDOW);
      // Re-impose the priority order — SQL IN returns rows in table order.
      const byId = new Map(this.store.getPendingChunks(slice).map((c) => [c.id, c]));
      const window = slice.map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
      const texts = window.map((c) => embedText(c, style));
      const hashes = texts.map(sha256);
      const cached = lookupCache ? this.store.getCachedEmbeddings(model, hashes) : new Map<string, Buffer>();

      const hitRows: EmbeddingRow[] = [];
      for (let j = 0; j < window.length; j++) {
        const blob = cached.get(hashes[j]);
        if (blob) {
          hitRows.push({ chunkId: window[j].id, repoId: window[j].repoId, embedding: blob });
        } else {
          misses.push({
            chunkId: window[j].id,
            repoId: window[j].repoId,
            relPath: window[j].relPath,
            text: texts[j],
            hash: hashes[j],
          });
        }
      }
      if (hitRows.length) {
        // Cache hits are inserted verbatim (zero decode/re-encode).
        this.store.insertEmbeddings(hitRows);
        fromCache += hitRows.length;
        done += hitRows.length;
        progress(window[window.length - 1]?.relPath);
      }
      if (!(await drainMisses(false))) {
        return finish({ embedded: done, fromCache, pending: total - done, error: abortError });
      }
    }
    if (!(await drainMisses(true))) {
      return finish({ embedded: done, fromCache, pending: total - done, error: abortError });
    }
    return finish({ embedded: done, fromCache, pending: 0 });
  }

  /** Embed one batch, retrying once before giving up. */
  private async embedBatchWithRetry(texts: string[]): Promise<number[][]> {
    try {
      return await this.embedder.embed(texts);
    } catch {
      return await this.embedder.embed(texts);
    }
  }

  /** Idempotent D7 seeding (meta-flag-guarded inside the store). */
  private seedCache(): void {
    const style = resolvePromptStyle(this.embedder.model, this.cfg.embedding.promptStyle);
    this.store.seedEmbedCacheFrom(
      this.embedder.model,
      (relPath, symbol, content) => embedText({ relPath, symbol, content }, style),
      sha256,
    );
  }

  /**
   * Compute index drift for an already-registered repo without embedding:
   * how many files are new or changed, and how many were deleted from disk.
   * Read-only — it walks, trusts stat-clean files, and hashes only the rest;
   * it never writes. Backs `reindex --dry-run` and the `doctor` staleness
   * check.
   */
  checkRepo(repo: Repo): DriftResult {
    const root = path.resolve(repo.path);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`Not a directory: ${root}`);
    }
    // Mirror indexRepo's filters so drift counts match what indexing would do.
    const files = walkRepo(root, {
      skipExts: repo.skipExts ? new Set(repo.skipExts) : undefined,
      excludes: repo.excludes,
    });
    const known = this.store.getFileState(repo.id);
    const seen = new Set<string>();
    let changed = 0;
    for (const f of files) {
      seen.add(f.relPath);
      const prev = known.get(f.relPath);
      // Same stat fast path as indexRepo (content drift only — a pending
      // structural upgrade is not staleness). Read-only, so pre-`size` rows
      // keep hashing here until an index run backfills them.
      if (statClean(prev, Math.floor(f.mtimeMs), f.size)) continue;
      const hash = hashFile(f.absPath);
      if (!hash) continue;
      if (prev?.hash !== hash) changed++;
    }
    let deleted = 0;
    for (const relPath of known.keys()) if (!seen.has(relPath)) deleted++;
    return { repo, scanned: files.length, changed, deleted };
  }
}

/**
 * Prefix chunks with a lightweight header to give embeddings more signal, then
 * affix per the model's prompt style (e.g. e5's `passage: `). Shared between
 * phase 2 and the D7 cache seeding — the cache key is sha256 of exactly this
 * string, so any change here is automatically a mass cache miss (correct, if
 * expensive), never corruption.
 */
export function embedText(
  c: { relPath: string; symbol?: string; content: string },
  style: PromptStyle,
): string {
  const header = c.symbol ? `${c.relPath} :: ${c.symbol}` : c.relPath;
  return formatDocText(`${header}\n${c.content}`, style);
}

/** sha256 hex of a string (embed-cache key). */
export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

/**
 * Whether a walked file can be trusted as unchanged from stat alone: the
 * stored (mtime, size) both match (a NULL size — pre-upgrade row — never
 * matches) and the mtime is old enough relative to the row's indexed_at to be
 * outside the racily-clean window. The content hash stays the source of truth
 * whenever this returns false.
 */
function statClean(prev: FileState | undefined, mtime: number, size: number): boolean {
  return (
    prev !== undefined &&
    prev.size !== null &&
    prev.mtime === mtime &&
    prev.size === size &&
    prev.indexedAt - mtime >= RACY_MTIME_MS
  );
}

function hashFile(absPath: string): string | null {
  const buf = readBytes(absPath);
  return buf === null ? null : sha256Buf(buf);
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function readBytes(absPath: string): Buffer | null {
  try {
    return fs.readFileSync(absPath);
  } catch {
    return null;
  }
}

/** Decode a buffer as utf8, or null when it looks binary (NUL in the first 8KB). */
function decodeText(buf: Buffer): string | null {
  const probe = buf.subarray(0, 8192);
  if (probe.includes(0)) return null;
  return buf.toString("utf8");
}
