import type { SearchResult, RepoResults } from "./index.js";
import type { FusedResult, FusedBlock, FusedFileGroup } from "./search/fused.js";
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

/** Agent/pipe rendering: stable Markdown, the treat-as-Read output contract. */
function formatFusedPlain(res: FusedResult): string {
  const c = plain;
  const blockCount = res.files.reduce((s, f) => s + f.blocks.length, 0);
  const head: string[] = [c.dim(res.contract)];
  if (res.degraded) head.push(c.yellow(`[degraded: ${res.degraded}] ${res.hint ?? ""}`));
  head.push(
    c.dim(
      `${blockCount} ${plural(blockCount, "block")} across ${res.files.length} ${plural(res.files.length, "file")}` +
        ` · ${res.outline ? "outline" : "full"}`,
    ),
  );

  const sections = res.files.map((f) => {
    const lines: string[] = [c.cyan(`## ${f.repo}/${f.relPath}`)];
    for (const b of f.blocks) {
      lines.push("");
      lines.push(c.bold(`### ${b.symbol ?? "(top-level)"}`));
      lines.push(c.dim(`${anchor(f, b)} · ${b.language} ${b.kind} · ${span(b)}`));
      if (b.body !== undefined) lines.push(numberedFence(b.body, b.language, b.startLine, c));
      if (b.truncated) lines.push(c.yellow(`${GLYPH.warn} ${b.truncated.hint}`));
      lines.push(...formatBlockRefs(b, f, c, false));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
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

  const head: string[] = [
    `${c.cyan(c.bold("codeseekr"))}${dot}${c.bold(String(blockCount))} ${c.dim(plural(blockCount, "block"))}` +
      `${dot}${c.bold(String(res.files.length))} ${c.dim(plural(res.files.length, "file"))}` +
      `${dot}${c.dim(res.outline ? "outline" : "full")}`,
    c.dim(
      res.outline
        ? "symbol map only — no source; Read an anchor or re-run with --full"
        : "verbatim on-disk source — each block is a Read already performed",
    ),
  ];
  if (res.degraded) head.push(c.yellow(`${GLYPH.warn} degraded: ${res.degraded} ${res.hint ?? ""}`.trimEnd()));

  const sections = res.files.map((f) => {
    // Repo name pops (cyan bold); the path recedes (dim), like the dashboard's
    // "bold repo · dim rest" header.
    const lines: string[] = [`${c.dim(GLYPH.arrow)} ${c.cyan(c.bold(f.repo))}${c.dim("/" + f.relPath)}`];
    for (const b of f.blocks) {
      lines.push("");
      lines.push(
        `  ${c.bold(b.symbol ?? "(top-level)")}${dot}` +
          `${c.dim(`${b.language} ${b.kind}`)}${dot}${c.dim(`${f.relPath}:${b.startLine}`)}` +
          `${dot}${c.dim(span(b))}`,
      );
      if (b.body !== undefined) lines.push(numberedBody(b.body, b.startLine, c));
      if (b.truncated) lines.push(`  ${c.yellow(GLYPH.warn)} ${c.dim(b.truncated.hint)}`);
      lines.push(...formatBlockRefs(b, f, c, true));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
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

function plural(n: number, word: string): string {
  return n === 1 ? word : `${word}s`;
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
