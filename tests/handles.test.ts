import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { encodeHandle, parseHandle, handleFor, resolveHandle } from "../src/search/handles.js";
import type { Chunk, SymbolDef } from "../src/types.js";

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-handles-")), "seekr.db");
}

function mkChunk(relPath: string, startLine: number, endLine: number, symbol: string, content: string): Chunk {
  return { relPath, absPath: `/repo/${relPath}`, language: "typescript", startLine, endLine, symbol, kind: "function_declaration", content };
}

function mkSymbol(relPath: string, name: string, namePath: string, startLine: number, endLine: number): SymbolDef {
  return { relPath, name, namePath, kind: "function_declaration", language: "typescript", startLine, endLine, signature: `function ${name}()` };
}

test("encodeHandle / parseHandle round-trip", () => {
  const h = { repo: "app", relPath: "src/a.ts", startLine: 12, symbolPath: "Auth.verify", chunkHash8: "abcd1234" };
  const raw = encodeHandle(h);
  assert.equal(raw, "app#src/a.ts@12:Auth.verify:abcd1234");
  assert.deepEqual(parseHandle(raw), h);
});

test("parseHandle rejects malformed input", () => {
  assert.equal(parseHandle("not-a-handle"), null);
  assert.equal(parseHandle("app#a.ts@0:foo:abcd1234"), null, "startLine must be >= 1");
  assert.equal(parseHandle("app#a.ts@12:foo:zzzz"), null, "hash must be 8 hex chars");
  assert.equal(parseHandle("app#a.ts@12:foo:ABCD1234"), null, "hash must be lowercase hex");
});

test("handleFor mints a handle from the stored chunk hash, or undefined without one", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("a.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const raw = handleFor(store, "app", repo.id, "a.ts", 1, "alpha");
    assert.ok(raw);
    const parsed = parseHandle(raw!)!;
    assert.equal(parsed.repo, "app");
    assert.equal(parsed.relPath, "a.ts");
    assert.equal(parsed.startLine, 1);
    assert.equal(parsed.symbolPath, "alpha");
    assert.equal(parsed.chunkHash8.length, 8);

    assert.equal(handleFor(store, "app", repo.id, "a.ts", 999, "nope"), undefined, "no chunk at that location");
  } finally {
    store.close();
  }
});

test("resolveHandle: exact location with a matching hash", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("a.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const raw = handleFor(store, "app", repo.id, "a.ts", 1, "alpha")!;
    const result = resolveHandle(store, raw);
    assert.equal(result.status, "exact");
    assert.equal(result.symbol?.namePath, "alpha");
  } finally {
    store.close();
  }
});

test("resolveHandle: same-line content changed -> 'changed', still resolves", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("a.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const staleHandle = encodeHandle({ repo: "app", relPath: "a.ts", startLine: 1, symbolPath: "alpha", chunkHash8: "00000000" });
    const result = resolveHandle(store, staleHandle);
    assert.equal(result.status, "changed");
    assert.equal(result.symbol?.namePath, "alpha");
  } finally {
    store.close();
  }
});

test("resolveHandle: line drift within the same file -> 'moved'", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    // Mint the handle as if alpha used to start at line 1...
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("a.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const original = handleFor(store, "app", repo.id, "a.ts", 1, "alpha")!;

    // ...then re-index the file with alpha pushed down to line 5 (same content, same hash).
    store.replaceFileChunks(
      repo.id,
      "a.ts",
      "h2",
      2,
      [mkChunk("a.ts", 1, 1, undefined as any, "// preamble"), mkChunk("a.ts", 5, 7, "alpha", "function alpha() {}")],
      { symbols: [mkSymbol("a.ts", "alpha", "alpha", 5, 7)], callEdges: [] },
    );

    const result = resolveHandle(store, original);
    assert.equal(result.status, "moved");
    assert.equal(result.symbol?.startLine, 5);
  } finally {
    store.close();
  }
});

test("resolveHandle: file moved -> resolved across the repo by symbol path, innermost wins on ambiguity", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "old.ts", "h1", 1, [mkChunk("old.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("old.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const original = handleFor(store, "app", repo.id, "old.ts", 1, "alpha")!;

    // File renamed: old.ts gone, new.ts has alpha (same content -> same hash).
    store.deleteFile(repo.id, "old.ts");
    store.replaceFileChunks(repo.id, "new.ts", "h2", 2, [mkChunk("new.ts", 10, 12, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("new.ts", "alpha", "alpha", 10, 12)],
      callEdges: [],
    });

    const result = resolveHandle(store, original);
    assert.equal(result.status, "moved");
    assert.equal(result.symbol?.relPath, "new.ts");
  } finally {
    store.close();
  }
});

test("resolveHandle: nothing left anywhere -> 'gone'", () => {
  const store = new Store(tmpDb());
  try {
    const repo = store.upsertRepo("app", "/repo");
    store.replaceFileChunks(repo.id, "a.ts", "h1", 1, [mkChunk("a.ts", 1, 3, "alpha", "function alpha() {}")], {
      symbols: [mkSymbol("a.ts", "alpha", "alpha", 1, 3)],
      callEdges: [],
    });
    const original = handleFor(store, "app", repo.id, "a.ts", 1, "alpha")!;
    store.deleteFile(repo.id, "a.ts");

    const result = resolveHandle(store, original);
    assert.equal(result.status, "gone");
  } finally {
    store.close();
  }
});

test("resolveHandle: unknown repo -> 'gone'", () => {
  const store = new Store(tmpDb());
  try {
    const result = resolveHandle(store, "nope#a.ts@1:alpha:00000000");
    assert.equal(result.status, "gone");
  } finally {
    store.close();
  }
});

test("resolveHandle: malformed handle -> 'gone', no parsed field", () => {
  const store = new Store(tmpDb());
  try {
    const result = resolveHandle(store, "garbage");
    assert.equal(result.status, "gone");
    assert.equal(result.parsed, undefined);
  } finally {
    store.close();
  }
});
