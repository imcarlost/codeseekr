import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

/**
 * Absolute path to the bundled, fully-pinned lockfile (`requirements.lock` at
 * the package root) — the complete transitive closure of the MLX embedding
 * runtime. autoSetup installs *exactly* this set with `--no-deps`, so every
 * machine gets a byte-for-byte reproducible env and pip never resolves (and so
 * never backtracks). Resolved relative to this module so it works in dev
 * (`src/`), packaged (`dist/`), and after the plugin is git-cloned.
 */
export function lockfilePath(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "requirements.lock");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }
  throw new Error(
    `codeseekr: bundled requirements.lock not found near ${fileURLToPath(import.meta.url)}. ` +
      `Reinstall the package — the pinned MLX runtime lockfile is missing.`,
  );
}

/**
 * Python the embedding runtime is pinned to. The bundled lockfile is the exact
 * macOS-arm64 / CPython 3.12 wheel closure, so the managed venv is built with
 * 3.12 to match. MIN_PYTHON is the floor honored for an explicit
 * CODESEEKR_PYTHON override; the default path always targets 3.12.
 */
export const TARGET_PYTHON: readonly [number, number] = [3, 12];
export const MIN_PYTHON: readonly [number, number] = [3, 10];

/**
 * Interpreter probed to build the managed venv. Pinned to python3.12 to match
 * the bundled lockfile's wheel tags; an explicit CODESEEKR_PYTHON (passed as
 * `preferred`) is tried first and wins if it meets MIN_PYTHON.
 */
const PYTHON_CANDIDATES = ["python3.12"];

export interface PythonResolution {
  /** A usable interpreter ≥ MIN_PYTHON, when found. */
  python?: string;
  /** Its [major, minor] version, when found. */
  version?: [number, number];
  /** Actionable error when only too-old interpreters exist. */
  error?: string;
}

/** Return an interpreter's [major, minor], or null if it can't be run. */
export function pythonVersion(python: string): [number, number] | null {
  const r = run(python, ["-c", "import sys; print(sys.version_info[0], sys.version_info[1])"]);
  if (r.status !== 0) return null;
  const parts = (r.stdout ?? "").trim().split(/\s+/).map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return [parts[0], parts[1]];
}

function meetsMin(v: [number, number]): boolean {
  return v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1]);
}

/**
 * Find a Python ≥ MIN_PYTHON to build the managed venv from. Prefers `preferred`
 * (e.g. config.embedding.python), then well-known versioned names on PATH.
 * Returns an actionable error when only too-old interpreters exist — notably
 * macOS system `python3` (3.9), which dooms the mlx-embeddings install.
 */
export function resolvePython(preferred: string): PythonResolution {
  const tried: string[] = [];
  for (const cand of [preferred, ...PYTHON_CANDIDATES]) {
    const v = pythonVersion(cand);
    if (!v) continue;
    tried.push(`${cand} (${v[0]}.${v[1]})`);
    if (meetsMin(v)) return { python: cand, version: v };
  }
  return {
    error:
      `codeseekr pins its embedding runtime to Python ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}, but no python${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} was found.\n` +
      (tried.length ? `  Interpreters detected: ${tried.join(", ")}\n` : "") +
      `  The bundled requirements.lock is the exact macOS-arm64 / CPython ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} wheel closure, ` +
      `so the managed venv must be built with that interpreter.\n` +
      `  Fix: \`brew install python@${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}\`, or point CODESEEKR_PYTHON at a Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+ interpreter to override.`,
  };
}

export interface PyEnvOptions {
  /** Preferred interpreter (config.embedding.python). */
  python: string;
  /** Index data dir; a managed venv is created under <dataDir>/pyenv if needed. */
  dataDir: string;
  /** Allow creating a venv and pip-installing requirements. */
  autoSetup: boolean;
  /** Progress sink (defaults to stderr so MCP stdout stays a clean JSON-RPC channel). */
  log?: (msg: string) => void;
}

