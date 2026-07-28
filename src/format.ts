import type { SearchResult, RepoResults } from "./index.js";
import type { FusedResult, FusedBlock, FusedFileGroup, InspectEntry, RelatedRef } from "./search/fused.js";
import type { Flow, FlowMember } from "./search/flows.js";
import { style, plain, GLYPH, type Styler } from "./ui/style.js";

export interface FormatOptions {
  /** How many top hits to render with their full source body. Rest get a preview. */
  fullCount?: number;
  /** Lines of preview shown for non-full hits. */
  snippetLines?: number;
}

/**
 * Render search hits compactly: the top `fullCount` hits carry their full chunk
 * (an AST chunk is usually the whole answer, so no follow-up file read is
 * needed); the rest are previewed to a few lines. This keeps a search's output
 * roughly flat instead of dumping every full chunk. Pass `--full` to render
 * every hit in full.
 */
export function formatResults(
  query: string,
  results: SearchResult[],
  opts: FormatOptions = {},
): string {
  if (results.length === 0) return `No results for "${query}".`;
  const fullCount = opts.fullCount ?? 2;
  const snippetLines = opts.snippetLines ?? 4;
  return results
    .map((r, i) => {
      const head =
        `${i + 1}. ${r.repoName}/${r.relPath}:${r.startLine}-${r.endLine}` +
        (r.symbol ? ` — ${r.symbol}` : "") +
        ` [${r.language} ${r.kind}] (score ${r.score.toFixed(4)}, id ${r.id})`;
      const body = i < fullCount ? r.content : preview(r.content, snippetLines);
      return `${head}\n${fence(body, r.language)}`;
    })
    .join("\n\n");
}

/** Render per-repo grouped results with a section header per repo. */
export function formatPerRepoResults(
  query: string,
  grouped: RepoResults[],
  full: boolean,
): string {
  const nonEmpty = grouped.filter((g) => g.results.length > 0);
  if (nonEmpty.length === 0) return `No results for "${query}".`;
  return grouped
    .map(({ repo, results }) => {
      const header = `## ${repo.name}`;
      if (results.length === 0) return `${header}\nNo results.`;
      const opts = full ? { fullCount: results.length } : {};
      return `${header}\n\n${formatResults(query, results, opts)}`;
    })
    .join("\n\n---\n\n");
}

/**
 * Render a fused search result. Two distinct renderings share the same data:
 *
 * - `color: false` (pipes, tests, agents) — the **output contract**: the dim
 *   boilerplate line, a size summary, then blocks as Markdown (`## file`,
 *   `### symbol`, and under `full` language-tagged code fences with a
 *   line-number gutter). This layout is byte-identical to what agents consume
 *   and must not drift; under `full`, "treat each block as a Read" is literal.
 *
 * - `color: true` (interactive TTY) — a **human dashboard** that drops the raw
 *   Markdown syntax (no literal `##`/`###`/```` ``` ````) in favor of the same
 *   visual vocabulary as the indexing dashboard: `›` arrows, dim `·`
 *   separators, cyan repo accents, bold symbol names, and a fence-free
 *   line-number gutter. Denser and easier to scan; never fed to an agent.
 *
 * Every block leads with a whole `repo/path:line` anchor rather than a bare
 * line range. Composing that anchor from the file header was work the reader
 * had to redo per block, and readers that skipped it cited unfalsifiable
 * ranges — so the renderer pays the handful of tokens and emits it outright.
 *
 * In both, 1-hop graph refs render as short bullet lists (one ref per line,
 * never comma run-ons) and locations inside the block's own file collapse to
 * `(this file:N)` so long repo paths are never repeated.
 */
export function formatFused(res: FusedResult, opts: { color?: boolean } = {}): string {
  if (res.files.length === 0) return `No results for "${res.query}".`;
  return opts.color ? formatFusedPretty(res) : formatFusedPlain(res);
}

/**
 * Render a batched `inspect` result: one entry per requested handle, in the
 * order given. A resolved handle renders its full block (source + 1-hop
 * graph, same shape as a default `search` block); an unresolved one is just
 * its status line — partial resolution is not an error, so nothing here
 * treats it as one.
 */
