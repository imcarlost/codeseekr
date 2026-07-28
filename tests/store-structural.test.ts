import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Store, STRUCTURAL_VERSION } from "../src/storage/store.js";
import type { Chunk, SymbolDef, CallSite } from "../src/types.js";

// Store-level guarantees of the phase split: the new replaceFileChunks writes
// structural rows without embeddings; pending is derived (anti-join, D1);
// cascade deletes clear symbols/call_edges; migration is idempotent and marks
// pre-upgrade rows as needing a re-parse (D5); D7 seeding copies vec blobs
// byte-identical into the cache.

const DIMS = 4;

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-store-")), "seekr.db");
}

function mkChunk(relPath: string, i: number, symbol?: string): Chunk {
  return {
    relPath,
    absPath: `/repo/${relPath}`,
    language: "typescript",
    startLine: i * 10 + 1,
    endLine: i * 10 + 9,
    symbol,
    kind: "function_declaration",
    content: `function body ${relPath} ${i}`,
  };
}

function mkSymbol(relPath: string, name: string, namePath = name): SymbolDef {
  return { relPath, name, namePath, kind: "function_declaration", language: "typescript", startLine: 1, endLine: 9, signature: `function ${name}()` };
}

function mkEdge(relPath: string, callee: string, caller?: string, line = 5): CallSite {
  return { relPath, calleeName: callee, callerNamePath: caller, line };
}

function blob(seed: number): Buffer {
  return Buffer.from(new Float32Array(Array.from({ length: DIMS }, (_, j) => seed + j / 10)).buffer);
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

test("replaceFileChunks writes chunks + symbols + call_edges without embeddings", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 0, "alpha")], {
      symbols: [mkSymbol("a.ts", "alpha")],
      callEdges: [mkEdge("a.ts", "beta", "alpha")],
    });
    const syms = store.querySymbols({ limit: 10 });
    assert.equal(syms.length, 1);
    assert.equal(syms[0].name, "alpha");
    assert.equal(syms[0].absPath, "/repo/a.ts");
    const callers = store.getCallersOf("beta", [repo.id], 10);
    assert.equal(callers.length, 1);
    assert.equal(callers[0].callerNamePath, "alpha");
    assert.equal(callers[0].absPath, "/repo/a.ts");
    // No vec table yet: not embedded, everything pending.
    assert.equal(store.hasVectors, false);
    assert.equal(store.pendingCount(), 1);
  } finally {
    store.close();
  }
});

test("pending anti-join: all pending before, drained by insertEmbeddings (D1)", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 0), mkChunk("a.ts", 1)], {
      symbols: [],
      callEdges: [],
    });
    // vec table absent — all chunks pending by definition.
    assert.equal(store.pendingChunkIds().length, 2);

    store.ensureVectorTable(DIMS, "stub-model");
    const ids = store.pendingChunkIds(repo.id);
    assert.equal(ids.length, 2, "still pending after table creation");

    store.insertEmbeddings([{ chunkId: ids[0], repoId: repo.id, embedding: blob(1) }]);
    assert.deepEqual(store.pendingChunkIds(repo.id), [ids[1]], "anti-join drains as vec rows land");

    store.insertEmbeddings([{ chunkId: ids[1], repoId: repo.id, embedding: blob(2) }]);
    assert.equal(store.pendingCount(), 0);
  } finally {
    store.close();
  }
});

test("deleteFile cascades symbols and call_edges off the files row (D4)", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 0)], {
      symbols: [mkSymbol("a.ts", "alpha")],
      callEdges: [mkEdge("a.ts", "beta", "alpha")],
    });
    store.deleteFile(repo.id, "a.ts");
    assert.equal(store.querySymbols({ limit: 10 }).length, 0, "symbols cascaded");
    assert.equal(store.getCallersOf("beta", undefined, 10).length, 0, "call_edges cascaded");
  } finally {
    store.close();
  }
});

