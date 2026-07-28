import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { inspectHandles } from "../src/search/fused.js";
import { handleFor, encodeHandle } from "../src/search/handles.js";
import { formatInspect } from "../src/format.js";
import type { Chunk, CodeseekrConfig, SymbolDef, CallSite } from "../src/types.js";

// Batched inspect: resolves each handle independently, builds the SAME full
// block `search` would (source + 1-hop graph via buildBlock, unchanged), and
// never fails the whole batch over one bad handle.

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-inspect-")), "seekr.db");
}

function baseConfig(): CodeseekrConfig {
  return {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cs-inspect-data-")),
    search: {
      maxBlockLines: 80,
      distinctiveness: { estimator: "sample-tail", sampleSize: 512, thresholds: { high: 0.95, medium: 0.7 }, fullScanLimit: 50_000 },
      telemetry: { enabled: false, interleaveProb: 0 },
    },
  } as unknown as CodeseekrConfig;
}

function seededStore(): { store: Store; repoId: number } {
  const store = new Store(tmpDb());
  const repo = store.upsertRepo("app", "/repo");
  const chunkA: Chunk = { relPath: "a.ts", absPath: "/repo/a.ts", language: "typescript", startLine: 1, endLine: 3, symbol: "alpha", kind: "function_declaration", content: "function alpha() { beta(); }" };
  const chunkB: Chunk = { relPath: "b.ts", absPath: "/repo/b.ts", language: "typescript", startLine: 1, endLine: 3, symbol: "beta", kind: "function_declaration", content: "function beta() { return 1; }" };
  const symA: SymbolDef = { relPath: "a.ts", name: "alpha", namePath: "alpha", kind: "function_declaration", language: "typescript", startLine: 1, endLine: 3, signature: "function alpha()" };
  const symB: SymbolDef = { relPath: "b.ts", name: "beta", namePath: "beta", kind: "function_declaration", language: "typescript", startLine: 1, endLine: 3, signature: "function beta()" };
  const edge: CallSite = { relPath: "a.ts", calleeName: "beta", callerNamePath: "alpha", line: 1 };
  store.replaceFileChunks(repo.id, "a.ts", "ha", 1, [chunkA], { symbols: [symA], callEdges: [edge] });
  store.replaceFileChunks(repo.id, "b.ts", "hb", 1, [chunkB], { symbols: [symB], callEdges: [] });
  return { store, repoId: repo.id };
}

test("inspect resolves a valid handle to a full block with source and callers/callees", () => {
  const { store, repoId } = seededStore();
  try {
    const raw = handleFor(store, "app", repoId, "a.ts", 1, "alpha")!;
    const cfg = baseConfig();
    const [entry] = inspectHandles(store, cfg, [raw]);
    assert.equal(entry.status, "exact");
    assert.ok(entry.block);
    assert.equal(entry.block!.body, 'function alpha() { beta(); }');
    assert.equal(entry.block!.callees.length, 1);
    assert.equal(entry.block!.callees[0].name, "beta");
    assert.ok(entry.block!.callees[0].definition, "beta resolves to a local definition");
  } finally {
    store.close();
  }
});

test("inspect does not fail the whole batch when one handle is gone", () => {
  const { store, repoId } = seededStore();
  try {
    const good = handleFor(store, "app", repoId, "a.ts", 1, "alpha")!;
    const bad = encodeHandle({ repo: "app", relPath: "nope.ts", startLine: 99, symbolPath: "nothing", chunkHash8: "00000000" });
    const cfg = baseConfig();
    const entries = inspectHandles(store, cfg, [good, bad]);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].status, "exact");
    assert.ok(entries[0].block);
    assert.equal(entries[1].status, "gone");
    assert.equal(entries[1].block, undefined);
  } finally {
    store.close();
  }
});

test("inspect on a malformed handle string reports 'gone' without throwing", () => {
  const { store } = seededStore();
  try {
    const cfg = baseConfig();
    const entries = inspectHandles(store, cfg, ["not-a-handle-at-all"]);
    assert.equal(entries[0].status, "gone");
    assert.equal(entries[0].block, undefined);
  } finally {
    store.close();
  }
});

test("formatInspect renders resolved and unresolved entries without throwing", () => {
  const { store, repoId } = seededStore();
  try {
    const good = handleFor(store, "app", repoId, "a.ts", 1, "alpha")!;
    const bad = encodeHandle({ repo: "app", relPath: "nope.ts", startLine: 99, symbolPath: "nothing", chunkHash8: "00000000" });
    const cfg = baseConfig();
    const entries = inspectHandles(store, cfg, [good, bad]);
    const rendered = formatInspect(entries);
    assert.match(rendered, /exact/);
    assert.match(rendered, /gone/);
    assert.match(rendered, /alpha/);
  } finally {
    store.close();
  }
});

test("formatInspect on an empty batch is explicit, not blank", () => {
  assert.equal(formatInspect([]), "No handles given.");
});
