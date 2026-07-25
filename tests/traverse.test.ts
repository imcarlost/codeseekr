import { test } from "node:test";
import assert from "node:assert/strict";
import { traverse, type Seed } from "../src/search/traverse.js";
import type { Store } from "../src/storage/store.js";
import type { SearchResult, StoredSymbol } from "../src/types.js";

// Traversal is the part that replaced ranking as the thing that has to be
// right. These tests pin the three properties the design rests on: it reaches
// both directions in one pass, convergence outranks a lone strong seed, and it
// refuses to follow an edge it cannot resolve.

const REPO = { id: 1, name: "app" };

interface Spec {
  /** `namePath` → `[relPath, startLine, endLine]`. */
  symbols: Record<string, [string, number, number]>;
  /** `[callerNamePath, calleeLeafName, line]`. Callee may be undefined locally. */
  edges: [string, string, number][];
}

function makeStore(spec: Spec): Store {
  const symbols: StoredSymbol[] = Object.entries(spec.symbols).map(
    ([namePath, [relPath, startLine, endLine]], i) => ({
      id: i + 1,
      repoId: REPO.id,
      repoName: REPO.name,
      relPath,
      absPath: `/app/${relPath}`,
      name: namePath.split(".").pop()!,
      namePath,
      kind: "function",
      language: "typescript",
      startLine,
      endLine,
    }),
  );
  const byNamePath = new Map(symbols.map((s) => [s.namePath, s]));

  return {
    getCallEdgesInRange: (_repoId: number, relPath: string, start: number, end: number, limit: number) => {
      const owner = symbols.find((s) => s.relPath === relPath && s.startLine === start && s.endLine === end);
      if (!owner) return [];
      return spec.edges
        .filter(([caller]) => caller === owner.namePath)
        .slice(0, limit)
        .map(([, calleeName, line]) => ({ calleeName, line }));
    },
    getSymbolsByName: (name: string, _repoIds: number[] | undefined, limit: number) =>
      symbols.filter((s) => s.name === name || s.namePath === name).slice(0, limit),
    getCallersOf: (callee: string, _repoIds: number[] | undefined, limit: number) =>
      spec.edges
        .filter(([, calleeName]) => calleeName === callee)
        .slice(0, limit)
        .map(([callerNamePath, , line]) => ({
          repoId: REPO.id,
          repoName: REPO.name,
          callerNamePath,
          relPath: byNamePath.get(callerNamePath)!.relPath,
          absPath: `/app/${byNamePath.get(callerNamePath)!.relPath}`,
          line,
          count: 1,
        })),
    querySymbols: ({ pattern, limit }: { pattern?: string; limit: number }) =>
      symbols.filter((s) => s.name === pattern || s.namePath === pattern).slice(0, limit),
  } as unknown as Store;
}

/** A seed pinned to an existing symbol, at the given retrieval score. */
function seedOn(store: Store, namePath: string, score: number): Seed {
  const symbol = store.getSymbolsByName(namePath.split(".").pop()!, [REPO.id], 5)[0];
  const hit: SearchResult = {
    id: symbol.id,
    repoId: symbol.repoId,
    repoName: symbol.repoName,
    relPath: symbol.relPath,
    absPath: symbol.absPath,
    language: symbol.language,
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    kind: symbol.kind,
    symbol: symbol.namePath,
    content: "",
    score,
  } as SearchResult;
  return { hit, symbol };
}

const OPTS = { depth: 2, fanout: 8, decay: 0.55, budget: 20, docPenalty: 0.55, testPenalty: 0.4 };

/** A → B → C, plus a caller H of A. */
const CHAIN: Spec = {
  symbols: {
    handler: ["api.ts", 1, 5],
    login: ["auth.ts", 1, 5],
    issueToken: ["auth.ts", 10, 15],
    persistToken: ["db.ts", 1, 5],
  },
  edges: [
    ["handler", "login", 2],
    ["login", "issueToken", 3],
    ["issueToken", "persistToken", 12],
  ],
};