test("removeRepo cascades structural rows too", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 0)], {
      symbols: [mkSymbol("a.ts", "alpha")],
      callEdges: [mkEdge("a.ts", "beta")],
    });
    store.removeRepo(repo.id);
    assert.equal(store.querySymbols({ limit: 10 }).length, 0);
    assert.equal(store.hasStructuralData(), false);
  } finally {
    store.close();
  }
});

test("migration is idempotent and a NULL structural_version counts as pre-upgrade (D5)", () => {
  const dbFile = tmpDb();
  let store = new Store(dbFile);
  const repo = store.upsertRepo("demo", "/repo");
  store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 0)], { symbols: [], callEdges: [] });
  // Simulate a row written by a pre-structural binary (D8: old inserts leave
  // the column NULL).
  store.db.prepare("UPDATE files SET structural_version = NULL").run();
  store.close();

  // Re-open twice: initSchema must tolerate the column already existing.
  store = new Store(dbFile);
  store.close();
  store = new Store(dbFile);
  try {
    const state = store.getFileState(repo.id);
    const row = state.get("a.ts");
    assert.ok(row, "file row survives reopen");
    assert.equal(row.structuralVersion, null, "pre-upgrade rows read as NULL");
    // The changed-file predicate the indexer applies: NULL must count as below
    // CURRENT (this pins the COALESCE semantics of D5).
    assert.ok((row.structuralVersion ?? 0) < STRUCTURAL_VERSION, "NULL counts as changed");
    // A fresh write stamps the current version.
    store.replaceFileChunks(repo.id, "a.ts", "h2", 2, [mkChunk("a.ts", 0)], { symbols: [], callEdges: [] });
    assert.equal(store.getFileState(repo.id).get("a.ts")!.structuralVersion, STRUCTURAL_VERSION);
  } finally {
    store.close();
  }
});

test("D7 seeding copies vec blobs byte-identical into embed_cache, once", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    const chunk = mkChunk("a.ts", 0, "alpha");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [chunk], { symbols: [], callEdges: [] });
    store.ensureVectorTable(DIMS, "stub-model");
    const [id] = store.pendingChunkIds();
    const original = blob(7);
    store.insertEmbeddings([{ chunkId: id, repoId: repo.id, embedding: original }]);

    const rebuild = (relPath: string, symbol: string | undefined, content: string) =>
      `${relPath} :: ${symbol ?? ""}\n${content}`;
    const seeded = store.seedEmbedCacheFrom("stub-model", rebuild, sha256);
    assert.equal(seeded, 1, "one vec row seeded");

    const hash = sha256(rebuild(chunk.relPath, chunk.symbol, chunk.content));
    const cached = store.getCachedEmbeddings("stub-model", [hash]);
    assert.ok(cached.has(hash), "cache hit under the rebuilt text hash");
    assert.ok(cached.get(hash)!.equals(original), "blob byte-identical to the vec row");

    // Guarded by the meta flag: a second call is a no-op.
    assert.equal(store.seedEmbedCacheFrom("stub-model", rebuild, sha256), 0);
  } finally {
    store.close();
  }
});

test("getCachedEmbeddings treats a dims mismatch as a miss", () => {
  const store = new Store(tmpDb());
  try {
    store.ensureVectorTable(DIMS, "stub-model");
    store.putCachedEmbeddings("stub-model", [
      { hash: "good", dims: DIMS, embedding: blob(1) },
      { hash: "stale", dims: DIMS + 4, embedding: Buffer.alloc((DIMS + 4) * 4) },
    ]);
    const out = store.getCachedEmbeddings("stub-model", ["good", "stale"]);
    assert.ok(out.has("good"));
    assert.ok(!out.has("stale"), "retired-model dims must not poison inserts");
  } finally {
    store.close();
  }
});

