/**
 * Python packages the MLX worker needs. Kept unpinned for a proof of concept;
 * pin here (e.g. "mlx-embeddings==x.y.z") for reproducible installs.
 */
export declare const PY_REQUIREMENTS: string[];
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
