import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { EmbeddingProvider, CodeseekrConfig, Repo } from "../types.js";
import type { Store } from "../storage/store.js";
import { chunkFile } from "../chunking/chunker.js";
import { walkRepo } from "./walk.js";
import { resolvePromptStyle, formatDocText, type PromptStyle } from "../embedding/promptStyle.js";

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
    opts: { force?: boolean; ignoreGitignore?: boolean; skipExts?: Set<string>; excludes?: string[] } = {},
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

    // Ensure the vector table exists at the right dimensionality before writes.
    const dims = await this.embedder.dimensions();
    this.store.ensureVectorTable(dims, this.embedder.model);

    // Documents must be affixed the same way queries are at search time; resolve
    // the style once for this model so every chunk is embedded consistently.
    const style = resolvePromptStyle(this.embedder.model, this.cfg.embedding.promptStyle);

    const files = walkRepo(root, { ignoreGitignore: opts.ignoreGitignore, skipExts, excludes });
    const known = this.store.getFileHashes(repo.id);
    const seen = new Set<string>();

    const changed: { absPath: string; relPath: string; hash: string; mtime: number }[] = [];
    for (const f of files) {
      seen.add(f.relPath);
      const hash = hashFile(f.absPath);
      if (!hash) continue;
      if (opts.force || known.get(f.relPath) !== hash) {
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

    let totalChunks = 0;
    let skipped = 0;
    for (let i = 0; i < changed.length; i++) {
      const file = changed[i];
      try {
        const source = readText(file.absPath);
        if (source === null) {
          skipped++;
          continue;
        }
        const chunks = await chunkFile(file.absPath, file.relPath, source, this.cfg.chunking);
        if (chunks.length === 0) {
          // Nothing chunkable: record the hash so we don't re-process every run.
          this.store.replaceFileChunks(repo.id, file.relPath, file.hash, file.mtime, [], []);
        } else {
          const embeddings = await this.embedder.embed(chunks.map((c) => embedText(c, style)));
          this.store.replaceFileChunks(repo.id, file.relPath, file.hash, file.mtime, chunks, embeddings);
          totalChunks += chunks.length;
        }
      } catch {
        // A parse timeout or embed failure on one file must not abort the whole
        // run. Count it as skipped and move on; the hash is not recorded so the
        // file will be retried on the next index pass.
        skipped++;
      }
      onProgress?.({
        phase: "embed",
        repo: repoName,
        filesDone: i + 1,
        filesTotal: changed.length,
        chunks: totalChunks,
        currentFile: file.relPath,
      });
    }

    onProgress?.({
      phase: "done",
      repo: repoName,
      filesDone: changed.length,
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

/** Prefix chunks with a lightweight header to give embeddings more signal,
 *  then affix per the model's prompt style (e.g. e5's `passage: `). */
function embedText(c: { relPath: string; symbol?: string; content: string }, style: PromptStyle): string {
  const header = c.symbol ? `${c.relPath} :: ${c.symbol}` : c.relPath;
  return formatDocText(`${header}\n${c.content}`, style);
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
