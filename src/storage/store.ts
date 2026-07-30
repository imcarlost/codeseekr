import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { classRank } from "../search/pathClass.js";
import type {
  Chunk,
  Repo,
  StoredChunk,
  StoredSymbol,
  SymbolDef,
  CallSite,
  StoredContractEdge,
  ContractEdgeKind,
  ContractEdgeDirection,
} from "../types.js";

/** A contract edge ready to persist: raw + normalized token both computed by the caller (indexer.ts owns normalization). */
export interface ContractEdgeRow {
  line: number;
  kind: ContractEdgeKind;
  direction: ContractEdgeDirection;
  rawToken: string;
  normalizedToken: string;
  confidence: number;
}

/** Serialize a vector to the float32 BLOB layout sqlite-vec expects. */
function vecToBlob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer);
}

/** sha256 hex of a chunk's content — the handle format's `chunkHash8` source. */
function chunkContentHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

/**
 * Current structural-extraction version. Bump when the chunker's symbol/call
 * extraction changes in a way that requires re-parsing existing files. A file
 * whose stored `structural_version` is below this (or NULL, pre-upgrade) counts
 * as changed and is re-parsed on the next run without any user action (D5).
 *
 * History: 1 = initial extraction · 2 = fieldless-grammar fallbacks (kotlin
 * previously produced zero symbols/call edges) · 3 = scope-function edge
 * stoplist (kotlin `apply`/`let`/... no longer produce false call edges).
 */
export const STRUCTURAL_VERSION = 3;

export interface DenseHit {
  chunkId: number;
  distance: number;
}
export interface SparseHit {
  chunkId: number;
  /** Raw bm25() score (more negative = better match). */
  score: number;
}

/** Per-file index state consumed by the changed-file predicate. */
export interface FileState {
  hash: string;
  /** Floored mtime in ms, as recorded at index time. */
  mtime: number;
  /** Byte size at index time; NULL on rows predating the size column. */
  size: number | null;
  indexedAt: number;
  structuralVersion: number | null;
}

/** A chunk body needed to (re)build its embed text during phase 2. */
export interface PendingChunk {
  id: number;
  repoId: number;
  relPath: string;
  symbol?: string;
  content: string;
}

/** One embedding to persist into the vec table (blob = float32 LE layout). */
export interface EmbeddingRow {
  chunkId: number;
  repoId: number;
  embedding: Buffer;
}

/** A grouped caller of some callee (for the `callers`/`context` verbs). */
export interface CallerGroup {
  repoId: number;
  repoName: string;
  callerNamePath: string | null;
  relPath: string;
  absPath: string;
  /** First call line within the group. */
  line: number;
  /** Number of call sites in this (caller, file) group. */
  count: number;
}

/**
 * Relevance tiers by symbol kind, for the `symbols` ordering: callables first,
 * then the types that own them, then everything else (fields, properties,
 * interfaces, type aliases, namespaces).
 *
 * Needed because signature matching changes what a `%pattern%` returns. A field
 * name like `machId` appears as a `property_declaration` on every DTO that
 * carries it, so a name-match-first ordering alone fills the entire limit with
 * data holders before reaching the function that writes the value — on one
 * Swift repo the actual write site landed at rank 161 of 339, past a default
 * limit of 50. Ranking callables first moved it to 25. "Where is X" is nearly
 * always answered by something executable.
 *
 * Written as SQL rather than a registered function: unlike `class_rank`'s
 * case-sensitive path regexes, this is a flat substring test SQLite can do
 * itself, so it costs no JS callback per row.
 */
const KIND_RANK_SQL = `CASE
  WHEN s.kind LIKE '%function%' OR s.kind LIKE '%method%' OR s.kind LIKE '%constructor%' THEN 0
  WHEN s.kind LIKE '%class%' OR s.kind LIKE '%struct%' OR s.kind LIKE '%object%' THEN 1
  ELSE 2 END ASC`;