/**
 * Resolve a Python interpreter that can import `mlx_embeddings`, provisioning
 * one if necessary. This is what makes the MCP self-contained: register the
 * server, and the first index call sets up its own embedding runtime.
 *
 * Order: (1) the configured interpreter if it already has the dep; (2) a
 * previously provisioned managed venv; (3) when `autoSetup`, create that venv
 * and `pip install` into it. With `autoSetup` off, returns the configured
 * interpreter and lets the worker surface its own actionable error.
 */
export function ensurePythonEnv(opts: PyEnvOptions): string {
  const log = opts.log ?? ((m: string) => process.stderr.write(m + "\n"));

  const ready = findReadyPython(opts);
  if (ready) return ready;

  const venvDir = path.join(opts.dataDir, "pyenv");
  const venvPython = path.join(venvDir, "bin", "python"); // POSIX; MLX is Apple-Silicon only

  if (!opts.autoSetup) return opts.python;

  if (!fs.existsSync(venvPython)) {
    const resolved = resolvePython(opts.python);
    if (resolved.error) throw new Error(resolved.error);
    const [maj, min] = resolved.version!;
    log(`codeseekr: provisioning a Python ${maj}.${min} env for MLX embeddings at ${venvDir} …`);
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const venv = run(resolved.python!, ["-m", "venv", venvDir], 120_000);
    if (venv.status !== 0) {
      throw new Error(
        `Could not create a Python venv with "${resolved.python}". ` +
          `Install Python 3, or point CODESEEKR_PYTHON at one that has mlx-embeddings.\n${venv.stderr ?? ""}`,
      );
    }
  }

  // Upgrade pip first: its modern resolver fails fast on unsatisfiable
  // constraints instead of silently backtracking for many minutes.
  run(venvPython, ["-m", "pip", "install", "-q", "--upgrade", "pip"], 300_000);

  const lock = lockfilePath();
  log(`codeseekr: installing the pinned MLX runtime from ${path.basename(lock)} (first run only — this can take a few minutes) …`);
  // --no-deps: the lockfile is the complete closure, so pip installs it verbatim
  // and never resolves (hence never backtracks).
  const pip = run(venvPython, ["-m", "pip", "install", "-q", "--no-deps", "-r", lock], 900_000);
  if (pip.signal === "SIGTERM") {
    throw new Error(
      `pip install timed out in ${venvDir} (likely dependency-resolution backtracking). ` +
        `Ensure the venv uses Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+.`,
    );
  }
  if (pip.status !== 0) {
    throw new Error(`pip install failed in ${venvDir}:\n${pip.stderr ?? ""}`);
  }
  if (!canImport(venvPython)) {
    throw new Error(`Installed packages but still cannot import mlx_embeddings from ${venvPython}.`);
  }
  log("codeseekr: Python env ready.");
  return venvPython;
}

/**
 * Find a Python interpreter that can already import `mlx_embeddings`, without
 * provisioning anything (no venv creation, no pip install). Prefers the
 * configured interpreter, then a previously-provisioned managed venv. Returns
 * null when the embedding runtime has not been set up yet — use this for
 * read-only readiness checks (e.g. "is codeseekr set up?").
 */
export function findReadyPython(opts: { python: string; dataDir: string }): string | null {
  if (canImport(opts.python)) return opts.python;
  const venvPython = path.join(opts.dataDir, "pyenv", "bin", "python"); // POSIX; MLX is Apple-Silicon only
  if (canImport(venvPython)) return venvPython;
  return null;
}

/** True if `python -c "import mlx_embeddings"` succeeds (and the binary exists). */
function canImport(python: string): boolean {
  return run(python, ["-c", "import mlx_embeddings"]).status === 0;
}

function run(cmd: string, args: string[], timeoutMs?: number): SpawnSyncReturns<string> {
  return spawnSync(cmd, args, { encoding: "utf8", timeout: timeoutMs });
}
