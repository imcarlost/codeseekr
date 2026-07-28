import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The highlighter is a separate chunk so it never blocks first paint; code
 * renders as plain text until it lands. One shared promise means a page full of
 * blocks doesn't kick off a download each.
 */
let hljsPromise: Promise<typeof import("@/lib/highlight").default> | null = null;
function loadHljs() {
  hljsPromise ??= import("@/lib/highlight").then((m) => m.default);
  return hljsPromise;
}

/** Engine language tags → grammar names, where the two differ. */
const LANG_ALIAS: Record<string, string> = {
  "c-sharp": "csharp",
  c_sharp: "csharp",
  kt: "kotlin",
  rs: "rust",
  py: "python",
  md: "markdown",
  markdown: "markdown",
  text: "plaintext",
  txt: "plaintext",
  rst: "plaintext",
};

export interface CodeBlockProps {
  code: string;
  language?: string;
  /** Line number the first rendered line corresponds to. */
  startLine?: number;
  /** Inclusive line range to emphasize, in absolute file line numbers. */
  highlight?: { from: number; to: number };
  /** Absolute line to scroll into view once on mount. */
  scrollTo?: number;
  className?: string;
}

/**
 * Source with a line gutter. Lines are highlighted individually rather than as
 * one blob so the gutter, the row background, and the code stay in the same
 * grid — a single <pre> with absolutely-positioned numbers drifts as soon as a
 * line wraps.
 */
export function CodeBlock({ code, language, startLine = 1, highlight, scrollTo, className }: CodeBlockProps) {
  const [html, setHtml] = useState<string[] | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => code.replace(/\n$/, "").split("\n"), [code]);

  useEffect(() => {
    let alive = true;
    const name = LANG_ALIAS[language ?? ""] ?? language;
    if (!name || name === "plaintext") {
      setHtml(null);
      return;
    }
    loadHljs().then((hljs) => {
      if (!alive || !hljs.getLanguage(name)) return;
      // Highlighting the whole block at once and splitting on newline would cut
      // multi-line tokens (block comments, template literals) mid-span and
      // produce unbalanced HTML per row. Per-line highlighting keeps each row
      // self-contained; the cost is that such tokens lose continuation styling.
      setHtml(lines.map((line) => hljs.highlight(line, { language: name, ignoreIllegals: true }).value));
    });
    return () => {
      alive = false;
    };
  }, [lines, language]);

  useEffect(() => {
    if (scrollTo === undefined || !containerRef.current) return;
    const row = containerRef.current.querySelector(`[data-line="${scrollTo}"]`);
    row?.scrollIntoView({ block: "center" });
  }, [scrollTo, html]);

  return (
    <div
      ref={containerRef}
      className={cn("code-surface overflow-x-auto font-mono text-[13px] leading-[1.6]", className)}
    >
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, i) => {
            const n = startLine + i;
            const lit = highlight && n >= highlight.from && n <= highlight.to;
            // A neutral wash plus an accent rule in the gutter. A saturated
            // fill competes with the syntax colors sitting on top of it.
            return (
              <tr key={n} data-line={n} className={cn(lit && "bg-foreground/[0.06]")}>
                <td
                  className={cn(
                    "text-muted-foreground/50 w-px border-l-2 border-transparent select-none pr-4 pl-3 text-right align-top tabular-nums",
                    lit && "border-l-(--hop-0) text-muted-foreground",
                  )}
                >
                  {n}
                </td>
                <td className="w-full py-px pr-4 align-top whitespace-pre">
                  {html ? (
                    <span dangerouslySetInnerHTML={{ __html: html[i] || "&nbsp;" }} />
                  ) : (
                    <span>{line || " "}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
