/** A location in a repo, the unit every view links by. */
export interface Anchor {
  repo: string;
  relPath: string;
  line: number;
  /** Optional end of the span to highlight (defaults to `line`). */
  endLine?: number;
}

/** The leaf of a path, for compact labels. */
export function basename(relPath: string): string {
  const i = relPath.lastIndexOf("/");
  return i === -1 ? relPath : relPath.slice(i + 1);
}

/** The directory part, for the dimmed prefix in a two-tone path label. */
export function dirname(relPath: string): string {
  const i = relPath.lastIndexOf("/");
  return i === -1 ? "" : relPath.slice(0, i + 1);
}

/**
 * Last segment of a dotted name path (`Store.getChunks` → `getChunks`).
 *
 * Bundled and generated sources yield quoted module names as symbols
 * (`"src/storage/store.ts"`), where splitting on the last dot would slice the
 * file extension in half and label the node `ts"`. A fully-quoted name is a
 * path, so it gets its basename instead. A *member* of one
 * (`"src/storage/store.ts".initSchema`) still splits normally.
 */
export function leafName(namePath: string): string {
  const quoted = namePath.match(/^["'](.+)["']$/);
  if (quoted) return basename(quoted[1]);
  const i = namePath.lastIndexOf(".");
  return i === -1 ? namePath : namePath.slice(i + 1);
}

export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatWhen(ts: number | null): string {
  if (!ts) return "never";
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