test("querySymbols filters by pattern (exact vs LIKE), kind, and path glob", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [], {
      symbols: [
        mkSymbol("a.ts", "verifyJwt", "AuthService.verifyJwt"),
        mkSymbol("a.ts", "verifyPin", "AuthService.verifyPin"),
        { ...mkSymbol("a.ts", "AuthService"), kind: "class_declaration" },
      ],
      callEdges: [],
    });
    store.replaceFileChunks(repo.id, "lib/b.ts", "h2", 1, [], {
      symbols: [mkSymbol("lib/b.ts", "helper")],
      callEdges: [],
    });
    assert.equal(store.querySymbols({ pattern: "verifyJwt", limit: 10 }).length, 1, "exact leaf");
    assert.equal(store.querySymbols({ pattern: "AuthService.verifyJwt", limit: 10 }).length, 1, "exact namePath");
    assert.equal(store.querySymbols({ pattern: "verify%", limit: 10 }).length, 2, "LIKE pattern");
    // `_` alone must NOT switch to LIKE: snake_case lookups stay exact.
    store.replaceFileChunks(repo.id, "c.py", "h3", 1, [], {
      symbols: [mkSymbol("c.py", "get_user"), mkSymbol("c.py", "getXuser")],
      callEdges: [],
    });
    assert.deepEqual(
      store.querySymbols({ pattern: "get_user", limit: 10 }).map((s) => s.name),
      ["get_user"],
      "underscore is literal in exact mode (getXuser must not match)",
    );
    // With % present it IS a LIKE pattern, where `_` regains its single-char
    // wildcard meaning: get_use% matches get_user AND getXuser.
    assert.equal(store.querySymbols({ pattern: "get_use%", limit: 10 }).length, 2, "% enables LIKE (with _ as wildcard)");
    assert.equal(store.querySymbols({ kind: "class_declaration", limit: 10 }).length, 1);
    assert.equal(store.querySymbols({ pathGlob: "lib/*", limit: 10 }).length, 1);
  } finally {
    store.close();
  }
});

// `signature` was written and printed but never searched, so a concept that
// only ever appears as a parameter name was unfindable: Swift's
// `func set(machId: String)` is indexed under the name `set`. Searching it is
// safe ONLY in %-mode — exact mode is the fast path callee/caller resolution
// runs on, and a signature match there would make resolution fuzzy.

function swiftSymbol(relPath: string, name: string, signature: string): SymbolDef {
  return { relPath, name, namePath: name, kind: "function_declaration", language: "swift", startLine: 1, endLine: 9, signature };
}

function swiftProperty(relPath: string, name: string, signature: string): SymbolDef {
  return { relPath, name, namePath: name, kind: "property_declaration", language: "swift", startLine: 1, endLine: 1, signature };
}

test("a %-pattern matches signatures; exact mode still does not", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("ios", "/ios");
    store.replaceFileChunks(repo.id, "App/AccountManager.swift", "h1", 1, [], {
      symbols: [swiftSymbol("App/AccountManager.swift", "set", "func set(machId: String)")],
      callEdges: [],
    });
    store.replaceFileChunks(repo.id, "App/Other.swift", "h2", 1, [], {
      symbols: [swiftSymbol("App/Other.swift", "unrelated", "func unrelated()")],
      callEdges: [],
    });

    const hits = store.querySymbols({ pattern: "%machId%", limit: 10 });
    assert.deepEqual(hits.map((s) => s.name), ["set"], "found via signature, not name");

    // Exact mode must not widen: `set` still resolves by name only, and a
    // signature-only term matches nothing at all.
    assert.deepEqual(store.querySymbols({ pattern: "machId", limit: 10 }), []);
    assert.deepEqual(store.querySymbols({ pattern: "set", limit: 10 }).map((s) => s.name), ["set"]);
  } finally {
    store.close();
  }
});

