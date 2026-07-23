/**
 * Clone/checkout of the pinned public repos the bench runs against. Uses a
 * blobless partial clone into bench/.cache/repos/<name> and checks out the
 * pinned SHA, so the first run needs network but subsequent runs are offline.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const benchRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const cacheDir = path.join(benchRoot, ".cache", "repos");

/** Read repos.json (the pinned catalog). */
export function loadReposCatalog() {
  return JSON.parse(fs.readFileSync(path.join(benchRoot, "repos.json"), "utf8"));
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
}

/**
 * Ensure a repo is present at its pinned SHA. Returns the absolute checkout
 * path. Clones with --filter=blob:none on first use, then fetches+checks out
 * the exact SHA. Idempotent and offline-safe once cached.
 */
export function ensureRepo(entry) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const dir = path.join(cacheDir, entry.name);
  if (!fs.existsSync(path.join(dir, ".git"))) {
    execFileSync("git", ["clone", "--filter=blob:none", "--no-checkout", entry.url, dir], {
      stdio: "inherit",
    });
  }
  // Already at the pinned SHA? Nothing to do (offline path).
  let head = "";
  try {
    head = git(["rev-parse", "HEAD"], dir);
  } catch {
    /* no checkout yet */
  }
  if (head !== entry.sha) {
    try {
      git(["cat-file", "-e", `${entry.sha}^{commit}`], dir);
    } catch {
      // Pinned commit not local yet — fetch it (needs network once).
      execFileSync("git", ["fetch", "--filter=blob:none", "origin", entry.sha], { cwd: dir, stdio: "inherit" });
    }
    execFileSync("git", ["checkout", "--force", entry.sha], { cwd: dir, stdio: "inherit" });
  }
  return dir;
}

export { cacheDir };
