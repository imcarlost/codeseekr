import fs from "node:fs";
import path from "node:path";
import type { Repo } from "../types.js";
import { specForExt, plaintextLang } from "../chunking/languages.js";

/** Refuse to ship anything larger than this over the file endpoint. */
const MAX_BYTES = 2_000_000;
/** How much of the head to sniff for NUL bytes before deciding a file is binary. */
const SNIFF_BYTES = 4096;

/** A file's text, resolved and proven to live inside a registered repo. */
export interface FileContent {
  repo: string;
  relPath: string;
  absPath: string;
  language: string;
  lines: string[];
  bytes: number;
  /** True when the file exceeded MAX_BYTES and `lines` holds only the head. */
  truncated: boolean;
}

/** Reason a read was refused. The server maps every one of these to a 4xx. */
export class FileAccessError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 413 | 415,
    message: string,
  ) {
    super(message);
    this.name = "FileAccessError";
  }
}

/**
 * Read a repo-relative file for the viewer.
 *
 * This is the only endpoint that touches arbitrary paths, so containment is
 * enforced rather than assumed:
 *
 *  1. `repoName` is looked up in the *registered* repo list. A caller can never
 *     name a root of its own — an unregistered repo is a 404, so the set of
 *     reachable roots is exactly the set of indexed ones.
 *  2. The joined path is resolved and then `realpath`-ed, so `..` segments,
 *     absolute-path inputs, and symlinks pointing outside the repo all collapse
 *     to their true location before the check.
 *  3. That true location must sit under the repo's own realpath. Comparing
 *     realpaths on both sides is what makes a symlinked repo root (common on
 *     macOS, where /tmp → /private/tmp) behave correctly instead of failing
 *     every read.
 *
 * Only then is the file opened.
 */
export function readRepoFile(repos: Repo[], repoName: string, relPath: string): FileContent {
  const repo = repos.find((r) => r.name === repoName);
  if (!repo) throw new FileAccessError(404, `unknown repo: ${repoName}`);
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new FileAccessError(400, "path is required");
  }
  // A NUL in the path would truncate the string at the syscall boundary, so the
  // path that gets checked would not be the path that gets opened.
  if (relPath.includes("\0")) throw new FileAccessError(400, "invalid path");

  let root: string;
  try {
    root = fs.realpathSync(repo.path);
  } catch {
    throw new FileAccessError(404, `repo path is gone: ${repo.path}`);
  }

  // path.resolve discards `root` entirely if relPath is absolute, which is
  // precisely the case the containment check below has to catch.
  const requested = path.resolve(root, relPath);
  let absPath: string;
  try {
    absPath = fs.realpathSync(requested);
  } catch {
    throw new FileAccessError(404, `no such file: ${relPath}`);
  }

  if (absPath !== root && !absPath.startsWith(root + path.sep)) {
    throw new FileAccessError(403, "path escapes the repository root");
  }

  const stat = fs.statSync(absPath);
  if (!stat.isFile()) throw new FileAccessError(400, "not a regular file");

  const fd = fs.openSync(absPath, "r");
  try {
    const head = Buffer.alloc(Math.min(SNIFF_BYTES, stat.size));
    if (head.length > 0) fs.readSync(fd, head, 0, head.length, 0);
    if (head.includes(0)) throw new FileAccessError(415, "binary file");

    const readable = Math.min(stat.size, MAX_BYTES);
    const buf = Buffer.alloc(readable);
    if (readable > 0) fs.readSync(fd, buf, 0, readable, 0);
    const text = buf.toString("utf8");

    return {
      repo: repo.name,
      relPath: path.relative(root, absPath),
      absPath,
      language: languageOf(absPath),
      lines: text.split("\n"),
      bytes: stat.size,
      truncated: stat.size > MAX_BYTES,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Language tag for the viewer's highlighter. Broader than the indexer's notion:
 * the viewer opens whatever file an anchor points at, including extensions that
 * are never chunked, so an unknown type degrades to plain text instead of
 * being refused.
 */
function languageOf(absPath: string): string {
  const ext = path.extname(absPath);
  return specForExt(ext)?.name ?? plaintextLang(ext) ?? "text";
}
