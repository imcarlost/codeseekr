import type { SearchResult, RepoResults } from "./index.js";
import type { ContextBundle } from "./search/context.js";
import type { FusedResult, FusedBlock } from "./search/fused.js";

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
 * Render a fused search result: the output contract first, then symbol-complete
 * bodies grouped by file, each with its 1-hop call graph and test coverage as
 * one-line refs. This is the default `search` output.
 */
export function formatFused(res: FusedResult): string {
  if (res.files.length === 0) return `No results for "${res.query}".`;
  const head: string[] = [res.contract];
  if (res.degraded) head.push(`[degraded: ${res.degraded}] ${res.hint ?? ""}`);

  const sections = res.files.map((f) => {
    const lines: string[] = [`## ${f.repo}/${f.relPath}`];
    for (const b of f.blocks) {
      lines.push("");
      lines.push(
        `### ${b.symbol ?? "(top-level)"}  [${b.language} ${b.kind}]  lines ${b.startLine}-${b.endLine}`,
      );
      lines.push(fence(b.body, b.language));
      if (b.truncated) lines.push(`   ⚠ ${b.truncated.hint}`);
      lines.push(...formatBlockRefs(b));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}

/** The one-line graph refs under a fused block (callers/coverage/callees/defs). */
function formatBlockRefs(b: FusedBlock): string[] {
  const lines: string[] = [];
  if (b.callers.length > 0) {
    const total = b.callers.reduce((s, c) => s + c.count, 0);
    lines.push(
      `   called by (${total}): ` +
        b.callers
          .map((c) => `${c.callerNamePath ?? "<top-level>"} (${c.relPath}:${c.line}${c.count > 1 ? ` ×${c.count}` : ""})`)
          .join(", "),
    );
  }
  if (b.symbol) {
    lines.push(
      b.coverage.covered
        ? `   covered by: ` +
            b.coverage.tests
              .map((t) => `${t.callerNamePath ?? "<top-level>"} (${t.relPath}:${t.line})`)
              .join(", ")
        : `   no covering tests found`,
    );
  }
  if (b.callees.length > 0) {
    lines.push(
      `   calls: ` +
        b.callees
          .map((c) => (c.definition ? `${c.name} (${c.definition.relPath}:${c.definition.startLine})` : `${c.name} (external)`))
          .join(", "),
    );
  }
  if (b.definitions.length > 0) {
    lines.push(
      `   also defined: ${b.definitions.map((d) => `${d.namePath} (${d.relPath}:${d.startLine})`).join(", ")}`,
    );
  }
  return lines;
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