test("traverse reaches callees and callers in one pass", () => {
  const store = makeStore(CHAIN);
  const nodes = traverse(store, [seedOn(store, "login", 1)], OPTS);
  const names = nodes.map((n) => n.symbol!.namePath);

  assert.ok(names.includes("login"), "the seed itself");
  assert.ok(names.includes("issueToken"), "one hop downstream");
  assert.ok(names.includes("handler"), "one hop upstream");
  assert.ok(names.includes("persistToken"), "two hops downstream");
});

test("traverse states the edge each symbol arrived on, from that symbol's side", () => {
  // Rendered as "via: calls X" / "via: called by X", so the perspective has to
  // be the node's own or every line reads backwards.
  const store = makeStore(CHAIN);
  const nodes = traverse(store, [seedOn(store, "login", 1)], OPTS);
  const byName = new Map(nodes.map((n) => [n.symbol!.namePath, n]));

  assert.deepEqual(byName.get("login")!.via, [], "a seed has no incoming edge");
  assert.equal(byName.get("issueToken")!.via[0].direction, "called-by");
  assert.equal(byName.get("issueToken")!.via[0].from, "login");
  assert.equal(byName.get("handler")!.via[0].direction, "calls");
  assert.equal(byName.get("handler")!.via[0].from, "login");
});

test("depth bounds the walk; depth 0 returns the seeds untouched", () => {
  const store = makeStore(CHAIN);
  const seeds = [seedOn(store, "login", 1)];

  assert.deepEqual(
    traverse(store, seeds, { ...OPTS, depth: 0 }).map((n) => n.symbol!.namePath),
    ["login"],
  );
  const one = traverse(store, seeds, { ...OPTS, depth: 1 }).map((n) => n.symbol!.namePath);
  assert.ok(one.includes("issueToken"));
  assert.ok(!one.includes("persistToken"), "two hops away is out of range at depth 1");
});

test("convergence outranks a single strong seed", () => {
  // The failure mode this fixes: `shared` is what the question is really about,
  // but no retriever ranks it because it is named nothing like the query. Two
  // seeds routing through it must beat one seed that leads nowhere.
  const store = makeStore({
    symbols: {
      alpha: ["a.ts", 1, 5],
      beta: ["b.ts", 1, 5],
      shared: ["shared.ts", 1, 5],
      lonely: ["c.ts", 1, 5],
      dangler: ["c.ts", 10, 15],
    },
    edges: [
      ["alpha", "shared", 2],
      ["beta", "shared", 2],
      ["lonely", "dangler", 11],
    ],
  });
  const nodes = traverse(
    store,
    [seedOn(store, "alpha", 0.5), seedOn(store, "beta", 0.5), seedOn(store, "lonely", 0.9)],
    { ...OPTS, depth: 1 },
  );
  const byName = new Map(nodes.map((n) => [n.symbol!.namePath, n]));

  assert.equal(byName.get("shared")!.reachedBy, 2, "two distinct seeds route through it");
  assert.equal(byName.get("dangler")!.reachedBy, 1);
  assert.ok(
    byName.get("shared")!.score > byName.get("dangler")!.score,
    "converged inflow accumulates; a lone hop off a stronger seed does not",
  );
});

