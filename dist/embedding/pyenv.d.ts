/**
 * Absolute path to the bundled, fully-pinned lockfile (`requirements.lock` at
 * the package root) — the complete transitive closure of the MLX embedding
 * runtime. autoSetup installs *exactly* this set with `--no-deps`, so every
 * machine gets a byte-for-byte reproducible env and pip never resolves (and so
 * never backtracks). Resolved relative to this module so it works in dev
 * (`src/`), packaged (`dist/`), and after the plugin is git-cloned.
 */
export declare function lockfilePath(): string;
/**
 * Python the embedding runtime is pinned to. The bundled lockfile is the exact
 * macOS-arm64 / CPython 3.12 wheel closure, so the managed venv is built with
 * 3.12 to match. MIN_PYTHON is the floor honored for an explicit
 * CODESEEKR_PYTHON override; the default path always targets 3.12.
 */
export declare const TARGET_PYTHON: readonly [number, number];
export declare const MIN_PYTHON: readonly [number, number];
export interface PythonResolution {
    /** A usable interpreter ≥ MIN_PYTHON, when found. */
    python?: string;
    /** Its [major, minor] version, when found. */
    version?: [number, number];
    /** Actionable error when only too-old interpreters exist. */
    error?: string;
}
/** Return an interpreter's [major, minor], or null if it can't be run. */
export declare function pythonVersion(python: string): [number, number] | null;
/**
 * Find a Python ≥ MIN_PYTHON to build the managed venv from. Prefers `preferred`
 * (e.g. config.embedding.python), then well-known versioned names on PATH.
 * Returns an actionable error when only too-old interpreters exist — notably
 * macOS system `python3` (3.9), which dooms the mlx-embeddings install.
 */
export declare function resolvePython(preferred: string): PythonResolution;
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
export declare function ensurePythonEnv(opts: PyEnvOptions): string;
/**
 * Find a Python interpreter that can already import `mlx_embeddings`, without
 * provisioning anything (no venv creation, no pip install). Prefers the
 * configured interpreter, then a previously-provisioned managed venv. Returns
 * null when the embedding runtime has not been set up yet — use this for
 * read-only readiness checks (e.g. "is codeseekr set up?").
 */
export declare function findReadyPython(opts: {
    python: string;
    dataDir: string;
}): string | null;
