import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Python packages the MLX worker needs. Kept unpinned for a proof of concept;
 * pin here (e.g. "mlx-embeddings==x.y.z") for reproducible installs.
 */
export const PY_REQUIREMENTS = ["mlx-embeddings"];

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

  if (canImport(opts.python)) return opts.python;

  const venvDir = path.join(opts.dataDir, "pyenv");
  const venvPython = path.join(venvDir, "bin", "python"); // POSIX; MLX is Apple-Silicon only
  if (canImport(venvPython)) return venvPython;

  if (!opts.autoSetup) return opts.python;

  if (!fs.existsSync(venvPython)) {
    log(`codeseekr: provisioning a Python env for MLX embeddings at ${venvDir} …`);
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const venv = run(opts.python, ["-m", "venv", venvDir]);
    if (venv.status !== 0) {
      throw new Error(
        `Could not create a Python venv with "${opts.python}". ` +
          `Install Python 3, or point CODESEEKR_PYTHON at one that has mlx-embeddings.\n${venv.stderr ?? ""}`,
      );
    }
  }

  log(`codeseekr: installing ${PY_REQUIREMENTS.join(", ")} (first run only — this can take a few minutes) …`);
  const pip = run(venvPython, ["-m", "pip", "install", "-q", "--upgrade", ...PY_REQUIREMENTS]);
  if (pip.status !== 0) {
    throw new Error(`pip install failed in ${venvDir}:\n${pip.stderr ?? ""}`);
  }
  if (!canImport(venvPython)) {
    throw new Error(`Installed packages but still cannot import mlx_embeddings from ${venvPython}.`);
  }
  log("codeseekr: Python env ready.");
  return venvPython;
}

/** True if `python -c "import mlx_embeddings"` succeeds (and the binary exists). */
function canImport(python: string): boolean {
  return run(python, ["-c", "import mlx_embeddings"]).status === 0;
}

function run(cmd: string, args: string[]): SpawnSyncReturns<string> {
  return spawnSync(cmd, args, { encoding: "utf8" });
}