/**
 * Persistence for Codeseekr: repos, files (for incremental indexing),
 * code chunks, structural symbol/call tables, a vec0 dense-vector index, an
 * FTS5 BM25 index, and a global embedding cache.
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
    this.db.pragma("busy_timeout = 5000");
    // `classRank` is a TypeScript regex classifier (search/pathClass.ts) with no
    // SQL equivalent — the camelCase test convention (`HomeTests/`, `UserSpec.swift`)
    // is case-sensitive and cannot be written as GLOB or LIKE. Exposing it as a
    // scalar function lets ORDER BY use it *inside* the LIMIT. The alternative —
    // over-fetch and re-sort in JS — quietly redefines what `limit` means for
    // every caller and still misorders as soon as the over-fetch cap is hit.
    this.db.function("class_rank", { deterministic: true }, (relPath: unknown) =>
      typeof relPath === "string" ? classRank(relPath) : 3,
    );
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
        size INTEGER,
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
        content TEXT NOT NULL,
        content_hash TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_repo ON chunks(repo_id);

      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        name TEXT NOT NULL,
        name_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        language TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        signature TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(repo_id, name);
      CREATE INDEX IF NOT EXISTS idx_symbols_repo ON symbols(repo_id);
      CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_id);

      CREATE TABLE IF NOT EXISTS call_edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        callee_name TEXT NOT NULL,
        caller_name_path TEXT,
        line INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_calls_callee ON call_edges(repo_id, callee_name);
      CREATE INDEX IF NOT EXISTS idx_calls_loc ON call_edges(repo_id, rel_path, line);
      CREATE INDEX IF NOT EXISTS idx_calls_file ON call_edges(file_id);

      CREATE TABLE IF NOT EXISTS contract_edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        line INTEGER NOT NULL,
        kind TEXT NOT NULL,
        direction TEXT NOT NULL,
        raw_token TEXT NOT NULL,
        normalized_token TEXT NOT NULL,
        confidence REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_contract_edges_token ON contract_edges(normalized_token);
      CREATE INDEX IF NOT EXISTS idx_contract_edges_repo ON contract_edges(repo_id);
      CREATE INDEX IF NOT EXISTS idx_contract_edges_file ON contract_edges(file_id);

      CREATE TABLE IF NOT EXISTS embed_cache (
        model        TEXT NOT NULL,
        text_hash    TEXT NOT NULL,
        dims         INTEGER NOT NULL,
        embedding    BLOB NOT NULL,
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        PRIMARY KEY (model, text_hash)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS idx_embed_cache_lru ON embed_cache(last_used_at);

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

    // Structural-version column on files (nullable; pre-upgrade rows are NULL
    // and the COALESCE in the changed-file predicate re-parses them once).
    const fileCols = new Set(
      (this.db.prepare("PRAGMA table_info(files)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!fileCols.has("structural_version")) {
      this.db.exec("ALTER TABLE files ADD COLUMN structural_version INTEGER");
    }
    // Size column for the (mtime, size) stat fast path (nullable; pre-upgrade
    // rows are NULL, which the fast path treats as "not trusted" — they hash
    // once, backfill via updateFileStat, then fast-path from the next run).
    if (!fileCols.has("size")) {
      this.db.exec("ALTER TABLE files ADD COLUMN size INTEGER");
    }

    // Handle resolution's content hash (nullable; pre-upgrade rows are NULL
    // and resolve as "changed" rather than failing — see handles.ts).
    const chunkCols = new Set(
      (this.db.prepare("PRAGMA table_info(chunks)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!chunkCols.has("content_hash")) {
      this.db.exec("ALTER TABLE chunks ADD COLUMN content_hash TEXT");
    }

    const storedDims = this.getMeta("embedding_dims");
    if (storedDims) {
      this.dims = Number(storedDims);
      this.ensureVectorTable(this.dims);
    }

    // D7: seed the embed cache from existing vec rows exactly once, so the
    // structural re-parse (which mints new chunk ids and deletes vec rows)
    // reuses the already-computed embeddings instead of forcing a full re-embed.
    this.seedEmbedCacheOnce();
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

  /** Whether the dense-vector table exists (a full index has been embedded). */
  get hasVectors(): boolean {
    return this.vectorReady;
  }

  /** Dimensionality of the stored vectors (0 when nothing embedded yet). */
  get embeddingDims(): number {
    return this.dims;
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
    // vec0 has no FK cascade; clear its rows explicitly first. symbols/
    // call_edges are plain tables with ON DELETE CASCADE, so they clear
    // automatically when the repo row is deleted.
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

  /**
   * Map of relPath -> file state for a repo. Feeds the changed-file predicate:
   * a file changed when the hash differs OR its structural_version is below
   * CURRENT (NULL/undefined counts as below). The (mtime, size) pair backs the
   * stat fast path — size is NULL on rows written before the column existed
   * (those hash once, then backfill) — and indexedAt feeds the racily-clean
   * guard. The hash stays the source of truth.
   */
  getFileState(repoId: number): Map<string, FileState> {
    const rows = this.db
      .prepare("SELECT rel_path, hash, mtime, size, indexed_at, structural_version FROM files WHERE repo_id = ?")
      .all(repoId) as {
        rel_path: string;
        hash: string;
        mtime: number;
        size: number | null;
        indexed_at: number;
        structural_version: number | null;
      }[];
    return new Map(
      rows.map((r) => [
        r.rel_path,
        { hash: r.hash, mtime: r.mtime, size: r.size, indexedAt: r.indexed_at, structuralVersion: r.structural_version },
      ]),
    );
  }

  /**
   * Refresh a file's stat columns after its hash proved it unchanged (touched
   * but identical, or a pre-`size` row being backfilled): future runs can then
   * trust the (mtime, size) fast path and skip reading the file entirely.
   * Bumps indexed_at so the racily-clean guard ages out. Touches no chunk,
   * FTS, symbol, or vector rows.
   */
  updateFileStat(repoId: number, relPath: string, mtime: number, size: number): void {
    this.db
      .prepare("UPDATE files SET mtime = ?, size = ?, indexed_at = ? WHERE repo_id = ? AND rel_path = ?")
      .run(mtime, size, Date.now(), repoId, relPath);
  }

  /**
   * Replace all rows for one file: delete old chunk/vec/fts/symbol/call rows,
   * then insert the freshly chunked structural set (chunks + FTS + symbols +
   * call_edges). Embeddings are NOT written here — phase 2 fills vec_chunks via
   * insertEmbeddings. Runs in a single transaction. Stamps the current
   * structural_version so the file is not re-parsed until the version bumps.
   */
  replaceFileChunks(
    repoId: number,
    relPath: string,
    hash: string,
    mtime: number,
    chunks: Chunk[],
    structural: { symbols: SymbolDef[]; callEdges: CallSite[]; contractEdges?: ContractEdgeRow[]; size?: number } = {
      symbols: [],
      callEdges: [],
    },
  ): void {
    const tx = this.db.transaction(() => {
      this.deleteFileRows(repoId, relPath);
      const fileInfo = this.db
        .prepare(
          `INSERT INTO files(repo_id, rel_path, hash, mtime, size, indexed_at, structural_version)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(repoId, relPath, hash, mtime, structural.size ?? null, Date.now(), STRUCTURAL_VERSION);
      const fileId = Number(fileInfo.lastInsertRowid);

      const insChunk = this.db.prepare(
        `INSERT INTO chunks(repo_id, file_id, rel_path, language, start_line, end_line, symbol, kind, content, content_hash)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insFts = this.db.prepare(
        "INSERT INTO fts_chunks(rowid, content, symbol) VALUES(?, ?, ?)",
      );

      for (const c of chunks) {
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
          chunkContentHash(c.content),
        );
        const chunkId = Number(info.lastInsertRowid);
        insFts.run(chunkId, c.content, c.symbol ?? "");
      }

      const insSym = this.db.prepare(
        `INSERT INTO symbols(repo_id, file_id, rel_path, name, name_path, kind, language, start_line, end_line, signature)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of structural.symbols) {
        insSym.run(repoId, fileId, s.relPath, s.name, s.namePath, s.kind, s.language, s.startLine, s.endLine, s.signature ?? null);
      }

      const insEdge = this.db.prepare(
        `INSERT INTO call_edges(repo_id, file_id, rel_path, callee_name, caller_name_path, line)
         VALUES(?, ?, ?, ?, ?, ?)`,
      );
      for (const e of structural.callEdges) {
        insEdge.run(repoId, fileId, e.relPath, e.calleeName, e.callerNamePath ?? null, e.line);
      }

      if (structural.contractEdges?.length) {
        const insContract = this.db.prepare(
          `INSERT INTO contract_edges(repo_id, file_id, rel_path, line, kind, direction, raw_token, normalized_token, confidence)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const c of structural.contractEdges) {
          insContract.run(repoId, fileId, relPath, c.line, c.kind, c.direction, c.rawToken, c.normalizedToken, c.confidence);
        }
      }
    });
    tx();
  }

  /** Remove a file and all its rows (e.g. when deleted from disk). */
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
    // symbols/call_edges/chunks cascade off the files row delete (ON DELETE
    // CASCADE); deleting the file row clears them all.
    this.db.prepare("DELETE FROM files WHERE repo_id = ? AND rel_path = ?").run(repoId, relPath);
  }

  // ---- phase 2: pending embeds --------------------------------------------

  /**
   * Chunk ids not yet in vec_chunks (derived pending set, D1). When the vec
   * table doesn't exist yet, every chunk is pending by definition. Optionally
   * scoped to a repo.
   */
  pendingChunkIds(repoId?: number): number[] {
    if (!this.vectorReady) {
      const rows = repoId != null
        ? (this.db.prepare("SELECT id FROM chunks WHERE repo_id = ?").all(repoId) as { id: number }[])
        : (this.db.prepare("SELECT id FROM chunks").all() as { id: number }[]);
      return rows.map((r) => r.id);
    }
    const rows = repoId != null
      ? (this.db
          .prepare("SELECT id FROM chunks WHERE repo_id = ? AND id NOT IN (SELECT chunk_id FROM vec_chunks)")
          .all(repoId) as { id: number }[])
      : (this.db
          .prepare("SELECT id FROM chunks WHERE id NOT IN (SELECT chunk_id FROM vec_chunks)")
          .all() as { id: number }[]);
    return rows.map((r) => r.id);
  }

  /**
   * Pending chunk ids WITH their rel paths, for the prioritized backfill sort
   * (src embeds before tests before docs; the test regex is not expressible in
   * SQLite, so the sort itself happens in JS).
   */
  pendingChunkRefs(repoId?: number): { id: number; relPath: string }[] {
    const antiJoin = this.vectorReady ? " AND id NOT IN (SELECT chunk_id FROM vec_chunks)" : "";
    const rows = repoId != null
      ? (this.db
          .prepare(`SELECT id, rel_path AS relPath FROM chunks WHERE repo_id = ?${antiJoin}`)
          .all(repoId) as { id: number; relPath: string }[])
      : (this.db
          .prepare(`SELECT id, rel_path AS relPath FROM chunks WHERE 1=1${antiJoin}`)
          .all() as { id: number; relPath: string }[]);
    return rows;
  }

  /** Count of chunks not yet embedded. */
  pendingCount(repoId?: number): number {
    return this.pendingChunkIds(repoId).length;
  }

  /** Fetch chunk bodies (for rebuilding embed text) for a set of ids. */
  getPendingChunks(ids: number[]): PendingChunk[] {
    if (ids.length === 0) return [];
    const out: PendingChunk[] = [];
    for (const batch of chunked(ids, 500)) {
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db
        .prepare(`SELECT id, repo_id, rel_path, symbol, content FROM chunks WHERE id IN (${placeholders})`)
        .all(...batch) as any[];
      for (const r of rows) {
        out.push({ id: r.id, repoId: r.repo_id, relPath: r.rel_path, symbol: r.symbol ?? undefined, content: r.content });
      }
    }
    return out;
  }

  /** Insert a batch of embeddings into vec_chunks (one transaction). */
  insertEmbeddings(rows: EmbeddingRow[]): void {
    if (rows.length === 0) return;
    if (!this.vectorReady) throw new Error("insertEmbeddings called before ensureVectorTable");
    const insVec = this.db.prepare("INSERT INTO vec_chunks(chunk_id, repo_id, embedding) VALUES(?, ?, ?)");
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        // vec0 requires int64-bound PK/partition keys; pass BigInt.
        insVec.run(BigInt(r.chunkId), BigInt(r.repoId), r.embedding);
      }
    });
    tx();
  }

  // ---- embed cache (schema owned here; completed in proposition 2) --------

  /** Lookup cached embeddings for the given text hashes; bumps last_used_at. */
  getCachedEmbeddings(model: string, hashes: string[]): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    if (hashes.length === 0) return out;
    const now = Date.now();
    // A variable IN-list can't be a fixed prepared statement, so build per batch.
    for (const batch of chunked(hashes, 500)) {
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db
        .prepare(`SELECT text_hash, dims, embedding FROM embed_cache WHERE model = ? AND text_hash IN (${placeholders})`)
        .all(model, ...batch) as { text_hash: string; dims: number; embedding: Buffer }[];
      const hit: string[] = [];
      for (const r of rows) {
        // A dims mismatch (leftover from a retired model) is a defensive miss.
        if (this.dims && r.dims !== this.dims) continue;
        out.set(r.text_hash, r.embedding);
        hit.push(r.text_hash);
      }
      if (hit.length) {
        const bump = this.db.prepare(
          `UPDATE embed_cache SET last_used_at = ? WHERE model = ? AND text_hash IN (${hit.map(() => "?").join(",")})`,
        );
        bump.run(now, model, ...hit);
      }
    }
    return out;
  }

  /**
   * Insert cache rows for freshly-embedded texts. Existing rows are kept by
   * default; `replace: true` overwrites them (the `--no-cache` escape hatch
   * repairs suspected-corrupt entries this way).
   */
  putCachedEmbeddings(
    model: string,
    rows: { hash: string; dims: number; embedding: Buffer }[],
    opts: { replace?: boolean } = {},
  ): void {
    if (rows.length === 0) return;
    const now = Date.now();
    const verb = opts.replace ? "REPLACE" : "IGNORE";
    const ins = this.db.prepare(
      `INSERT OR ${verb} INTO embed_cache(model, text_hash, dims, embedding, created_at, last_used_at)
       VALUES(?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction(() => {
      for (const r of rows) ins.run(model, r.hash, r.dims, r.embedding, now, now);
    });
    tx();
  }

  /**
   * Prune the embed cache: first drop entries unused for more than
   * `maxAgeDays`, then, if the cache still exceeds `maxBytes`, drop
   * oldest-used entries until it fits. Returns rows removed by each pass.
   */
  pruneEmbedCache(opts: { maxAgeDays: number; maxBytes: number }): { byAge: number; bySize: number } {
    const cutoff = Date.now() - opts.maxAgeDays * 86_400_000;
    const byAge = this.db.prepare("DELETE FROM embed_cache WHERE last_used_at < ?").run(cutoff).changes;
    // Size pass: keep the most-recently-used prefix that fits the budget. The
    // running sum is computed newest-first, so any row whose running total
    // crosses the budget is in the too-old tail.
    const bySize = this.db
      .prepare(
        `DELETE FROM embed_cache WHERE (model, text_hash) IN (
           SELECT model, text_hash FROM (
             SELECT model, text_hash,
                    SUM(LENGTH(embedding)) OVER (ORDER BY last_used_at DESC, text_hash) AS running
             FROM embed_cache
           ) WHERE running > ?
         )`,
      )
      .run(opts.maxBytes).changes;
    return { byAge, bySize };
  }

  /** Truncate the embed cache entirely (purge --cache --all). */
  clearEmbedCache(): number {
    return this.db.prepare("DELETE FROM embed_cache").run().changes;
  }

  /** Number of dims cached for the given model (any row), or undefined. */
  cacheDimsFor(model: string): number | undefined {
    const row = this.db.prepare("SELECT dims FROM embed_cache WHERE model = ? LIMIT 1").get(model) as
      | { dims: number }
      | undefined;
    return row?.dims;
  }

  /**
   * D7 one-time seeding: for an already-embedded index, copy every existing
   * vec_chunks blob into embed_cache keyed by sha256 of the exact embed text,
   * so the structural re-parse reuses them. Guarded by a meta flag; pure SQLite
   * + hashing, no Python worker. The embed-text rebuild is injected by the
   * caller (indexer owns embedText + prompt style), keeping this store-agnostic.
   *
   * Run the one-time seeding if it hasn't happened yet and there are vectors to
   * seed from. MUST be called by the indexer at the START of an index run,
   * before any phase-1 structural writes: the re-parse goes through
   * replaceFileChunks -> deleteFileRows, which deletes the very vec rows this
   * seeds from. Idempotent (meta flag + INSERT OR IGNORE).
   */
  seedEmbedCacheFrom(
    model: string,
    rebuild: (relPath: string, symbol: string | undefined, content: string) => string,
    sha256: (s: string) => string,
  ): number {
    if (this.getMeta("embed_cache_seeded_v1") === "1") return 0;
    // Never seed across a model swap: the stored blobs belong to the OLD model
    // and would be filed under the new model's cache key. Leave the flag unset
    // so seeding can still happen if the user returns to the original model.
    const storedModel = this.getMeta("embedding_model");
    if (storedModel && storedModel !== model) return 0;
    if (!this.vectorReady) {
      // Nothing embedded yet — mark seeded so we don't recheck each run.
      this.setMeta("embed_cache_seeded_v1", "1");
      return 0;
    }
    const rows = this.db
      .prepare(
        `SELECT c.rel_path AS relPath, c.symbol AS symbol, c.content AS content, v.embedding AS embedding
         FROM chunks c JOIN vec_chunks v ON v.chunk_id = c.id`,
      )
      .all() as { relPath: string; symbol: string | null; content: string; embedding: Buffer }[];
    let seeded = 0;
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO embed_cache(model, text_hash, dims, embedding, created_at, last_used_at)
       VALUES(?, ?, ?, ?, ?, ?)`,
    );
    const now = Date.now();
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        const text = rebuild(r.relPath, r.symbol ?? undefined, r.content);
        const hash = sha256(text);
        // Blob is byte-identical to what vecToBlob produced (verified layout).
        const info = ins.run(model, hash, this.dims, r.embedding, now, now);
        if (info.changes > 0) seeded++;
      }
      this.setMeta("embed_cache_seeded_v1", "1");
    });
    tx();
    return seeded;
  }

  /** Called from initSchema — the actual seeding is deferred to the indexer
   *  (which owns embedText); here we only ensure the meta flag exists lazily. */
  private seedEmbedCacheOnce(): void {
    // No-op placeholder: seeding needs the prompt style + embedText, owned by
    // the indexer, so it calls seedEmbedCacheFrom() at the start of an index
    // run (before phase-1 deletes the vec rows it seeds from). Kept as a hook
    // so the flag semantics live in one place.
  }

  cacheStats(): { entries: number; bytes: number } {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(embedding)), 0) AS bytes FROM embed_cache")
      .get() as { n: number; bytes: number };
    return { entries: row.n, bytes: row.bytes };
  }

  // ---- structural queries (symbols / callers / context) -------------------

  /** Symbols matching an optional name pattern (SQL LIKE if it has %/_, else exact leaf). */
  querySymbols(opts: {
    repoIds?: number[];
    pattern?: string;
    kind?: string;
    pathGlob?: string;
    language?: string;
    limit: number;
    /**
     * Resolution paths only: float definitions in this file to the top so the
     * same-file candidate is guaranteed to be inside `limit`. `resolveCallee`
     * and `resolveCaller` both prefer a same-file definition, but they can only
     * choose one that survived the fetch — and the fetch caps at 4-5 while a
     * leaf like `AccountManager.set` has 18 definitions. Without this, the
     * correct definition sorting late alphabetically loses the edge entirely.
     */
    preferRelPath?: string;
    /**
     * `symbols`-tool path only: order by path class (src before test before
     * doc), then kind (see `KIND_RANK_SQL`), then exact name match before
     * signature-only match, then path. Necessary because signature matching
     * widens recall into fixtures and into every DTO field sharing the name —
     * on one Swift repo it adds 183 matches of which 122 are test blobs, which
     * would simply consume the cap under the default alphabetical order.
     */
    rankByRelevance?: boolean;
  }): StoredSymbol[] {
    const where: string[] = [];
    const params: any[] = [];
    if (opts.repoIds && opts.repoIds.length) {
      where.push(`s.repo_id IN (${opts.repoIds.map(() => "?").join(",")})`);
      params.push(...opts.repoIds);
    }
    // Only `%` switches to LIKE mode. `_` is a wildcard in SQL LIKE, but it
    // is also ubiquitous in real identifiers (snake_case): treating its mere
    // presence as "this is a pattern" made every exact lookup of a
    // snake_case name fuzzy (get_user LIKE-matched getXuser), poisoning
    // context/callers enrichment. Inside a %-pattern, `_` keeps its SQL
    // single-char meaning.
    //
    // The two modes are also asymmetric in *which columns* they search, and
    // that is deliberate. `%`-mode additionally matches `signature`, because a
    // parameter name is often the only place a concept appears — Swift's
    // `func set(machId: String)` is indexed as name `set`, so no name pattern
    // could ever find it. Exact mode must NOT do this: it is the fast path
    // getSymbolsByName and resolveCaller use to turn a callee/caller name into
    // a definition, and a signature match there would make callee resolution
    // fuzzy — exactly the failure the `_` rule above exists to prevent, one
    // level worse.
    const likeMode = Boolean(opts.pattern?.includes("%"));
    if (opts.pattern) {
      if (likeMode) {
        where.push("(s.name LIKE ? OR s.name_path LIKE ? OR s.signature LIKE ?)");
        params.push(opts.pattern, opts.pattern, opts.pattern);
      } else {
        where.push("(s.name = ? OR s.name_path = ?)");
        params.push(opts.pattern, opts.pattern);
      }
    }
    if (opts.kind) {
      where.push("s.kind = ?");
      params.push(opts.kind);
    }
    if (opts.language) {
      where.push("s.language = ?");
      params.push(opts.language);
    }
    if (opts.pathGlob) {
      where.push("s.rel_path GLOB ?");
      params.push(opts.pathGlob);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    // Ordering decides which rows survive `LIMIT`, so it is a recall knob, not
    // cosmetics. `rel_path, start_line` alone means the cap cuts alphabetically
    // — on one probe 60 results were exhausted inside a `DebitCardKit/` module
    // and never reached the app sources the question was about.
    const order: string[] = [];
    const orderParams: any[] = [];
    if (opts.preferRelPath) {
      order.push("(s.rel_path = ?) DESC");
      orderParams.push(opts.preferRelPath);
    }
    if (opts.rankByRelevance) {
      order.push("class_rank(s.rel_path) ASC");
      order.push(KIND_RANK_SQL);
      // A signature hit is a weaker claim than a name hit, so it sorts after
      // one. Only meaningful in `%`-mode; in exact mode `signature` was never
      // searched, so every row is a name match and the term would be constant.
      if (likeMode) {
        order.push("(s.name LIKE ? OR s.name_path LIKE ?) DESC");
        orderParams.push(opts.pattern, opts.pattern);
      }
    }
    // Path then line is the stable tiebreak, and the whole ordering when
    // neither option is set — callers that never opted in see today's results.
    order.push("s.rel_path", "s.start_line");

    const rows = this.db
      .prepare(
        `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         ${clause}
         ORDER BY ${order.join(", ")}
         LIMIT ?`,
      )
      .all(...params, ...orderParams, opts.limit) as any[];
    return rows.map((row) => this.rowToStoredSymbol(row));
  }

  /**
   * Definitions of an exact leaf name within a repo set (context/callers).
   * `preferRelPath` is the calling file: pass it whenever the result feeds
   * `resolveCallee`, so its same-file rule has the same-file candidate to
   * choose from rather than whatever `limit` alphabetically admitted.
   */
  getSymbolsByName(
    name: string,
    repoIds: number[] | undefined,
    limit: number,
    preferRelPath?: string,
  ): StoredSymbol[] {
    return this.querySymbols({ repoIds, pattern: name, limit, preferRelPath });
  }

  /**
   * Grouped callers of a callee leaf name, most-frequent group first. `limit`
   * caps the number of (caller, file) groups returned.
   */
  getCallersOf(callee: string, repoIds: number[] | undefined, limit: number): CallerGroup[] {
    const where = ["e.callee_name = ?"];
    const params: any[] = [callee];
    if (repoIds && repoIds.length) {
      where.push(`e.repo_id IN (${repoIds.map(() => "?").join(",")})`);
      params.push(...repoIds);
    }
    const rows = this.db
      .prepare(
        `SELECT e.repo_id AS repoId, r.name AS repoName, r.path AS repoPath,
                e.caller_name_path AS callerNamePath, e.rel_path AS relPath,
                MIN(e.line) AS line, COUNT(*) AS count
         FROM call_edges e JOIN repos r ON r.id = e.repo_id
         WHERE ${where.join(" AND ")}
         GROUP BY e.repo_id, e.caller_name_path, e.rel_path
         ORDER BY count DESC, relPath
         LIMIT ?`,
      )
      .all(...params, limit) as (Omit<CallerGroup, "absPath"> & { repoPath: string })[];
    return rows.map(({ repoPath, ...g }) => ({ ...g, absPath: path.join(repoPath, g.relPath) }));
  }

  /**
   * Innermost symbol whose span contains the given line range (fused search:
   * chunk → enclosing symbol-complete body). Smallest containing span wins, so
   * a method chunk resolves to its method, not the whole class.
   */
  getEnclosingSymbol(
    repoId: number,
    relPath: string,
    startLine: number,
    endLine: number,
  ): StoredSymbol | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         WHERE s.repo_id = ? AND s.rel_path = ? AND s.start_line <= ? AND s.end_line >= ?
         ORDER BY (s.end_line - s.start_line) ASC, s.start_line DESC
         LIMIT 1`,
      )
      .get(repoId, relPath, startLine, endLine) as any;
    return row ? this.rowToStoredSymbol(row) : undefined;
  }

  /** Symbol whose span starts at exactly this line (handle resolution, tier 1). */
  findSymbolByLocation(repoId: number, relPath: string, startLine: number): StoredSymbol | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         WHERE s.repo_id = ? AND s.rel_path = ? AND s.start_line = ?
         LIMIT 1`,
      )
      .get(repoId, relPath, startLine) as any;
    return row ? this.rowToStoredSymbol(row) : undefined;
  }

  /** Exact name-path match within one file (handle resolution, tier 2: line drift). */
  findSymbolInFile(repoId: number, relPath: string, namePath: string): StoredSymbol | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         WHERE s.repo_id = ? AND s.rel_path = ? AND s.name_path = ?
         LIMIT 1`,
      )
      .get(repoId, relPath, namePath) as any;
    return row ? this.rowToStoredSymbol(row) : undefined;
  }

  /**
   * content_hash of the chunk covering `line` (start_line <= line <=
   * end_line, innermost wins), or undefined (pre-upgrade row, or no such
   * chunk). A covering range, not an exact `start_line` match: a chunk's
   * recorded start can precede its symbol's own (chunker.ts pulls a
   * contiguous leading doc comment into the chunk without moving the
   * symbol row), so a caller resolving by the symbol's line must still land
   * on the same chunk the comment's line would.
   */
  getChunkContentHash(repoId: number, relPath: string, line: number): string | undefined {
    const row = this.db
      .prepare(
        `SELECT content_hash AS h FROM chunks
         WHERE repo_id = ? AND rel_path = ? AND start_line <= ? AND end_line >= ?
         ORDER BY (end_line - start_line) ASC LIMIT 1`,
      )
      .get(repoId, relPath, line, line) as { h: string | null } | undefined;
    return row?.h ?? undefined;
  }

  /**
   * Indexed content of the chunk covering `line` (same covering-range
   * semantics as getChunkContentHash) — the fallback `inspect` reads for a
   * resolved handle when the live file can't be read.
   */
  getChunkContent(repoId: number, relPath: string, line: number): string | undefined {
    const row = this.db
      .prepare(
        `SELECT content FROM chunks
         WHERE repo_id = ? AND rel_path = ? AND start_line <= ? AND end_line >= ?
         ORDER BY (end_line - start_line) ASC LIMIT 1`,
      )
      .get(repoId, relPath, line, line) as { content: string } | undefined;
    return row?.content;
  }

  /**
   * Distinct callee edges within a file's line range (context callees), sampled
   * evenly across the span rather than taken from its top.
   *
   * `ORDER BY line LIMIT ?` looks harmless and is not: for a symbol far wider
   * than the fanout budget it returns a positional prefix, so "what does this
   * call" answers with whatever happens to sit in the first few lines. A Swift
   * DI registry spanning lines 1226-2994 with a true out-degree of 262 returned
   * its first 8 callees at fanout 8, and five of those were verbatim the noise
   * in a real search result — a line-position accident presented as a ranking
   * judgment.
   *
   * Striding is deterministic (fixed positions over a line-ordered, deduped
   * set), always includes both ends of the span, and is a no-op when there are
   * fewer distinct callees than the limit — so nothing changes for the ordinary
   * function, which is the overwhelming majority of calls into this.
   */
  getCallEdgesInRange(
    repoId: number,
    relPath: string,
    startLine: number,
    endLine: number,
    limit: number,
  ): { calleeName: string; line: number }[] {
    if (limit <= 0) return [];
    // Unbounded on purpose: the candidate set is the distinct callee names of a
    // single symbol's body, which is small (the worst case measured was 262).
    // Capping it here would just reinstate the prefix bias one level up.
    const all = this.db
      .prepare(
        `SELECT callee_name AS calleeName, MIN(line) AS line
         FROM call_edges
         WHERE repo_id = ? AND rel_path = ? AND line >= ? AND line <= ?
         GROUP BY callee_name
         ORDER BY line, callee_name`,
      )
      .all(repoId, relPath, startLine, endLine) as { calleeName: string; line: number }[];
    if (all.length <= limit) return all;
    if (limit === 1) return [all[0]];

    // Evenly spaced positions across the whole span, endpoints included. The
    // step is > 1 whenever we get here (all.length > limit), so the rounded
    // indices strictly increase and this yields exactly `limit` rows, already
    // in line order — downstream output stays readable without a re-sort.
    const step = (all.length - 1) / (limit - 1);
    const picked: { calleeName: string; line: number }[] = [];
    for (let i = 0; i < limit; i++) picked.push(all[Math.round(i * step)]);
    return picked;
  }

  /** Whether any symbols rows exist for the given repos (else pre-upgrade). */
  hasStructuralData(repoIds?: number[]): boolean {
    if (repoIds && repoIds.length) {
      const row = this.db
        .prepare(`SELECT 1 FROM symbols WHERE repo_id IN (${repoIds.map(() => "?").join(",")}) LIMIT 1`)
        .get(...repoIds);
      return Boolean(row);
    }
    return Boolean(this.db.prepare("SELECT 1 FROM symbols LIMIT 1").get());
  }

  // ---- contract edges (Phase 5) --------------------------------------------

  /** Whether any contract edges exist for the given repos. */
  hasContractEdges(repoIds?: number[]): boolean {
    if (repoIds && repoIds.length) {
      const row = this.db
        .prepare(`SELECT 1 FROM contract_edges WHERE repo_id IN (${repoIds.map(() => "?").join(",")}) LIMIT 1`)
        .get(...repoIds);
      return Boolean(row);
    }
    return Boolean(this.db.prepare("SELECT 1 FROM contract_edges LIMIT 1").get());
  }

  /**
   * Distinct normalized tokens with at least one DECLARES edge — the
   * candidates flow assembly lazily checks for cross-repo usage. Uses that
   * bare "at least one declaration" bar rather than requiring multiple repos
   * IN THIS TABLE, because the "uses" side is never persisted here (flows.ts
   * computes it fresh, per candidate, via a lexical scan) — only the
   * "declares" side ever lands in `contract_edges`, so most real flows would
   * never surface if this required multi-repo overlap within the table
   * itself. See `getCrossRepoContractTokens` for that narrower query, still
   * correct for the rarer case of a spec literally declared in more than
   * one repo.
   */
  getDeclaredContractTokens(repoIds?: number[]): string[] {
    const where: string[] = ["direction = 'declares'"];
    const params: any[] = [];
    if (repoIds && repoIds.length) {
      where.push(`repo_id IN (${repoIds.map(() => "?").join(",")})`);
      params.push(...repoIds);
    }
    const rows = this.db
      .prepare(`SELECT DISTINCT normalized_token AS token FROM contract_edges WHERE ${where.join(" AND ")}`)
      .all(...params) as { token: string }[];
    return rows.map((r) => r.token);
  }

  /**
   * Distinct normalized tokens touched by more than one repo, counting ONLY
   * rows actually present in `contract_edges` (declares — the pipeline never
   * writes "uses" rows here). Rarely what flow assembly wants; see
   * `getDeclaredContractTokens`.
   */
  getCrossRepoContractTokens(repoIds?: number[]): string[] {
    const where = repoIds && repoIds.length ? `WHERE repo_id IN (${repoIds.map(() => "?").join(",")})` : "";
    const rows = this.db
      .prepare(
        `SELECT normalized_token AS token, COUNT(DISTINCT repo_id) AS repos
         FROM contract_edges ${where}
         GROUP BY normalized_token
         HAVING repos > 1`,
      )
      .all(...(repoIds ?? [])) as { token: string; repos: number }[];
    return rows.map((r) => r.token);
  }

  /** Every contract edge sharing a normalized token, across repos unless scoped. */
  getContractEdgesByToken(normalizedToken: string, repoIds?: number[]): StoredContractEdge[] {
    const where = ["c.normalized_token = ?"];
    const params: any[] = [normalizedToken];
    if (repoIds && repoIds.length) {
      where.push(`c.repo_id IN (${repoIds.map(() => "?").join(",")})`);
      params.push(...repoIds);
    }
    const rows = this.db
      .prepare(
        `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM contract_edges c
         JOIN repos r ON r.id = c.repo_id
         WHERE ${where.join(" AND ")}
         ORDER BY c.repo_id, c.rel_path, c.line`,
      )
      .all(...params) as any[];
    return rows.map((row) => this.rowToStoredContractEdge(row));
  }

  private rowToStoredContractEdge(row: any): StoredContractEdge {
    return {
      id: row.id,
      repoId: row.repo_id,
      repoName: row.repo_name,
      relPath: row.rel_path,
      absPath: path.join(row.repo_path, row.rel_path),
      line: row.line,
      kind: row.kind,
      direction: row.direction,
      rawToken: row.raw_token,
      normalizedToken: row.normalized_token,
      confidence: row.confidence,
    };
  }

  private rowToStoredSymbol(row: any): StoredSymbol {
    return {
      id: row.id,
      repoId: row.repo_id,
      repoName: row.repo_name,
      relPath: row.rel_path,
      absPath: path.join(row.repo_path, row.rel_path),
      name: row.name,
      namePath: row.name_path,
      kind: row.kind,
      language: row.language,
      startLine: row.start_line,
      endLine: row.end_line,
      signature: row.signature ?? undefined,
    };
  }

  // ---- retrieval ----------------------------------------------------------

  /**
   * K nearest dense neighbors, optionally restricted to a set of repos. Accepts
   * either a number[] query vector or an already-serialized float32 blob (so a
   * stored blob can be fed back without a decode/re-encode round trip).
   */
  denseSearch(queryVec: number[] | Buffer, k: number, repoIds?: number[]): DenseHit[] {
    if (!this.vectorReady) return [];
    const blob = Buffer.isBuffer(queryVec) ? queryVec : vecToBlob(queryVec);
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

  /**
   * Chunks whose content contains every string in `needles` as a literal,
   * case-sensitive substring. Backs the lexical "uses" side of contract-edge
   * flow assembly (Phase 5): a chunk mentioning a declared route's static
   * segments (or an rpc/graphql leaf name) is a PROPOSED reference, not a
   * proven one — the caller decides how much to trust it (see flows.ts's
   * confidence tagging).
   *
   * FTS-prefiltered on the single longest alnum token per needle (cheap,
   * over-broad on purpose) before the exact substring check, so this stays
   * fast on a large index instead of scanning every chunk's content — the
   * same two-stage shape `bm25Search` already uses, just with a literal
   * verify pass instead of a relevance rank.
   */
  findChunksContainingAll(needles: string[], opts: { repoIds?: number[]; limit: number }): StoredChunk[] {
    if (needles.length === 0) return [];
    // Every alphanumeric run of each needle, not just its longest: FTS is the
    // only selective filter here, and "credits-home" reduced to `credits`
    // alone matches hundreds of chunks where `credits AND home` matches a
    // handful. Deduped, since needles routinely share words.
    const tokens = [
      ...new Set(needles.flatMap((n) => n.match(/[\p{L}\p{N}_]{2,}/gu) ?? [])),
    ];
    if (tokens.length === 0) return [];

    const match = tokens.map((t) => `"${t}"*`).join(" AND ");
    const scopeClause = opts.repoIds && opts.repoIds.length ? ` AND c.repo_id IN (${opts.repoIds.map(() => "?").join(",")})` : "";
    // The exact-substring test runs in SQL rather than over the fetched rows,
    // so LIMIT applies to rows that actually matched. Filtering afterwards
    // meant a capped, unordered candidate scan decided the answer: a needle
    // present in the index returned nothing whenever its chunk fell outside
    // the first N rows FTS happened to hand back. `instr` (not LIKE) keeps the
    // original case-sensitive `includes` semantics and needs no escaping.
    const instrClause = needles.map(() => ` AND instr(c.content, ?) > 0`).join("");
    let rows: any[];
    try {
      rows = this.db
        .prepare(
          `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM fts_chunks f
           JOIN chunks c ON c.id = f.rowid JOIN repos r ON r.id = c.repo_id
           WHERE fts_chunks MATCH ?${instrClause}${scopeClause}
           LIMIT ?`,
        )
        .all(match, ...needles, ...(opts.repoIds ?? []), opts.limit) as any[];
    } catch {
      return []; // malformed FTS expression after sanitization — treat as no matches
    }
    return rows.map((row) => this.rowToStoredChunk(row));
  }

  stats(): {
    repos: number;
    files: number;
    chunks: number;
    symbols: number;
    pending: number;
    model?: string;
    dims?: number;
    cache: { entries: number; bytes: number };
  } {
    const count = (t: string) =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    return {
      repos: count("repos"),
      files: count("files"),
      chunks: count("chunks"),
      symbols: count("symbols"),
      pending: this.pendingCount(),
      model: this.getMeta("embedding_model"),
      dims: this.dims || undefined,
      cache: this.cacheStats(),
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

  /**
   * Language composition of the indexed code, optionally scoped to a set of
   * repos. Measured over `chunks` rather than `files` because that is where the
   * language tag lives, and summed by line span rather than counted by chunk so
   * one 400-line class doesn't weigh the same as a 3-line helper.
   *
   * The chunker marks every emitted range `covered` before moving on, so chunk
   * line spans within a file do not overlap and the sum is a real line count —
   * of *indexed* lines, which is slightly under the file's total: sub-`minChars`
   * gaps are never emitted. That shortfall is uniform enough across languages to
   * leave the proportions honest, which is all this is used for.
   */
  languageStats(repoIds?: number[]): { language: string; files: number; lines: number }[] {
    if (repoIds && repoIds.length === 0) return [];
    const where = repoIds ? `WHERE repo_id IN (${repoIds.map(() => "?").join(",")})` : "";
    return this.db
      .prepare(
        `SELECT language,
                COUNT(DISTINCT file_id) AS files,
                SUM(end_line - start_line + 1) AS lines
           FROM chunks ${where}
          GROUP BY language
          ORDER BY lines DESC`,
      )
      .all(...(repoIds ?? [])) as { language: string; files: number; lines: number }[];
  }

  // ---- distinctiveness null sample -----------------------------------------

  /** Default sample size, sized against the resolution the plan documents (~0.2pp at 512). */
  static readonly DEFAULT_SAMPLE_SIZE = 512;

  /**
   * Repos with fewer embedded chunks than this get no per-repo sample and
   * fall back to the global one. Below it the percentile is too coarse to
   * mean anything (at 64 points each sampled chunk moves the score 1.6pp),
   * and a tiny same-repo null is noisier than a large global one.
   */
  static readonly MIN_REPO_SAMPLE = 64;

  /**
   * (Re)draw the fixed random samples the distinctiveness signal's null
   * distributions are computed against: one global sample, plus one per repo
   * with enough embedded chunks (see `MIN_REPO_SAMPLE`).
   *
   * The per-repo samples exist because the global one breaks on
   * heterogeneous stores: percentile-ranking a Kotlin hit against a sample
   * that is mostly unrelated Swift and TypeScript saturates every on-topic
   * hit at 1.0, which is how the phase 6 cross-corpus check found the signal
   * carrying zero information (AUC ~0.5) on real multi-repo stores while the
   * two-repo bench looked fine. Ranking a hit against its own repo's chunks
   * is what "does this stand out" was always supposed to mean.
   *
   * A no-op without vectors. Invalidated as a whole on a model swap (the
   * stored `vector_sample_model` tag stops matching, and every per-repo key
   * is redrawn with it — the tag is global, so a stale per-repo sample must
   * never survive a tag refresh). A repo embedded after the tag was written
   * gets its sample drawn by the next call.
   *
   * A stored sample is also redrawn when too few of its ids still exist. A
   * reindex that re-chunks a file deletes the old rows and inserts new ones
   * under new ids, so a sample drawn before it thins; a repo re-chunked in
   * full loses every id at once. The thinned null is not merely coarse —
   * `getEmbeddings` skips missing ids, so an emptied sample makes `zScore`
   * return 0 and `percentileRank` have nothing to rank against, and the repo
   * silently stops carrying distinctiveness bands and stops qualifying for
   * cross-repo related pairs. Nothing else invalidates it: the model tag is
   * unchanged and the key is non-empty, so without this check the repo stays
   * dark until an explicit reset.
   */
  ensureVectorSample(sampleSize: number = Store.DEFAULT_SAMPLE_SIZE): void {
    if (!this.vectorReady) return;
    const model = this.getMeta("embedding_model");
    if (!model) return;
    const fresh = this.getMeta("vector_sample_model") === model;

    if (!fresh || !this.getMeta("vector_sample_ids") || !this.sampleStillResolves("vector_sample_ids")) {
      const rows = this.db
        .prepare("SELECT chunk_id AS chunkId FROM vec_chunks ORDER BY RANDOM() LIMIT ?")
        .all(sampleSize) as { chunkId: bigint | number }[];
      if (rows.length === 0) return;
      this.setMeta("vector_sample_ids", JSON.stringify(rows.map((r) => Number(r.chunkId))));
      this.setMeta("vector_sample_model", model);
    }

    for (const repo of this.listRepos()) {
      const key = `vector_sample_ids:${repo.id}`;
      if (fresh && this.getMeta(key) && this.sampleStillResolves(key)) continue;
      const rows = this.db
        .prepare("SELECT chunk_id AS chunkId FROM vec_chunks WHERE repo_id = ? ORDER BY RANDOM() LIMIT ?")
        .all(BigInt(repo.id), sampleSize) as { chunkId: bigint | number }[];
      // Below the floor, clear rather than keep: an empty value reads as
      // "no per-repo sample" and routes the repo's hits to the global null.
      this.setMeta(key, rows.length >= Store.MIN_REPO_SAMPLE ? JSON.stringify(rows.map((r) => Number(r.chunkId))) : "");
    }
  }

  /**
   * Whether enough of a stored sample's ids still exist in `vec_chunks` for
   * the null it backs to mean anything. An explicitly-empty value (a repo
   * parked below `MIN_REPO_SAMPLE`) is not stale — it is a decision, and
   * redrawing it every call would just re-park it.
   *
   * Judged against `MIN_REPO_SAMPLE` rather than the drawn size, for the same
   * reason that floor exists: a sample that survived above it is coarser than
   * intended but still ranks, while below it the score stops carrying
   * information. Redrawing on any loss at all would re-sample on every
   * incremental index, which is churn for no gain.
   */
  private sampleStillResolves(key: string): boolean {
    const raw = this.getMeta(key);
    if (!raw) return true;
    let ids: unknown;
    try {
      ids = JSON.parse(raw);
    } catch {
      return false;
    }
    if (!Array.isArray(ids) || ids.length === 0) return true;
    const alive = this.db
      .prepare(`SELECT COUNT(*) AS n FROM vec_chunks WHERE chunk_id IN (${ids.map(() => "?").join(",")})`)
      .get(...ids.map((id) => BigInt(id as number))) as { n: bigint | number };
    return Number(alive.n) >= Math.min(Store.MIN_REPO_SAMPLE, ids.length);
  }

  /** The stored null-sample chunk ids for the current model, or undefined if not ready. */
  getVectorSampleIds(): number[] | undefined {
    return this.readSampleMeta("vector_sample_ids");
  }

  /**
   * The per-repo null-sample chunk ids for the current model, or undefined
   * when the repo has none (too small, not yet drawn, or model swapped) —
   * callers fall back to `getVectorSampleIds`.
   */
  getRepoVectorSampleIds(repoId: number): number[] | undefined {
    return this.readSampleMeta(`vector_sample_ids:${repoId}`);
  }

  private readSampleMeta(key: string): number[] | undefined {
    const model = this.getMeta("embedding_model");
    if (!model || this.getMeta("vector_sample_model") !== model) return undefined;
    const raw = this.getMeta(key);
    if (!raw) return undefined;
    try {
      const ids = JSON.parse(raw);
      return Array.isArray(ids) ? (ids as number[]) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Every embedded chunk id in scope (all repos, or the given ids), capped at
   * `limit`. Backs the local-fdr distinctiveness estimator's full-corpus scan.
   */
  allVectorChunkIds(repoIds: number[] | undefined, limit: number): number[] {
    if (!this.vectorReady) return [];
    if (!repoIds || repoIds.length === 0) {
      const rows = this.db.prepare("SELECT chunk_id AS chunkId FROM vec_chunks LIMIT ?").all(limit) as {
        chunkId: bigint | number;
      }[];
      return rows.map((r) => Number(r.chunkId));
    }
    const placeholders = repoIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT chunk_id AS chunkId FROM vec_chunks WHERE repo_id IN (${placeholders}) LIMIT ?`)
      .all(...repoIds.map((id) => BigInt(id)), limit) as { chunkId: bigint | number }[];
    return rows.map((r) => Number(r.chunkId));
  }

  /** Raw float32 embeddings for a set of chunk ids (the null sample's vectors). */
  getEmbeddings(chunkIds: number[]): Map<number, number[]> {
    const out = new Map<number, number[]>();
    if (chunkIds.length === 0 || !this.vectorReady) return out;
    for (const batch of chunked(chunkIds, 500)) {
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db
        .prepare(`SELECT chunk_id AS chunkId, embedding FROM vec_chunks WHERE chunk_id IN (${placeholders})`)
        .all(...batch.map((id) => BigInt(id))) as { chunkId: bigint; embedding: Buffer }[];
      for (const r of rows) {
        out.set(Number(r.chunkId), Array.from(new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4)));
      }
    }
    return out;
  }

  vacuum(): void {
    this.db.exec("VACUUM");
  }

  close(): void {
    this.db.close();
  }
}

/** Yield successive slices of `arr` of at most `size`. */
function* chunked<T>(arr: T[], size: number): Generator<T[]> {
  for (let i = 0; i < arr.length; i += size) yield arr.slice(i, i + size);
}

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

/**
 * Turn a free-text query into a safe FTS5 MATCH expression: split on
 * non-word characters and OR the terms as prefix matches. Avoids injection
 * of FTS operators from user/agent input.
 */
function toFtsQuery(query: string): string | null {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 1);
  if (terms.length === 0) return null;
  // Quote each term and add prefix match for better recall on identifiers.
  return terms.map((t) => `"${t}"*`).join(" OR ");
}
