import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Python packages the MLX worker needs, pinned for reproducible installs.
 * Unpinned, pip can wander into a multi-minute dependency-resolution backtrack
 * (mlx-embeddings → mlx-vlm → scipy), so keep this pinned to a known-good set.
 */
export const PY_REQUIREMENTS = ["mlx-embeddings==0.0.5"];

/**
 * Minimum Python the embedding runtime supports. mlx-embeddings pulls
 * mlx-vlm → scipy>=1.15.3, which ships no wheels for Python <3.10; on an older
 * interpreter pip backtracks for many minutes and never resolves. Gate on this
 * so we fail fast with an actionable message instead of hanging.
 */
export const MIN_PYTHON: readonly [number, number] = [3, 10];

/** Versioned interpreter names to probe (newest first) when the preferred one is too old. */
const PYTHON_CANDIDATES = ["python3.13", "python3.12", "python3.11", "python3.10"];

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
      `codeseekr needs Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+ to provision its embedding runtime, but none was found.\n` +
      (tried.length ? `  Interpreters detected: ${tried.join(", ")}\n` : "") +
      `  mlx-embeddings depends on mlx-vlm → scipy>=1.15.3, which has no builds for Python <3.10, ` +
      `so an older venv makes pip backtrack for minutes and never finish.\n` +
      `  Fix: install a newer Python (e.g. \`brew install python@3.12\`) or point CODESEEKR_PYTHON at one.`,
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

  log(`codeseekr: installing ${PY_REQUIREMENTS.join(", ")} (first run only — this can take a few minutes) …`);
  const pip = run(venvPython, ["-m", "pip", "install", "-q", "--upgrade", ...PY_REQUIREMENTS], 900_000);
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
