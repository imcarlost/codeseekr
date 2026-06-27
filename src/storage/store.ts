import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import type { Chunk, Repo, StoredChunk } from "../types.js";

/** Serialize a vector to the float32 BLOB layout sqlite-vec expects. */
function vecToBlob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer);
}

export interface DenseHit {
  chunkId: number;
  distance: number;
}
export interface SparseHit {
  chunkId: number;
  /** Raw bm25() score (more negative = better match). */
  score: number;
}

/**
 * Persistence for Codeseekr: repos, files (for incremental indexing),
 * code chunks, a vec0 dense-vector index, and an FTS5 BM25 index.
 */
export class Store {
  readonly db: Database.Database;
  private vectorReady = false;
  private dims = 0;

  constructor(dbFile: string) {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new Database(dbFile);
    sqliteVec.load(this.db);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("synchronous = NORMAL");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS repos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL UNIQUE,
        added_at INTEGER NOT NULL,
        skip_exts TEXT,
        excludes TEXT
      );
      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        hash TEXT NOT NULL,
        mtime INTEGER NOT NULL,
        indexed_at INTEGER NOT NULL,
        UNIQUE (repo_id, rel_path)
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        language TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        symbol TEXT,
        kind TEXT NOT NULL,
        content TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_repo ON chunks(repo_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
        content,
        symbol,
        tokenize = 'unicode61'
      );
    `);

    // Migrate repos created before per-repo index settings existed: `CREATE
    // TABLE IF NOT EXISTS` never alters an existing table, so add the columns
    // here if they're missing.
    const repoCols = new Set(
      (this.db.prepare("PRAGMA table_info(repos)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!repoCols.has("skip_exts")) this.db.exec("ALTER TABLE repos ADD COLUMN skip_exts TEXT");
    if (!repoCols.has("excludes")) this.db.exec("ALTER TABLE repos ADD COLUMN excludes TEXT");

    const storedDims = this.getMeta("embedding_dims");
    if (storedDims) {
      this.dims = Number(storedDims);
      this.ensureVectorTable(this.dims);
    }
  }

  // ---- meta ---------------------------------------------------------------

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  /**
   * Create the dense-vector table for a given dimensionality (idempotent).
   * Records the embedding model + dims so we can detect mismatches later.
   */
  ensureVectorTable(dims: number, model?: string): void {
    if (this.vectorReady && this.dims === dims) return;
    const existing = this.getMeta("embedding_dims");
    if (existing && Number(existing) !== dims) {
      throw new Error(
        `Index was built with ${existing}-dim embeddings (model ${this.getMeta(
          "embedding_model",
        )}). Current model produces ${dims}-dim vectors. Delete the data dir (.codeseekr) and re-index to rebuild.`,
      );
    }
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
        chunk_id INTEGER PRIMARY KEY,
        repo_id INTEGER PARTITION KEY,
        embedding FLOAT[${dims}] distance_metric=cosine
      );
    `);
    this.dims = dims;
    this.vectorReady = true;
    this.setMeta("embedding_dims", String(dims));
    if (model) this.setMeta("embedding_model", model);
  }

  // ---- repos --------------------------------------------------------------

  upsertRepo(name: string, repoPath: string): Repo {
    const existing = this.getRepoByPath(repoPath);
    if (existing) return existing;
    const addedAt = Date.now();
    const info = this.db
      .prepare("INSERT INTO repos(name, path, added_at) VALUES(?, ?, ?)")
      .run(name, repoPath, addedAt);
    return { id: Number(info.lastInsertRowid), name, path: repoPath, addedAt };
  }

  getRepoByPath(repoPath: string): Repo | undefined {
    return this.mapRepo(
      this.db.prepare("SELECT * FROM repos WHERE path = ?").get(repoPath),
    );
  }

  getRepoByName(name: string): Repo | undefined {
    return this.mapRepo(this.db.prepare("SELECT * FROM repos WHERE name = ?").get(name));
  }

  listRepos(): Repo[] {
    return (this.db.prepare("SELECT * FROM repos ORDER BY name").all() as any[]).map((r) =>
      this.mapRepo(r)!,
    );
  }

  /**
   * Persist a repo's index-filter settings so future `index`/`reindex`/drift
   * runs reuse them without the flags being repeated. Empty/undefined clears the
   * stored value (stored as NULL).
   */
  setRepoSettings(id: number, settings: { skipExts?: string[]; excludes?: string[] }): void {
    const enc = (v?: string[]) => (v && v.length ? JSON.stringify(v) : null);
    this.db
      .prepare("UPDATE repos SET skip_exts = ?, excludes = ? WHERE id = ?")
      .run(enc(settings.skipExts), enc(settings.excludes), id);
  }

  removeRepo(id: number): void {
    // vec0 has no FK cascade; clear its rows explicitly first.
    if (this.vectorReady) this.db.prepare("DELETE FROM vec_chunks WHERE repo_id = ?").run(BigInt(id));
    const ftsDelete = this.db.prepare("DELETE FROM fts_chunks WHERE rowid = ?");
    const ids = this.db.prepare("SELECT id FROM chunks WHERE repo_id = ?").all(id) as {
      id: number;
    }[];
    const tx = this.db.transaction(() => {
      for (const { id: cid } of ids) ftsDelete.run(cid);
      this.db.prepare("DELETE FROM repos WHERE id = ?").run(id);
    });
    tx();
  }

  private mapRepo(row: any): Repo | undefined {
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      addedAt: row.added_at,
      skipExts: parseJsonArray(row.skip_exts),
      excludes: parseJsonArray(row.excludes),
    };
  }

  // ---- incremental file tracking -----------------------------------------

  /** Map of relPath -> hash for every file currently indexed in a repo. */
  getFileHashes(repoId: number): Map<string, string> {
    const rows = this.db
      .prepare("SELECT rel_path, hash FROM files WHERE repo_id = ?")
      .all(repoId) as { rel_path: string; hash: string }[];
    return new Map(rows.map((r) => [r.rel_path, r.hash]));
  }

  /**
   * Replace all chunks for one file: delete old chunk/vec/fts rows, then insert
   * the freshly chunked + embedded set. Runs in a single transaction.
   */
  replaceFileChunks(
    repoId: number,
    relPath: string,
    hash: string,
    mtime: number,
    chunks: Chunk[],
    embeddings: number[][],
  ): void {
    if (chunks.length !== embeddings.length) {
      throw new Error("chunk/embedding count mismatch");
    }
    const tx = this.db.transaction(() => {
      this.deleteFileRows(repoId, relPath);
      const fileInfo = this.db
        .prepare(
          `INSERT INTO files(repo_id, rel_path, hash, mtime, indexed_at)
           VALUES(?, ?, ?, ?, ?)`,
        )
        .run(repoId, relPath, hash, mtime, Date.now());
      const fileId = Number(fileInfo.lastInsertRowid);

      const insChunk = this.db.prepare(
        `INSERT INTO chunks(repo_id, file_id, rel_path, language, start_line, end_line, symbol, kind, content)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insVec = this.db.prepare(
        "INSERT INTO vec_chunks(chunk_id, repo_id, embedding) VALUES(?, ?, ?)",
      );
      const insFts = this.db.prepare(
        "INSERT INTO fts_chunks(rowid, content, symbol) VALUES(?, ?, ?)",
      );

      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        const info = insChunk.run(
          repoId,
          fileId,
          c.relPath,
          c.language,
          c.startLine,
          c.endLine,
          c.symbol ?? null,
          c.kind,
          c.content,
        );
        const chunkId = Number(info.lastInsertRowid);
        // vec0 requires INTEGER-typed values for PK/partition keys; better-sqlite3
        // binds plain JS numbers as doubles, so pass BigInt to bind as int64.
        insVec.run(BigInt(chunkId), BigInt(repoId), vecToBlob(embeddings[i]));
        insFts.run(chunkId, c.content, c.symbol ?? "");
      }
    });
    tx();
  }

  /** Remove a file and its chunks (e.g. when deleted from disk). */
  deleteFile(repoId: number, relPath: string): void {
    const tx = this.db.transaction(() => this.deleteFileRows(repoId, relPath));
    tx();
  }

  private deleteFileRows(repoId: number, relPath: string): void {
    const ids = this.db
      .prepare("SELECT id FROM chunks WHERE repo_id = ? AND rel_path = ?")
      .all(repoId, relPath) as { id: number }[];
    const delVec = this.vectorReady
      ? this.db.prepare("DELETE FROM vec_chunks WHERE chunk_id = ?")
      : null;
    const delFts = this.db.prepare("DELETE FROM fts_chunks WHERE rowid = ?");
    for (const { id } of ids) {
      delVec?.run(BigInt(id));
      delFts.run(id);
    }
    this.db.prepare("DELETE FROM files WHERE repo_id = ? AND rel_path = ?").run(repoId, relPath);
  }

  // ---- retrieval ----------------------------------------------------------

  /** K nearest dense neighbors, optionally restricted to a set of repos. */
  denseSearch(queryVec: number[], k: number, repoIds?: number[]): DenseHit[] {
    if (!this.vectorReady) return [];
    const blob = vecToBlob(queryVec);
    if (!repoIds || repoIds.length === 0) {
      const rows = this.db
        .prepare(
          `SELECT chunk_id AS chunkId, distance FROM vec_chunks
           WHERE embedding MATCH ? ORDER BY distance LIMIT ?`,
        )
        .all(blob, k) as DenseHit[];
      return rows;
    }
    // Partition-key equality is the supported filter form; query per repo and merge.
    const stmt = this.db.prepare(
      `SELECT chunk_id AS chunkId, distance FROM vec_chunks
       WHERE embedding MATCH ? AND repo_id = ? ORDER BY distance LIMIT ?`,
    );
    const merged: DenseHit[] = [];
    for (const rid of repoIds) merged.push(...(stmt.all(blob, BigInt(rid), k) as DenseHit[]));
    merged.sort((a, b) => a.distance - b.distance);
    return merged.slice(0, k);
  }

  /** BM25 sparse search over content + symbol, optionally repo-restricted. */
  bm25Search(query: string, k: number, repoIds?: number[]): SparseHit[] {
    const match = toFtsQuery(query);
    if (!match) return [];
    try {
      if (!repoIds || repoIds.length === 0) {
        return this.db
          .prepare(
            `SELECT rowid AS chunkId, bm25(fts_chunks) AS score
             FROM fts_chunks WHERE fts_chunks MATCH ?
             ORDER BY score LIMIT ?`,
          )
          .all(match, k) as SparseHit[];
      }
      const placeholders = repoIds.map(() => "?").join(",");
      return this.db
        .prepare(
          `SELECT f.rowid AS chunkId, bm25(fts_chunks) AS score
           FROM fts_chunks f JOIN chunks c ON c.id = f.rowid
           WHERE fts_chunks MATCH ? AND c.repo_id IN (${placeholders})
           ORDER BY score LIMIT ?`,
        )
        .all(match, ...repoIds, k) as SparseHit[];
    } catch {
      // Malformed FTS expression after sanitization — treat as no sparse hits.
      return [];
    }
  }

  getChunks(ids: number[]): Map<number, StoredChunk> {
    const out = new Map<number, StoredChunk>();
    if (ids.length === 0) return out;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM chunks c
         JOIN repos r ON r.id = c.repo_id
         WHERE c.id IN (${placeholders})`,
      )
      .all(...ids) as any[];
    for (const row of rows) {
      out.set(row.id, this.rowToStoredChunk(row));
    }
    return out;
  }

  /** List all chunks for a single file, ordered by start line. */
  getFileChunks(repoId: number, relPath: string): StoredChunk[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM chunks c
         JOIN repos r ON r.id = c.repo_id
         WHERE c.repo_id = ? AND c.rel_path = ?
         ORDER BY c.start_line`,
      )
      .all(repoId, relPath) as any[];
    return rows.map((row) => this.rowToStoredChunk(row));
  }

  private rowToStoredChunk(row: any): StoredChunk {
    return {
      id: row.id,
      repoId: row.repo_id,
      repoName: row.repo_name,
      relPath: row.rel_path,
      absPath: path.join(row.repo_path, row.rel_path),
      language: row.language,
      startLine: row.start_line,
      endLine: row.end_line,
      symbol: row.symbol ?? undefined,
      kind: row.kind,
      content: row.content,
    };
  }

  stats(): { repos: number; files: number; chunks: number; model?: string; dims?: number } {
    const count = (t: string) =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    return {
      repos: count("repos"),
      files: count("files"),
      chunks: count("chunks"),
      model: this.getMeta("embedding_model"),
      dims: this.dims || undefined,
    };
  }

  /** Per-repo inventory: file count, chunk count, and last-indexed timestamp. */
  repoStats(): { id: number; name: string; path: string; files: number; chunks: number; lastIndexedAt: number | null }[] {
    const fileAgg = new Map<number, { files: number; last: number | null }>();
    for (const r of this.db
      .prepare("SELECT repo_id, COUNT(*) AS n, MAX(indexed_at) AS last FROM files GROUP BY repo_id")
      .all() as { repo_id: number; n: number; last: number | null }[]) {
      fileAgg.set(r.repo_id, { files: r.n, last: r.last });
    }
    const chunkAgg = new Map<number, number>();
    for (const r of this.db
      .prepare("SELECT repo_id, COUNT(*) AS n FROM chunks GROUP BY repo_id")
      .all() as { repo_id: number; n: number }[]) {
      chunkAgg.set(r.repo_id, r.n);
    }
    return this.listRepos().map((repo) => ({
      id: repo.id,
      name: repo.name,
      path: repo.path,
      files: fileAgg.get(repo.id)?.files ?? 0,
      chunks: chunkAgg.get(repo.id) ?? 0,
      lastIndexedAt: fileAgg.get(repo.id)?.last ?? null,
    }));
  }

  vacuum(): void {
    this.db.exec("VACUUM");
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Turn a free-text query into a safe FTS5 MATCH expression: split on
 * non-word characters and OR the terms as prefix matches. Avoids injection
 * of FTS operators from user/agent input.
 */
/** Decode a JSON string-array column into string[], or undefined when empty/invalid. */
function parseJsonArray(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) && v.length ? (v as string[]) : undefined;
  } catch {
    return undefined;
  }
}

function toFtsQuery(query: string): string | null {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 1);
  if (terms.length === 0) return null;
  // Quote each term and add prefix match for better recall on identifiers.
  return terms.map((t) => `"${t}"*`).join(" OR ");
}
