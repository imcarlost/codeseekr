import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { EmbeddingProvider, CodeseekrConfig, Repo } from "../types.js";
import { dbPath } from "../config.js";
import { STRUCTURAL_VERSION, type Store, type EmbeddingRow } from "../storage/store.js";
import { chunkFile } from "../chunking/chunker.js";
import { walkRepo } from "./walk.js";
import { classRank } from "../search/pathClass.js";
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
}

/** Outcome of a phase-2 embedding drain (also the library API for the bench). */
export interface EmbedResult {
  embedded: number;
  fromCache: number;
  /** Chunks still pending after the run (non-zero after an aborted drain). */
  pending: number;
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

    const changed: { absPath: string; relPath: string; hash: string; mtime: number }[] = [];
    for (const f of files) {
      seen.add(f.relPath);
      const hash = hashFile(f.absPath);
      if (!hash) continue;
      const prev = known.get(f.relPath);
      // Changed = forced, content hash differs, or the file predates the
      // current structural extraction (NULL/undefined counts as below, D5).
      if (opts.force || !prev || prev.hash !== hash || (prev.structuralVersion ?? 0) < STRUCTURAL_VERSION) {
        changed.push({ absPath: f.absPath, relPath: f.relPath, hash, mtime: Math.floor(f.mtimeMs) });
      }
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
      filesTotal: changed.length,
      chunks: 0,
    });

    // ---- phase 1: structural (no model load) ------------------------------
    let totalChunks = 0;
    let totalSymbols = 0;
    let totalEdges = 0;
    let skipped = 0;
    for (let i = 0; i < changed.length; i++) {
      const file = changed[i];
      try {
        const source = readText(file.absPath);
        if (source === null) {
          skipped++;
          continue;
        }
        const { chunks, symbols, callEdges } = await chunkFile(
          file.absPath,
          file.relPath,
          source,
          this.cfg.chunking,
        );
        this.store.replaceFileChunks(repo.id, file.relPath, file.hash, file.mtime, chunks, {
          symbols,
          callEdges,
        });
        totalChunks += chunks.length;
        totalSymbols += symbols.length;
        totalEdges += callEdges.length;
      } catch {
        // A parse timeout on one file must not abort the whole run. Count it as
        // skipped; the hash is not recorded so the file is retried next run.
        skipped++;
      }
      onProgress?.({
        phase: "structure",
        repo: repoName,
        filesDone: i + 1,
        filesTotal: changed.length,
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
      filesDone: changed.length,
      filesTotal: changed.length,
      chunks: totalChunks,
      symbols: totalSymbols,
    });

    return {
      repo,
      filesScanned: files.length,
      filesChanged: changed.length,
      filesDeleted: deleted,
      chunks: totalChunks,
      skipped,
      symbols: totalSymbols,
      callEdges: totalEdges,
      chunksEmbedded: embedded.embedded,
      chunksPending: embedded.pending,
      fromCache: embedded.fromCache,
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
          `delete the index database (${dbPath(this.cfg)}) and re-run \`codeseekr index\` for each repo ` +
          `(the Python runtime and downloaded models are unaffected), ` +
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

    const drainMisses = async (flushAll: boolean): Promise<boolean> => {
      while (misses.length >= batchSize || (flushAll && misses.length > 0)) {
        const batch = misses.slice(0, batchSize);
        let vectors: number[][];
        try {
          vectors = await this.embedBatchWithRetry(batch.map((m) => m.text));
        } catch {
          // Aborted drain: leave the rest pending; the next run resumes.
          return false;
        }
        // Same rebuild remedy for the corner the meta check can't see (an
        // index whose embedding_model meta predates being recorded): a dims
        // mismatch must not surface as a raw sqlite insert error.
        if (vectors[0] && vectors[0].length !== dims) {
          throw new Error(
            `Model ${model} produces ${vectors[0].length}-dim vectors, but the index stores ${dims}-dim vectors. ` +
              `The index must be rebuilt: delete the index database (${dbPath(this.cfg)}) and re-run \`codeseekr index\` for each repo ` +
              `(the Python runtime and downloaded models are unaffected).`,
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
        return finish({ embedded: done, fromCache, pending: total - done });
      }
    }
    if (!(await drainMisses(true))) {
      return finish({ embedded: done, fromCache, pending: total - done });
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
   * Read-only — it walks and hashes but never writes. Backs `reindex --dry-run`
   * and the `doctor` staleness check.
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
    const known = this.store.getFileHashes(repo.id);
    const seen = new Set<string>();
    let changed = 0;
    for (const f of files) {
      seen.add(f.relPath);
      const hash = hashFile(f.absPath);
      if (!hash) continue;
      if (known.get(f.relPath) !== hash) changed++;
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

function hashFile(absPath: string): string | null {
  try {
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

function readText(absPath: string): string | null {
  try {
    const buf = fs.readFileSync(absPath);
    // Skip files with NUL bytes in the first 8KB — treat as binary.
    const probe = buf.subarray(0, 8192);
    if (probe.includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}
