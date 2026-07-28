/**
 * Shared zero-dependency terminal styling. Every human-facing command routes
 * through here so output stays uniform. Search output uses it for TTY color but
 * stays byte-identical to plain Markdown when piped — that plain Markdown is the
 * agent/machine contract (each block is a verbatim on-disk Read).
 *
 * Color policy: FORCE_COLOR forces on (unless "0"/"false"), NO_COLOR forces
 * off, otherwise the stream's own isTTY decides. Style functions are no-op
 * passthroughs when color is off, so callers never branch on TTY.
 */

const ESC = "\x1b[";

export interface Styler {
  dim(s: string): string;
  bold(s: string): string;
  cyan(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  red(s: string): string;
}

/** Honor FORCE_COLOR / NO_COLOR, else fall back to the stream's TTY-ness. */
export function supportsColor(stream: { isTTY?: boolean }): boolean {
  const force = process.env.FORCE_COLOR;
  if (force !== undefined && force !== "" && force !== "0" && force !== "false") return true;
  if (force === "0" || force === "false") return false;
  if (process.env.NO_COLOR) return false;
  return Boolean(stream.isTTY);
}

/** No-op styler: every function returns its input unchanged. */
export const plain: Styler = (() => {
  const id = (s: string) => s;
  return { dim: id, bold: id, cyan: id, green: id, yellow: id, red: id };
})();

function makeStyler(on: boolean): Styler {
  if (!on) return plain;
  const wrap = (code: number) => (s: string) => `${ESC}${code}m${s}${ESC}0m`;
  return {
    dim: wrap(2),
    bold: wrap(1),
    cyan: wrap(36),
    green: wrap(32),
    yellow: wrap(33),
    red: wrap(31),
  };
}

/** Bound to stdout — the stream human-facing command output writes to. */
export const style: Styler = makeStyler(supportsColor(process.stdout));

/** Bound to stderr — progress/dashboard rendering and refresh notices. */
export const stderrStyle: Styler = makeStyler(supportsColor(process.stderr));

/** Shared marker glyphs, so every command speaks the same vocabulary. */
export const GLYPH = {
  ok: "✓",
  bad: "✗",
  dot: "•",
  warn: "⚠",
  arrow: "›",
  approx: "≈",
} as const;

function makeLines(c: Styler) {
  return {
    okLine: (msg: string): string => `${c.green(GLYPH.ok)} ${msg}`,
    failLine: (msg: string): string => `${c.red(GLYPH.bad)} ${msg}`,
    noteLine: (msg: string): string => `${c.dim(GLYPH.dot)} ${msg}`,
    warnLine: (msg: string): string => `${c.yellow(GLYPH.warn)} ${msg}`,
    /** Uniform "what to do next" line (replaces Next:/next:/— run variants). */
    hintLine: (msg: string): string => c.dim(`next: ${msg}`),
    heading: (title: string, subtitle?: string): string =>
      subtitle ? `${c.bold(title)} ${c.dim(subtitle)}` : c.bold(title),
  };
}

/** Semantic line helpers bound to stdout. */
export const { okLine, failLine, noteLine, warnLine, hintLine, heading } = makeLines(style);

/** The same helpers bound to stderr (dashboard log lines, refresh notices). */
export const stderrLines = makeLines(stderrStyle);

/**
 * Aligned `label : value` rows. The label column width is computed from the
 * data, so columns never drift apart the way fixed padding did. Values may be
 * pre-styled by the caller (e.g. a yellow "keyword-only").
 */
export function kvRows(pairs: Array<readonly [string, string]>): string[] {
  if (pairs.length === 0) return [];
  const width = Math.max(...pairs.map(([label]) => label.length));
  return pairs.map(([label, value]) => `${label.padEnd(width)} : ${value}`);
}