test("rankByRelevance puts src before test, and name matches before signature-only ones", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("ios", "/ios");
    // Alphabetically the fixture sorts first, so under the old
    // `ORDER BY rel_path` a tight limit returned only test blobs. Signature
    // matching makes that worse (one measured repo: 183 new matches, 122 of
    // them tests), which is why F3 could not ship without this.
    store.replaceFileChunks(repo.id, "AppTests/MachIdFixtures.swift", "h1", 1, [], {
      symbols: [swiftSymbol("AppTests/MachIdFixtures.swift", "stub", "func stub(machId: String)")],
      callEdges: [],
    });
    store.replaceFileChunks(repo.id, "zApp/AccountManager.swift", "h2", 1, [], {
      symbols: [swiftSymbol("zApp/AccountManager.swift", "set", "func set(machId: String)")],
      callEdges: [],
    });
    store.replaceFileChunks(repo.id, "zApp/MachIdStore.swift", "h3", 1, [], {
      symbols: [swiftSymbol("zApp/MachIdStore.swift", "machIdValue", "var machIdValue: String")],
      callEdges: [],
    });

    const ranked = store.querySymbols({ pattern: "%machId%", limit: 10, rankByRelevance: true });
    assert.deepEqual(
      ranked.map((s) => s.name),
      ["machIdValue", "set", "stub"],
      "src name-match, then src signature-match, then the test fixture",
    );
    // Without the flag the cap is decided alphabetically, which is the defect.
    assert.equal(
      store.querySymbols({ pattern: "%machId%", limit: 1 })[0].relPath,
      "AppTests/MachIdFixtures.swift",
    );
    assert.equal(
      store.querySymbols({ pattern: "%machId%", limit: 1, rankByRelevance: true })[0].relPath,
      "zApp/MachIdStore.swift",
      "relevance ordering happens inside the LIMIT, not after it",
    );
  } finally {
    store.close();
  }
});

test("rankByRelevance ranks callables above the fields that merely carry the name", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("ios", "/ios");
    // The shape that motivated the kind tier: a concept's name is a field on
    // every DTO that carries it, while the code that *writes* it is a function
    // whose own name says nothing (`func set(machId:)` is indexed as `set`).
    // Name-match-first alone fills the limit with data holders — measured at
    // rank 161 of 339 on a real repo, past any sane limit.
    for (const [i, dto] of ["ContactDTO", "ProfileDTO", "CardDTO"].entries()) {
      store.replaceFileChunks(repo.id, `App/${dto}.swift`, `d${i}`, 1, [], {
        symbols: [swiftProperty(`App/${dto}.swift`, "machId", "let machId: String")],
        callEdges: [],
      });
    }
    // Sorts last alphabetically and matches only on its signature: the two
    // things that previously buried it.
    store.replaceFileChunks(repo.id, "App/zAccountManager.swift", "w", 1, [], {
      symbols: [swiftSymbol("App/zAccountManager.swift", "set", "func set(machId: String)")],
      callEdges: [],
    });

    const ranked = store.querySymbols({ pattern: "%machId%", limit: 10, rankByRelevance: true });
    assert.equal(ranked.length, 4, "every match is still returned");
    assert.equal(
      ranked[0].namePath,
      "set",
      "the callable outranks three name-matching fields despite matching only on signature",
    );
    assert.deepEqual(
      ranked.slice(1).map((s) => s.relPath),
      ["App/CardDTO.swift", "App/ContactDTO.swift", "App/ProfileDTO.swift"],
      "fields keep their stable path order below it",
    );
    // The whole point is surviving a tight cap, not just sorting nicely.
    assert.equal(
      store.querySymbols({ pattern: "%machId%", limit: 1, rankByRelevance: true })[0].namePath,
      "set",
    );
  } finally {
    store.close();
  }
});