export function formatInspect(entries: InspectEntry[], opts: { color?: boolean } = {}): string {
  if (entries.length === 0) return "No handles given.";
  const pretty = Boolean(opts.color);
  const c = pretty ? style : plain;
  const sections = entries.map((e) => {
    const statusLine = pretty
      ? `${c.dim(GLYPH.arrow)} ${c.bold(e.handle)}${c.dim(` · ${e.status}`)}`
      : c.dim(`${e.handle} — ${e.status}`);
    if (!e.block || !e.repo || !e.relPath) return statusLine;
    const b = e.block;
    const f: FusedFileGroup = { repo: e.repo, relPath: e.relPath, absPath: e.absPath ?? "", blocks: [b] };
    const lines = [statusLine, c.dim(`${anchor(f, b)} · ${b.language} ${b.kind} · ${span(b)}`)];
    lines.push(...formatVia(b, f, c, pretty));
    if (b.body !== undefined) {
      lines.push(pretty ? numberedBody(b.body, b.startLine, c) : numberedFence(b.body, b.language, b.startLine, c));
    }
    if (b.truncated) {
      lines.push(pretty ? `  ${c.yellow(GLYPH.warn)} ${c.dim(b.truncated.hint)}` : c.yellow(`${GLYPH.warn} ${b.truncated.hint}`));
    }
    lines.push(...formatBlockRefs(b, f, c, pretty));
    return lines.join("\n");
  });
  return [c.dim(inspectSummary(entries)), ...sections].join("\n\n");
}

function inspectSummary(entries: InspectEntry[]): string {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.status, (counts.get(e.status) ?? 0) + 1);
  const parts = [...counts.entries()].map(([status, n]) => `${n} ${status}`);
  return `${entries.length} ${plural(entries.length, "handle")}: ${parts.join(", ")}`;
}

export const FLOWS_CONTRACT =
  "Cross-repo flows: contract tokens (routes/RPCs/GraphQL ops/schema types) declared in one repo and referenced in another. `declares` locations are the schema source itself; `uses` locations are a LEXICAL match — application code containing the token's static segments, not a proven call site. distinctiveness-style caution applies: a use entry is a proposal to verify, not an established fact.";