test("a parent's outflow is split across its edges, so hubs cannot outrank seeds", () => {
  // Without out-degree normalization every neighbour got a full copy of the
  // parent's decayed score, so a symbol touching N things injected N × decay
  // times its own weight. On the bench that put three `__init__` methods above
  // every seed and dropped the share of answers arriving with source to 78%.
  const store = makeStore({
    symbols: {
      broad: ["broad.ts", 1, 5],
      n1: ["n.ts", 1, 5],
      n2: ["n.ts", 10, 15],
      n3: ["n.ts", 20, 25],
      n4: ["n.ts", 30, 35],
      quiet: ["quiet.ts", 1, 5],
      only: ["quiet.ts", 10, 15],
    },
    edges: [
      ["broad", "n1", 2],
      ["broad", "n2", 3],
      ["broad", "n3", 4],
      ["broad", "n4", 5],
      ["quiet", "only", 2],
    ],
  });
  const nodes = traverse(store, [seedOn(store, "broad", 1), seedOn(store, "quiet", 1)], {
    ...OPTS,
    depth: 1,
  });
  const byName = new Map(nodes.map((n) => [n.symbol!.namePath, n]));

  assert.ok(
    byName.get("broad")!.score > byName.get("n1")!.score,
    "a seed must outrank the crowd of symbols it happens to touch",
  );
  assert.ok(
    byName.get("only")!.score > byName.get("n1")!.score,
    "one edge off an equal seed carries more weight than one of four",
  );
  const spread = ["n1", "n2", "n3", "n4"].reduce((s, n) => s + byName.get(n)!.score, 0);
  assert.ok(
    Math.abs(spread - byName.get("only")!.score) < 1e-9,
    "both seeds emit the same total outflow regardless of how many edges they have",
  );
});

test("a cycle terminates and each symbol appears once", () => {
  const store = makeStore({
    symbols: { a: ["a.ts", 1, 5], b: ["b.ts", 1, 5] },
    edges: [
      ["a", "b", 2],
      ["b", "a", 2],
    ],
  });
  const nodes = traverse(store, [seedOn(store, "a", 1)], { ...OPTS, depth: 3 });
  assert.deepEqual(
    nodes.map((n) => n.symbol!.namePath).sort(),
    ["a", "b"],
    "a mutual-recursion cycle yields two nodes, not an unbounded walk",
  );
});

test("an unresolvable callee is not followed", () => {
  // `send` has two equally plausible definitions in unrelated modules, so
  // resolveCallee declines to pick. Guessing here is how a traversal ends up
  // in a module the question was never about.
  const store = makeStore({
    symbols: {
      caller: ["x/one.ts", 1, 5],
      "mailer.send": ["y/mail.ts", 1, 5],
      "socket.send": ["z/net.ts", 1, 5],
    },
    edges: [["caller", "send", 2]],
  });
  const nodes = traverse(store, [seedOn(store, "caller", 1)], OPTS);
  assert.deepEqual(nodes.map((n) => n.symbol!.namePath), ["caller"]);
});

test("budget caps the subgraph, keeping the highest-scoring symbols", () => {
  const store = makeStore(CHAIN);
  const nodes = traverse(store, [seedOn(store, "login", 1)], { ...OPTS, budget: 2 });
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].symbol!.namePath, "login", "the seed outranks its decayed neighbours");
  assert.ok(nodes[0].score >= nodes[1].score, "results come back in score order");
});

test("budget scales with depth so a wider walk is not thrown away at the same cap", async () => {
  const { budgetFor } = await import("../src/search/fused.js");
  assert.equal(budgetFor(12, 2, 2, 5), 12, "at the configured depth, the configured budget");
  assert.equal(budgetFor(12, 2, 3, 5), 18, "depth 3 asks for more of the graph");
  assert.equal(budgetFor(12, 2, 1, 5), 12, "a shallower walk is not penalised further");
  assert.equal(budgetFor(12, 2, 2, 20), 20, "limit is always a floor");
});

test("a gap seed with no enclosing symbol is returned but not expanded", () => {
  const store = makeStore(CHAIN);
  const [seed] = [seedOn(store, "login", 1)];
  const gapSeed: Seed = { hit: { ...seed.hit, symbol: undefined }, symbol: undefined };
  const nodes = traverse(store, [gapSeed], OPTS);
  assert.equal(nodes.length, 1, "a file header has no call graph to walk from");
  assert.equal(nodes[0].hop, 0);
});