test("preferRelPath keeps the same-file definition inside the limit", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("ios", "/ios");
    // Six definitions of one leaf, the caller's own file sorting last. With a
    // fetch limit of 5 (CALLEE_DEF_FETCH) the same-file rule in resolveCallee
    // never even sees it, so the edge is dropped as unresolvable.
    for (const p of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "z.ts"]) {
      store.replaceFileChunks(repo.id, p, `h-${p}`, 1, [], {
        symbols: [mkSymbol(p, "set")],
        callEdges: [],
      });
    }
    assert.ok(
      !store.getSymbolsByName("set", [repo.id], 5).some((s) => s.relPath === "z.ts"),
      "baseline: alphabetical truncation loses it",
    );
    const preferred = store.getSymbolsByName("set", [repo.id], 5, "z.ts");
    assert.equal(preferred[0].relPath, "z.ts", "same-file candidate floated to the top");
    assert.equal(preferred.length, 5, "limit semantics unchanged");
  } finally {
    store.close();
  }
});

test("getCallersOf groups by (caller, file) and orders by call-site count", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [], {
      symbols: [],
      callEdges: [
        mkEdge("a.ts", "embed", "light", 5),
        mkEdge("a.ts", "embed", "heavy", 10),
        mkEdge("a.ts", "embed", "heavy", 20),
        mkEdge("a.ts", "embed", "heavy", 30),
      ],
    });
    const groups = store.getCallersOf("embed", [repo.id], 10);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].callerNamePath, "heavy", "most call sites first");
    assert.equal(groups[0].count, 3);
    assert.equal(groups[0].line, 10, "first call line of the group");
    assert.equal(groups[1].callerNamePath, "light");
  } finally {
    store.close();
  }
});

test("getCallEdgesInRange dedupes by callee within the line window", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("demo", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [], {
      symbols: [],
      callEdges: [
        mkEdge("a.ts", "log", "fn", 2),
        mkEdge("a.ts", "log", "fn", 4),
        mkEdge("a.ts", "save", "fn", 6),
        mkEdge("a.ts", "outside", "other", 99),
      ],
    });
    const edges = store.getCallEdgesInRange(repo.id, "a.ts", 1, 10, 10);
    assert.deepEqual(edges.map((e) => e.calleeName).sort(), ["log", "save"]);
    assert.equal(edges.find((e) => e.calleeName === "log")!.line, 2, "first occurrence wins");
  } finally {
    store.close();
  }
});

test("a wide span is sampled across its whole range, not truncated to its head", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("ios", "/ios");
    // The shape of a DI registry: one symbol spanning 1226-2994 with a true
    // out-degree far above the fanout budget. `ORDER BY line LIMIT 8` answered
    // "what does this call" with whatever sat nearest line 1226.
    const callEdges = Array.from({ length: 60 }, (_, i) =>
      mkEdge("DI.swift", `Callee${String(i).padStart(2, "0")}`, "registerUseCases", 1226 + i * 29),
    );
    store.replaceFileChunks(repo.id, "DI.swift", "h1", 1, [], { symbols: [], callEdges });

    const edges = store.getCallEdgesInRange(repo.id, "DI.swift", 1226, 2994, 8);
    assert.equal(edges.length, 8);
    assert.deepEqual(
      edges.map((e) => e.line),
      [...edges.map((e) => e.line)].sort((a, b) => a - b),
      "still returned in line order",
    );
    assert.equal(edges[0].line, 1226, "the span's first edge is kept");
    assert.equal(edges[7].line, 1226 + 59 * 29, "and so is its last");
    assert.ok(
      edges[1].line > 1226 + 29,
      `sampled, not a contiguous prefix (got ${edges.map((e) => e.line).join(",")})`,
    );

    // Deterministic: traversal output has to be stable across runs.
    assert.deepEqual(edges, store.getCallEdgesInRange(repo.id, "DI.swift", 1226, 2994, 8));
  } finally {
    store.close();
  }
});

