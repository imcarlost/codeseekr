import type { SearchResult } from "../index.js";

/** Render search hits as a human-readable, fenced list for the MCP text channel. */
export function formatResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `No results for "${query}".`;
  return results
    .map((r, i) => {
      const head =
        `${i + 1}. ${r.repoName}/${r.relPath}:${r.startLine}-${r.endLine}` +
        (r.symbol ? ` — ${r.symbol}` : "") +
        ` [${r.language} ${r.kind}] (score ${r.score.toFixed(4)})`;
      return `${head}\n${fence(r.content, r.language)}`;
    })
    .join("\n\n");
}

/** Wrap content in a language-tagged Markdown code fence. */
export function fence(content: string, language: string): string {
  return "```" + language + "\n" + content + "\n```";
}
