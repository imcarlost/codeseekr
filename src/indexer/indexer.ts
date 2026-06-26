import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { EmbeddingProvider, CodeseekrConfig, Repo } from "../types.js";
import type { Store } from "../storage/store.js";
import { chunkFile } from "../chunking/chunker.js";
import { walkRepo } from "./walk.js";

export interface IndexProgress {
  phase: "scan" | "embed" | "done";
  repo: string;
  /** Files processed so far in the changed-set. */
  filesDone: number;
  filesTotal: number;
  chunks: number;
  currentFile?: string;
}

export interface IndexResult {
  repo: Repo;
  filesScanned: number;
  filesChanged: number;
  filesDeleted: number;
  chunks: number;
  skipped: number;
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

/**
 * Indexes repositories into the store: walks files, detects changes by content
 * hash (incremental), chunks via AST, embeds, and persists. Unchanged files are
 * skipped; files removed from disk are pruned from the index.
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
    opts: { force?: boolean; ignoreGitignore?: boolean } = {},
  ): Promise<IndexResult> {
    const root = path.resolve(repoPath);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`Not a directory: ${root}`);
    }
    const repoName = name ?? path.basename(root);
    const repo = this.store.upsertRepo(repoName, root);

    // Ensure the vector table exists at the right dimensionality before writes.
    const dims = await this.embedder.dimensions();
    this.store.ensureVectorTable(dims, this.embedder.model);

    const files = walkRepo(root, { ignoreGitignore: opts.ignoreGitignore });
    const known = this.store.getFileMeta(repo.id);
    const seen = new Set<string>();

    // Detect the changed set. Files whose mtime matches the index are assumed
    // unchanged and never hashed — the dominant cost on a re-index where little
    // moved. When mtime has shifted we hash to confirm: a touched-but-identical
    // file just gets its stored mtime refreshed (no re-embed), and genuinely new
    // files defer hashing to the single read in the pipeline below. `force`
    // bypasses the fast-path and re-processes everything.
    const changed: { absPath: string; relPath: string; hash?: string; mtime: number }[] = [];
    for (const f of files) {
      seen.add(f.relPath);
      const mtime = Math.floor(f.mtimeMs);
      const prev = known.get(f.relPath);
      if (prev && !opts.force) {
        if (prev.mtime === mtime) continue; // unchanged: skip the hash entirely
        const hash = hashFile(f.absPath);
        if (!hash) continue;
        if (hash === prev.hash) {
          // Same content, only the mtime moved (e.g. a checkout/touch). Refresh
          // the stored mtime so the fast-path stays hot next run; no re-embed.
          this.store.touchFileMtime(repo.id, f.relPath, mtime);
          continue;
        }
        changed.push({ absPath: f.absPath, relPath: f.relPath, hash, mtime });
      } else {
        // New file (or force): hash lazily from the buffer we read to chunk it.
        changed.push({ absPath: f.absPath, relPath: f.relPath, mtime });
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

    // Embed pipeline: accumulate chunks across files into full batches and keep
    // one batch embedding (a socket round-trip to the MLX worker) while the loop
    // reads and chunks the next files. This overlaps CPU-bound chunking with the
    // embedder's compute and stops starving its batch size with one-file calls.
    type Group = { file: (typeof changed)[number]; hash: string; chunks: Awaited<ReturnType<typeof chunkFile>> };
    const flushChunks = Math.max(this.cfg.embedding.batchSize * 4, 64);

    let totalChunks = 0;
    let skipped = 0;
    let filesDone = 0;
    let buffer: Group[] = [];
    let bufferChunks = 0;
    let inflight: Promise<void> | null = null;

    // Embed a whole group in one call, then split the result back per file and
    // persist. Each file's rows still land in their own transaction.
    const storeGroup = async (group: Group[]): Promise<void> => {
      const texts: string[] = [];
      for (const g of group) for (const c of g.chunks) texts.push(embedText(c));
      const embeddings = await this.embedder.embed(texts);
      let offset = 0;
      for (const g of group) {
        const emb = embeddings.slice(offset, offset + g.chunks.length);
        offset += g.chunks.length;
        this.store.replaceFileChunks(repo.id, g.file.relPath, g.hash, g.file.mtime, g.chunks, emb);
        totalChunks += g.chunks.length;
        filesDone++;
        onProgress?.({
          phase: "embed",
          repo: repoName,
          filesDone,
          filesTotal: changed.length,
          chunks: totalChunks,
          currentFile: g.file.relPath,
        });
      }
    };

    // Launch the buffered group, applying backpressure so at most one batch is
    // ever in flight (bounds memory) while still overlapping with chunking.
    const flush = async (): Promise<void> => {
      if (buffer.length === 0) return;
      if (inflight) await inflight;
      const group = buffer;
      buffer = [];
      bufferChunks = 0;
      inflight = storeGroup(group);
    };

    for (const file of changed) {
      const src = readSource(file.absPath);
      if (src === null) {
        skipped++;
        continue;
      }
      const hash = file.hash ?? src.hash;
      const chunks = await chunkFile(file.absPath, file.relPath, src.text, this.cfg.chunking);
      if (chunks.length === 0) {
        // Nothing chunkable: record the hash so we don't re-process every run.
        this.store.replaceFileChunks(repo.id, file.relPath, hash, file.mtime, [], []);
        filesDone++;
        onProgress?.({
          phase: "embed",
          repo: repoName,
          filesDone,
          filesTotal: changed.length,
          chunks: totalChunks,
          currentFile: file.relPath,
        });
        continue;
      }
      buffer.push({ file, hash, chunks });
      bufferChunks += chunks.length;
      if (bufferChunks >= flushChunks) await flush();
    }
    await flush();
    if (inflight) await inflight;

    onProgress?.({
      phase: "done",
      repo: repoName,
      filesDone,
      filesTotal: changed.length,
      chunks: totalChunks,
    });

    return {
      repo,
      filesScanned: files.length,
      filesChanged: changed.length,
      filesDeleted: deleted,
      chunks: totalChunks,
      skipped,
    };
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
    const files = walkRepo(root);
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

/** Prefix chunks with a lightweight header to give embeddings more signal. */
function embedText(c: { relPath: string; symbol?: string; content: string }): string {
  const header = c.symbol ? `${c.relPath} :: ${c.symbol}` : c.relPath;
  return `${header}\n${c.content}`;
}

function hashFile(absPath: string): string | null {
  try {
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

/**
 * Read a file once, returning both its decoded text and content hash so the
 * pipeline never reads (or hashes) the same file twice. Returns null for
 * unreadable or binary files (NUL byte in the first 8KB).
 */
function readSource(absPath: string): { text: string; hash: string } | null {
  try {
    const buf = fs.readFileSync(absPath);
    const probe = buf.subarray(0, 8192);
    if (probe.includes(0)) return null;
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    return { text: buf.toString("utf8"), hash };
  } catch {
    return null;
  }
}