test("a span with fewer distinct callees than the limit is returned untouched", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/app");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [], {
      symbols: [],
      callEdges: [
        mkEdge("a.ts", "first", "fn", 2),
        mkEdge("a.ts", "second", "fn", 4),
        mkEdge("a.ts", "third", "fn", 6),
      ],
    });
    assert.deepEqual(
      store.getCallEdgesInRange(repo.id, "a.ts", 1, 10, 8).map((e) => e.calleeName),
      ["first", "second", "third"],
      "the ordinary function is unaffected by striding",
    );
    // limit 1 degenerates to the first edge rather than dividing by zero.
    assert.deepEqual(
      store.getCallEdgesInRange(repo.id, "a.ts", 1, 10, 1).map((e) => e.calleeName),
      ["first"],
    );
  } finally {
    store.close();
  }
});

test("pending anti-join stays fast at ~100k chunks (PLAN risk check)", (t) => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("big", "/big");
    const TOTAL = 100_000;

    // Bypass replaceFileChunks: one files row, then bulk chunk inserts via a
    // prepared statement in a single transaction. FTS/symbols/call_edges are
    // irrelevant to the anti-join, so they are skipped to keep the test fast.
    const fileInfo = store.db
      .prepare(
        `INSERT INTO files(repo_id, rel_path, hash, mtime, indexed_at, structural_version)
         VALUES(?, ?, ?, ?, ?, ?)`,
      )
      .run(repo.id, "big.ts", "h", 1, Date.now(), STRUCTURAL_VERSION);
    const fileId = Number(fileInfo.lastInsertRowid);
    const insChunk = store.db.prepare(
      `INSERT INTO chunks(repo_id, file_id, rel_path, language, start_line, end_line, symbol, kind, content)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: number[] = [];
    store.db.transaction(() => {
      for (let i = 0; i < TOTAL; i++) {
        const info = insChunk.run(repo.id, fileId, "big.ts", "typescript", i + 1, i + 1, null, "function_declaration", `body ${i}`);
        ids.push(Number(info.lastInsertRowid));
      }
    })();

    // Embed every other chunk with a fake blob, so the pending set is large
    // and interleaved (no contiguous-range shortcut for the anti-join).
    store.ensureVectorTable(DIMS, "stub-model");
    const vec = blob(1);
    const embedded = ids.filter((_, i) => i % 2 === 0);
    store.insertEmbeddings(embedded.map((chunkId) => ({ chunkId, repoId: repo.id, embedding: vec })));

    const expected = ids.filter((_, i) => i % 2 === 1);
    const t0 = performance.now();
    const pending = store.pendingChunkIds(repo.id);
    const elapsed = performance.now() - t0;
    t.diagnostic(`anti-join over ${TOTAL} chunks (${embedded.length} embedded): ${elapsed.toFixed(0)}ms`);

    assert.equal(pending.length, expected.length);
    assert.deepEqual(new Set(pending), new Set(expected), "exact remainder of un-embedded ids");
    assert.ok(elapsed < 2000, `anti-join took ${elapsed.toFixed(0)}ms, expected < 2000ms`);

    // The unscoped variant (no repo filter) must agree.
    assert.equal(store.pendingCount(), expected.length);
  } finally {
    store.close();
  }
});

test("hasStructuralData distinguishes empty vs populated, per repo", () => {
  const store = new Store(tmpDb());
  try {
    const a = store.upsertRepo("a", "/a");
    const b = store.upsertRepo("b", "/b");
    // Chunks but no symbols — the pre-upgrade shape.
    store.replaceFileChunks(a.id, "x.ts", "h", 1, [mkChunk("x.ts", 0)], { symbols: [], callEdges: [] });
    assert.equal(store.hasStructuralData(), false);
    assert.equal(store.hasStructuralData([a.id]), false);

    store.replaceFileChunks(b.id, "y.ts", "h", 1, [], { symbols: [mkSymbol("y.ts", "fn")], callEdges: [] });
    assert.equal(store.hasStructuralData(), true);
    assert.equal(store.hasStructuralData([b.id]), true);
    assert.equal(store.hasStructuralData([a.id]), false, "scoped to the symbol-less repo");
  } finally {
    store.close();
  }
});