/** Render the ranked flow list: one section per flow, declares before uses, both sorted by repo then path. */
export function formatFlows(flows: Flow[], opts: { color?: boolean } = {}): string {
  if (flows.length === 0) return "No cross-repo flows found.";
  const c = opts.color ? style : plain;
  const head = [c.dim(FLOWS_CONTRACT), c.dim(`${flows.length} ${plural(flows.length, "flow")} found`)];
  const sections = flows.map((f) => {
    const lines = [
      `${c.bold(f.handle)} ${c.dim(`[${f.kind}]`)}`,
      c.dim(`spans: ${f.repos.join(", ")} · score ${f.score.toFixed(1)}`),
    ];
    if (f.declares.length > 0) {
      lines.push(c.dim("declares:"));
      for (const m of f.declares) lines.push(c.dim(`  ${GLYPH.arrow} ${memberLoc(m)}`));
    }
    if (f.uses.length > 0) {
      lines.push(c.dim("uses (proposed):"));
      for (const m of f.uses) lines.push(c.dim(`  ${GLYPH.arrow} ${memberLoc(m)}`));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}

function memberLoc(m: FlowMember): string {
  return `${m.repo}/${m.relPath}:${m.line}`;
}

/** One block plus the file group it lives in — the unit the renderers walk. */
interface RepoEntry {
  f: FusedFileGroup;
  b: FusedBlock;
}

interface RepoGroup {
  repo: string;
  matches: RepoEntry[];
  callers: RepoEntry[];
  callees: RepoEntry[];
  mixed: RepoEntry[];
}

/**
 * Regroup the file-grouped payload for rendering: one section per repo (in
 * rank order of each repo's first appearance), matches split from the
 * traversed context by the role the engine derived from provenance. Hop
 * distance stays visible per block via `tier`; the sections carry direction,
 * which is the part a reader actually acts on.
 */
function groupByRepo(res: FusedResult): RepoGroup[] {
  const byRepo = new Map<string, RepoGroup>();
  const out: RepoGroup[] = [];
  for (const f of res.files) {
    let g = byRepo.get(f.repo);
    if (!g) {
      g = { repo: f.repo, matches: [], callers: [], callees: [], mixed: [] };
      byRepo.set(f.repo, g);
      out.push(g);
    }
    for (const b of f.blocks) {
      const entry = { f, b };
      if (b.hop === 0) g.matches.push(entry);
      else if (b.role === "caller") g.callers.push(entry);
      else if (b.role === "callee") g.callees.push(entry);
      else g.mixed.push(entry);
    }
  }
  return out;
}

const SECTIONS: Array<{ key: keyof Omit<RepoGroup, "repo">; label: string }> = [
  { key: "matches", label: "matches" },
  { key: "callers", label: "callers — code that calls these" },
  { key: "callees", label: "calls — code these call" },
  { key: "mixed", label: "related — mixed call lineage" },
];

/** The cross-repo related pairs, one line each. Same wording in both renderings. */
function formatRelated(res: FusedResult, c: Styler, pretty: boolean): string[] {
  if (!res.related || res.related.length === 0) return [];
  const pad = pretty ? "  " : "";
  const one = (x: RelatedRef) => `${x.symbol ?? x.relPath} (${x.repo}/${x.relPath}:${x.startLine})`;
  return res.related.map((r) =>
    c.dim(
      `${pad}related: ${one(r.a)} ${GLYPH.approx} ${one(r.b)} · ${
        r.band === "high" ? "strongly related" : "possibly related"
      }`,
    ),
  );
}

/** Agent/pipe rendering: stable Markdown, the treat-as-Read output contract. */
function formatFusedPlain(res: FusedResult): string {
  const c = plain;
  const blockCount = res.files.reduce((s, f) => s + f.blocks.length, 0);
  const head: string[] = [c.dim(res.contract)];
  if (res.degraded) head.push(c.yellow(`[degraded: ${res.degraded}] ${res.hint ?? ""}`));
  head.push(c.dim(summary(res, blockCount)));
  head.push(...formatRelated(res, c, false));

  const sections = groupByRepo(res).map((g) => {
    const lines: string[] = [c.cyan(`## ${g.repo}`)];
    for (const { key, label } of SECTIONS) {
      const entries = g[key];
      if (entries.length === 0) continue;
      lines.push("");
      lines.push(c.bold(`**${label}**`));
      for (const { f, b } of entries) {
        lines.push("");
        lines.push(c.bold(`### ${b.symbol ?? "(top-level)"}`));
        lines.push(c.dim(`${anchor(f, b)} · ${b.language} ${b.kind} · ${span(b)} · ${tier(b)}`));
        lines.push(...formatVia(b, f, c, false));
        lines.push(...formatPreviewFields(b, c, false));
        if (b.body !== undefined) lines.push(numberedFence(b.body, b.language, b.startLine, c));
        if (b.truncated) lines.push(c.yellow(`${GLYPH.warn} ${b.truncated.hint}`));
        lines.push(...formatBlockRefs(b, f, c, false));
      }
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}

/**
 * The per-block tier marker. A mixed bundle means the contract line cannot
 * speak for every block, so each one says for itself whether it carries source
 * — this is the token an agent keys off before claiming to know what a symbol
 * does. `hop` doubles as the provenance summary: 0 is a direct match, ≥1 was
 * pulled in by traversal, and `×N` counts the seeds converging on it.
 */
function tier(b: FusedBlock): string {
  const origin = b.hop === 0 ? "match" : `hop ${b.hop}`;
  const converge = b.reachedBy > 1 ? ` ×${b.reachedBy}` : "";
  // distinctiveness bands how unusual this seed's similarity is against a
  // random-chunk baseline — not a probability of relevance, so it's labeled
  // "distinctiveness", never "confidence" or "%".
  const distinct = b.band ? ` · distinctiveness ${b.band}` : "";
  return `${b.body === undefined ? "[outline]" : "source"} · ${origin}${converge}${distinct}`;
}

/**
 * Why a traversed symbol is here: the edge that pulled it in. Without this a
 * subgraph reads as an unexplained pile of symbols, and the caller cannot tell
 * a load-bearing collaborator from an incidental one.
 */
function formatVia(b: FusedBlock, f: FusedFileGroup, c: Styler, pretty: boolean): string[] {
  if (b.via.length === 0) return [];
  const pad = pretty ? "  " : "";
  return b.via.map((v) =>
    c.dim(
      `${pad}via: ${v.direction === "calls" ? "calls" : "called by"} ${v.from}` +
        ` (${v.fromRelPath === f.relPath ? `this file:${v.line}` : `${v.fromRelPath}:${v.line}`})`,
    ),
  );
}

/**
 * The size line. It reports what the bundle *is* — how many symbols, grown
 * from how many seeds, over how many hops, and how many carry source — because
 * with a tiered bundle "5 blocks" alone no longer tells the reader whether it
 * is holding code or anchors.
 */
function summary(res: FusedResult, blockCount: number): string {
  const sourced = res.files.reduce(
    (s, f) => s + f.blocks.filter((b) => b.body !== undefined).length,
    0,
  );
  const parts = [
    `${blockCount} ${plural(blockCount, "symbol")} across ${res.files.length} ${plural(res.files.length, "file")}`,
    `${res.seeds} ${plural(res.seeds, "seed")}, depth ${res.depth}`,
    `${sourced}/${blockCount} with source`,
  ];
  return parts.join(" · ");
}

/** Whole `repo/path:line` anchor — copy-pasteable, no composition required. */
function anchor(f: FusedFileGroup, b: FusedBlock): string {
  return `${f.repo}/${f.relPath}:${b.startLine}`;
}

/** `lines A-B (N lines)`, or just the line when the block is one line long. */
function span(b: FusedBlock): string {
  const n = b.endLine - b.startLine + 1;
  return n === 1 ? `line ${b.startLine}` : `lines ${b.startLine}-${b.endLine} (${n} lines)`;
}

/** Interactive TTY rendering: a scannable dashboard, no raw Markdown syntax. */
function formatFusedPretty(res: FusedResult): string {
  const c = style;
  const dot = `  ${c.dim(GLYPH.dot)}  `;
  const blockCount = res.files.reduce((s, f) => s + f.blocks.length, 0);

  const sourced = res.files.reduce(
    (s, f) => s + f.blocks.filter((b) => b.body !== undefined).length,
    0,
  );
  const head: string[] = [
    `${c.cyan(c.bold("codeseekr"))}${dot}${c.bold(String(blockCount))} ${c.dim(plural(blockCount, "symbol"))}` +
      `${dot}${c.bold(String(res.files.length))} ${c.dim(plural(res.files.length, "file"))}` +
      `${dot}${c.dim(`${res.seeds} ${plural(res.seeds, "seed")}, depth ${res.depth}`)}` +
      `${dot}${c.dim(`${sourced}/${blockCount} with source`)}`,
    c.dim(
      sourced === 0
        ? "symbol map only — no source; Read an anchor or re-run with --full"
        : sourced === blockCount
          ? "verbatim on-disk source — each block is a Read already performed"
          : "assembled subgraph — fenced blocks are Reads already performed, [outline] blocks are anchors only",
    ),
  ];
  if (res.degraded) head.push(c.yellow(`${GLYPH.warn} degraded: ${res.degraded} ${res.hint ?? ""}`.trimEnd()));
  head.push(...formatRelated(res, c, true));

  const sections = groupByRepo(res).map((g) => {
    const countBits = [
      `${g.matches.length} ${plural(g.matches.length, "match", "matches")}`,
      g.callers.length > 0 ? `${g.callers.length} ${plural(g.callers.length, "caller")}` : null,
      g.callees.length > 0 ? `${g.callees.length} ${plural(g.callees.length, "call")}` : null,
      g.mixed.length > 0 ? `${g.mixed.length} related` : null,
    ].filter((x): x is string => x !== null);
    const lines: string[] = [
      `${c.dim(GLYPH.arrow)} ${c.cyan(c.bold(g.repo))}${dot}${c.dim(countBits.join(" · "))}`,
    ];
    for (const { key, label } of SECTIONS) {
      const entries = g[key];
      if (entries.length === 0) continue;
      lines.push("");
      lines.push(`  ${c.dim(label.toUpperCase())}`);
      for (const { f, b } of entries) {
        lines.push("");
        // The block names its own file: with repo-level sections there is no
        // per-file header to lean on anymore.
        lines.push(
          `  ${c.bold(b.symbol ?? "(top-level)")}${dot}` +
            `${c.dim(`${b.language} ${b.kind}`)}${dot}${c.dim(`${f.relPath}:${b.startLine}`)}` +
            `${dot}${c.dim(span(b))}${dot}${c.dim(tier(b))}`,
        );
        lines.push(...formatVia(b, f, c, true));
        lines.push(...formatPreviewFields(b, c, true));
        if (b.body !== undefined) lines.push(numberedBody(b.body, b.startLine, c));
        if (b.truncated) lines.push(`  ${c.yellow(GLYPH.warn)} ${c.dim(b.truncated.hint)}`);
        lines.push(...formatBlockRefs(b, f, c, true));
      }
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}

/**
 * Preview-mode-only fields: which retriever(s) surfaced a seed, its short
 * span/signature, and its follow-up handle. The signature snippet is a piped
 * contract field (agents scan it before spending an inspect); the pretty TTY
 * view drops it — a human previewing wants a scannable list, and the snippet
 * reads as source they'd then wrongly trust.
 */
function formatPreviewFields(b: FusedBlock, c: Styler, pretty: boolean): string[] {
  const lines: string[] = [];
  const pad = pretty ? "  " : "";
  if (b.evidence && b.evidence.length > 0) lines.push(c.dim(`${pad}evidence: ${b.evidence.join(", ")}`));
  if (!pretty && b.preview !== undefined) lines.push(c.dim(`${pad}${b.preview}`));
  if (b.handle) lines.push(c.dim(`${pad}handle: ${b.handle}`));
  return lines;
}

/**
 * The graph refs under a fused block: one bullet per ref, grouped by label.
 * `pretty` colors the group labels (green when covered) and indents to sit
 * under the block; plain keeps the flush, uncolored contract layout.
 */
function formatBlockRefs(b: FusedBlock, f: FusedFileGroup, c: Styler, pretty: boolean): string[] {
  const loc = (relPath: string, line: number): string =>
    relPath === f.relPath ? `this file:${line}` : `${relPath}:${line}`;
  const pad = pretty ? "  " : "";
  const label = (text: string): string => c.dim(`${pad}${text}`);
  const item = (text: string): string => c.dim(`${pad}  ${GLYPH.arrow} ${text}`);
  const lines: string[] = [];

  if (b.callers.length > 0) {
    const total = b.callers.reduce((s, x) => s + x.count, 0);
    lines.push(label(`called by (${total})`));
    for (const x of b.callers) {
      lines.push(
        item(`${x.callerNamePath ?? "<top-level>"} (${loc(x.relPath, x.line)}${x.count > 1 ? ` ×${x.count}` : ""})`),
      );
    }
  }
  if (b.symbol) {
    if (b.coverage.covered) {
      lines.push(pretty ? `${pad}${c.green(GLYPH.ok)} ${c.dim("covered by")}` : label("covered by"));
      for (const t of b.coverage.tests) {
        lines.push(item(`${t.callerNamePath ?? "<top-level>"} (${loc(t.relPath, t.line)})`));
      }
    } else {
      lines.push(label("no covering tests found"));
    }
  }
  if (b.callees.length > 0) {
    lines.push(label("calls"));
    for (const x of b.callees) {
      lines.push(
        item(x.definition ? `${x.name} (${loc(x.definition.relPath, x.definition.startLine)})` : `${x.name} (external)`),
      );
    }
  }
  if (b.definitions.length > 0) {
    lines.push(label("also defined"));
    for (const d of b.definitions) {
      lines.push(item(`${d.namePath} (${loc(d.relPath, d.startLine)})`));
    }
  }
  return lines;
}

/** Fenced body with a right-aligned line-number gutter, like Read tool output. */
function numberedFence(body: string, language: string, startLine: number, c: Styler): string {
  const lines = body.split("\n");
  const width = String(startLine + lines.length - 1).length;
  const numbered = lines
    .map((line, i) => c.dim(`${String(startLine + i).padStart(width)} │ `) + line)
    .join("\n");
  return "```" + language + "\n" + numbered + "\n```";
}

/** Fence-free line-number gutter for the pretty TTY view (indented under block). */
function numberedBody(body: string, startLine: number, c: Styler): string {
  const lines = body.split("\n");
  const width = String(startLine + lines.length - 1).length;
  return lines
    .map((line, i) => `  ${c.dim(`${String(startLine + i).padStart(width)} │`)} ${line}`)
    .join("\n");
}

function plural(n: number, word: string, plate?: string): string {
  return n === 1 ? word : (plate ?? `${word}s`);
}

/** First `n` lines of content, with an elision marker when truncated. */
export function preview(content: string, n: number): string {
  const lines = content.split("\n");
  if (lines.length <= n) return content;
  return lines.slice(0, n).join("\n") + `\n… +${lines.length - n} more lines (use --full to expand)`;
}

/** Wrap content in a language-tagged Markdown code fence. */
export function fence(content: string, language: string): string {
  return "```" + language + "\n" + content + "\n```";
}
