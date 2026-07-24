import type { SearchResult, RepoResults } from "./index.js";
import type { ContextBundle } from "./search/context.js";
import type { FusedResult, FusedBlock, FusedFileGroup } from "./search/fused.js";
import { style, plain, GLYPH, type Styler } from "./ui/style.js";

export interface FormatOptions {
  /** How many top hits to render with their full source body. Rest get a preview. */
  fullCount?: number;
  /** Lines of preview shown for non-full hits. */
  snippetLines?: number;
}

/** Slim agent-facing shape for `--json` output: only fields agents act on. */
export interface JsonResult {
  relPath: string;
  absPath: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  kind: string;
  language: string;
  /** Full chunk body when `--full` is passed; otherwise a snippet. */
  content: string;
}

/** Project a SearchResult to the slim JSON shape agents consume. */
export function toJsonResult(r: SearchResult, opts: { full?: boolean; snippetLines?: number } = {}): JsonResult {
  const out: JsonResult = {
    relPath: r.relPath,
    absPath: r.absPath,
    startLine: r.startLine,
    endLine: r.endLine,
    kind: r.kind,
    language: r.language,
    content: opts.full ? r.content : preview(r.content, opts.snippetLines ?? 4),
  };
  if (r.symbol) out.symbol = r.symbol;
  return out;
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
 * Render a `codeseekr context` bundle as text: each hit's snippet (or full
 * body), then one `called by (n):` line and one `calls:` line. Bounded by
 * construction — refs are one line each and never carry bodies.
 */
export function formatContext(bundle: ContextBundle, opts: { full?: boolean; snippetLines?: number } = {}): string {
  if (bundle.hits.length === 0) return `No results for "${bundle.query}".`;
  const snippetLines = opts.snippetLines ?? 4;
  const sections = bundle.hits.map(({ hit, definitions, callers, callees, truncated }, i) => {
    const head =
      `${i + 1}. ${hit.repoName}/${hit.relPath}:${hit.startLine}-${hit.endLine}` +
      (hit.symbol ? ` — ${hit.symbol}` : "") +
      ` [${hit.language} ${hit.kind}]`;
    const body = fence(opts.full ? hit.content : preview(hit.content, snippetLines), hit.language);
    const lines: string[] = [head, body];
    if (definitions.length > 0) {
      const more = truncated?.definitions !== undefined ? ", …" : "";
      lines.push(
        `   also defined: ${definitions.map((d) => `${d.namePath} (${d.relPath}:${d.startLine})`).join(", ")}${more}`,
      );
    }
    if (callers.length > 0) {
      const total = callers.reduce((s, c) => s + c.count, 0);
      const more = truncated?.callers !== undefined ? ", …" : "";
      lines.push(
        `   called by (${total}${truncated?.callers !== undefined ? "+" : ""}): ` +
          callers
            .map((c) => `${c.callerNamePath ?? "<top-level>"} (${c.relPath}:${c.line}${c.count > 1 ? ` ×${c.count}` : ""})`)
            .join(", ") + more,
      );
    }
    if (callees.length > 0) {
      lines.push(
        `   calls: ` +
          callees
            .map((c) => (c.definition ? `${c.name} (${c.definition.relPath}:${c.definition.startLine})` : `${c.name} (external)`))
            .join(", "),
      );
    }
    return lines.join("\n");
  });
  const header = bundle.degraded ? `[degraded: ${bundle.degraded}] ${bundle.hint ?? ""}\n\n` : "";
  return header + sections.join("\n\n");
}

/**
 * Render a fused search result: the output contract first (dim boilerplate),
 * then a one-line size summary, then symbol-complete bodies grouped by file.
 *
 * Structure per block: the symbol name gets its own heading line, metadata
 * (language/kind/lines) sits on a dim sub-line, the body is fenced with a
 * right-aligned line-number gutter (mirroring the Read tool's output, so
 * "treat each block as a Read" is literal), and the 1-hop graph refs render
 * as short bullet lists — one ref per line, never comma run-ons. Locations
 * inside the block's own file collapse to `(this file:N)` so long repo paths
 * are never repeated under the file that just printed them.
 *
 * `color: true` adds TTY-only decoration (cyan file headings, bold symbol
 * headings, dim gutter/refs, yellow warnings); plain output — pipes, tests,
 * agents — carries the identical layout with no ANSI.
 */
export function formatFused(res: FusedResult, opts: { color?: boolean } = {}): string {
  if (res.files.length === 0) return `No results for "${res.query}".`;
  const c: Styler = opts.color ? style : plain;

  const blockCount = res.files.reduce((s, f) => s + f.blocks.length, 0);
  const head: string[] = [c.dim(res.contract)];
  if (res.degraded) head.push(c.yellow(`[degraded: ${res.degraded}] ${res.hint ?? ""}`));
  head.push(
    c.dim(
      `${blockCount} ${plural(blockCount, "block")} across ${res.files.length} ${plural(res.files.length, "file")}`,
    ),
  );

  const sections = res.files.map((f) => {
    const lines: string[] = [c.cyan(`## ${f.repo}/${f.relPath}`)];
    for (const b of f.blocks) {
      lines.push("");
      lines.push(c.bold(`### ${b.symbol ?? "(top-level)"}`));
      lines.push(c.dim(`${b.language} ${b.kind} · lines ${b.startLine}-${b.endLine}`));
      lines.push(numberedFence(b.body, b.language, b.startLine, c));
      if (b.truncated) lines.push(c.yellow(`${GLYPH.warn} ${b.truncated.hint}`));
      lines.push(...formatBlockRefs(b, f, c));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}

/** The graph refs under a fused block: one bullet per ref, grouped by label. */
function formatBlockRefs(b: FusedBlock, f: FusedFileGroup, c: Styler): string[] {
  const loc = (relPath: string, line: number): string =>
    relPath === f.relPath ? `this file:${line}` : `${relPath}:${line}`;
  const item = (text: string): string => c.dim(`  ${GLYPH.arrow} ${text}`);
  const lines: string[] = [];

  if (b.callers.length > 0) {
    const total = b.callers.reduce((s, x) => s + x.count, 0);
    lines.push(c.dim(`called by (${total})`));
    for (const x of b.callers) {
      lines.push(
        item(`${x.callerNamePath ?? "<top-level>"} (${loc(x.relPath, x.line)}${x.count > 1 ? ` ×${x.count}` : ""})`),
      );
    }
  }
  if (b.symbol) {
    if (b.coverage.covered) {
      lines.push(c.dim("covered by"));
      for (const t of b.coverage.tests) {
        lines.push(item(`${t.callerNamePath ?? "<top-level>"} (${loc(t.relPath, t.line)})`));
      }
    } else {
      lines.push(c.dim("no covering tests found"));
    }
  }
  if (b.callees.length > 0) {
    lines.push(c.dim("calls"));
    for (const x of b.callees) {
      lines.push(
        item(x.definition ? `${x.name} (${loc(x.definition.relPath, x.definition.startLine)})` : `${x.name} (external)`),
      );
    }
  }
  if (b.definitions.length > 0) {
    lines.push(c.dim("also defined"));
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
