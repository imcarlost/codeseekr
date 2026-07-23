import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/storage/store.js";
import { buildCallerGraph } from "../src/search/graph.js";
import type { Chunk, SymbolDef, CallSite } from "../src/types.js";

// Caller-graph traversal guarantees: chain expansion honors depth with an
// honest frontier marker, cycles terminate as `repeat`, ambiguous leafs are
// not expanded, and the perNode/maxNodes caps flag truncation. All of it is
// pure query-time work over call_edges/symbols — no schema involved.

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-graph-")), "seekr.db");
}

function mkSymbol(relPath: string, name: string, namePath = name): SymbolDef {
  return { relPath, name, namePath, kind: "function_declaration", language: "typescript", startLine: 1, endLine: 9, signature: `function ${name}()` };
}

function mkEdge(relPath: string, callee: string, caller?: string, line = 5): CallSite {
  return { relPath, calleeName: callee, callerNamePath: caller, line };
}

function seed(store: Store, symbols: SymbolDef[], callEdges: CallSite[]) {
  const repo = store.upsertRepo("demo", "/repo");
  const byFile = new Map<string, { symbols: SymbolDef[]; callEdges: CallSite[] }>();
  for (const s of symbols) {
    if (!byFile.has(s.relPath)) byFile.set(s.relPath, { symbols: [], callEdges: [] });
    byFile.get(s.relPath)!.symbols.push(s);
  }
  for (const e of callEdges) {
    if (!byFile.has(e.relPath)) byFile.set(e.relPath, { symbols: [], callEdges: [] });
    byFile.get(e.relPath)!.callEdges.push(e);
  }
  let i = 0;
  for (const [relPath, structural] of byFile) {
    store.replaceFileChunks(repo.id, relPath, `h${i++}`, 1, [] as Chunk[], structural);
  }
  return repo;
}

test("chain expands to depth and marks the frontier only when more exists", () => {
  const store = new Store(tmpDb());
  try {
    // embed ← encode ← indexFile ← main (main has no callers)
    const repo = seed(
      store,
      [mkSymbol("a.ts", "embed"), mkSymbol("b.ts", "encode"), mkSymbol("c.ts", "indexFile"), mkSymbol("d.ts", "main")],
      [
        mkEdge("b.ts", "embed", "encode"),
        mkEdge("c.ts", "encode", "indexFile"),
        mkEdge("d.ts", "indexFile", "main"),
      ],
    );
    const g = buildCallerGraph(store, "embed", { repoIds: [repo.id], depth: 2 });
    assert.equal(g.roots.length, 1);
    assert.equal(g.roots[0].callerNamePath, "encode");
    assert.equal(g.roots[0].depth, 1);
    const indexFile = g.roots[0].children[0];
    assert.equal(indexFile.callerNamePath, "indexFile");
    assert.equal(indexFile.stop, "depth", "frontier node with real callers beyond it");
    assert.equal(indexFile.children.length, 0);

    // Depth 3 reaches main, which genuinely has no callers → no stop marker.
    const g3 = buildCallerGraph(store, "embed", { repoIds: [repo.id], depth: 3 });
    const main = g3.roots[0].children[0].children[0];
    assert.equal(main.callerNamePath, "main");
    assert.equal(main.stop, undefined, "true root is unmarked");
    assert.equal(g3.nodes, 3);
    assert.equal(g3.truncated, false);
  } finally {
    store.close();
  }
});

test("cycles terminate as repeat, including direct self-recursion", () => {
  const store = new Store(tmpDb());
  try {
    // ping ← pong ← ping (mutual recursion), plus fib ← fib (self).
    const repo = seed(
      store,
      [mkSymbol("a.ts", "ping"), mkSymbol("a.ts", "pong"), mkSymbol("b.ts", "fib")],
      [
        mkEdge("a.ts", "ping", "pong"),
        mkEdge("a.ts", "pong", "ping"),
        mkEdge("b.ts", "fib", "fib"),
      ],
    );
    const g = buildCallerGraph(store, "ping", { repoIds: [repo.id], depth: 4 });
    const pong = g.roots[0];
    assert.equal(pong.callerNamePath, "pong");
    const backToPing = pong.children[0];
    assert.equal(backToPing.callerNamePath, "ping");
    assert.equal(backToPing.stop, "repeat", "cycle closed instead of re-walked");

    const fib = buildCallerGraph(store, "fib", { repoIds: [repo.id], depth: 4 });
    assert.equal(fib.roots[0].callerNamePath, "fib");
    assert.equal(fib.roots[0].stop, "repeat", "self-recursion shows once, unexpanded");
  } finally {
    store.close();
  }
});

test("ambiguous caller leafs are shown but not expanded", () => {
  const store = new Store(tmpDb());
  try {
    // `run` has 4 definitions (> default cap 3); its own caller must NOT appear.
    const repo = seed(
      store,
      [
        mkSymbol("a.ts", "target"),
        mkSymbol("r1.ts", "run", "JobA.run"),
        mkSymbol("r2.ts", "run", "JobB.run"),
        mkSymbol("r3.ts", "run", "JobC.run"),
        mkSymbol("r4.ts", "run", "JobD.run"),
      ],
      [
        mkEdge("r1.ts", "target", "JobA.run"),
        mkEdge("x.ts", "run", "scheduler"), // would be depth 2 if expanded
      ],
    );
    const g = buildCallerGraph(store, "target", { repoIds: [repo.id], depth: 3 });
    const run = g.roots[0];
    assert.equal(run.callerNamePath, "JobA.run");
    assert.equal(run.stop, "ambiguous");
    assert.equal(run.definitions, 4);
    assert.equal(run.children.length, 0, "ambiguity blocks the next hop");
  } finally {
    store.close();
  }
});

test("perNode and maxNodes caps flag truncation", () => {
  const store = new Store(tmpDb());
  try {
    const symbols = [mkSymbol("t.ts", "target")];
    const edges: CallSite[] = [];
    for (let i = 0; i < 8; i++) {
      symbols.push(mkSymbol(`c${i}.ts`, `caller${i}`));
      edges.push(mkEdge(`c${i}.ts`, "target", `caller${i}`));
    }
    const repo = seed(store, symbols, edges);

    const g = buildCallerGraph(store, "target", { repoIds: [repo.id], depth: 1, perNode: 3 });
    assert.equal(g.roots.length, 3, "perNode caps the caller groups");
    assert.equal(g.truncated, true);

    const g2 = buildCallerGraph(store, "target", { repoIds: [repo.id], depth: 1, perNode: 8, maxNodes: 2 });
    assert.equal(g2.nodes, 2, "maxNodes bounds the whole graph");
    assert.equal(g2.truncated, true);
  } finally {
    store.close();
  }
});

test("dotted input filters definitions but traverses on the leaf", () => {
  const store = new Store(tmpDb());
  try {
    const repo = seed(
      store,
      [mkSymbol("a.ts", "embed", "MlxEmbedder.embed"), mkSymbol("b.ts", "embed", "StubEmbedder.embed")],
      [mkEdge("c.ts", "embed", "indexAll")],
    );
    const g = buildCallerGraph(store, "MlxEmbedder.embed", { repoIds: [repo.id] });
    assert.equal(g.callee, "embed");
    assert.deepEqual(g.definitions.map((d) => d.namePath), ["MlxEmbedder.embed"], "dotted filter on definitions");
    assert.equal(g.roots.length, 1, "call edges still matched by leaf");
    assert.equal(g.roots[0].callerNamePath, "indexAll");
  } finally {
    store.close();
  }
});
