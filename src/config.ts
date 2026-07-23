import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import type { CodeseekrConfig, DeepPartial } from "./types.js";

const DEFAULTS: CodeseekrConfig = {
  // One global index under the user's home dir by default, so every project is
  // registered as a repo in a single store (the Python venv + model are
  // provisioned once, not per project). Override per-project with a
  // ./codeseekr.config.json `dataDir` or the CODESEEKR_DATA_DIR env var.
  dataDir: path.join(os.homedir(), ".codeseekr"),
  embedding: {
    // Qwen3-Embedding-0.6B (8-bit MLX): Apache 2.0, 100+ query languages
    // (Spanish included), code in training, MRL dims 32-1024. Swapping models
    // requires a full re-embed of existing indexes (`reindex -f` after wiping,
    // or a fresh data dir) — stored vectors carry the old model's affixes/dims.
    model: "mlx-community/Qwen3-Embedding-0.6B-8bit",
    python: "python3",
    autoSetup: true,
    batchSize: 16,
    maxLength: 1024,
    // Per-verb instruction channel (qwen-instruct style only): search retrieves
    // code implementing described functionality; similar/dupes retrieve code
    // equivalent to an example snippet.
    queryInstruction:
      "Given a code search query, retrieve code chunks implementing the described functionality",
    similarInstruction:
      "Given a code snippet, retrieve code chunks that are functionally equivalent or closely related to it",
    promptStyle: "auto",
    warmServer: true,
    idleTimeoutMs: 180_000,
    // ~650k chunks at 768 dims fit in 2 GB; prune keeps it bounded.
    cache: {
      enabled: true,
      maxAgeDays: 90,
      maxBytes: 2_000_000_000,
    },
  },
  chunking: {
    maxChars: 1800,
    minChars: 24,
  },
  search: {
    autoRefresh: true,
    candidates: 50,
    rrfK: 60,
    maxPerFile: 2,
    docPenalty: 0.55,
    testPenalty: 0.7,
    maxBlockLines: 80,
  },
};

/**
 * Resolve config from (lowest→highest precedence):
 * defaults → ~/.codeseekr/config.json → ./codeseekr.config.json → env vars → overrides.
 */
export function loadConfig(overrides: DeepPartial<CodeseekrConfig> = {}): CodeseekrConfig {
  const cfg: CodeseekrConfig = structuredClone(DEFAULTS);

  for (const file of [
    path.join(os.homedir(), ".codeseekr", "config.json"),
    path.join(process.cwd(), "codeseekr.config.json"),
  ]) {
    if (fs.existsSync(file)) {
      try {
        deepMerge(cfg, JSON.parse(fs.readFileSync(file, "utf8")));
      } catch (err) {
        console.warn(`codeseekr: ignoring invalid config ${file}: ${(err as Error).message}`);
      }
    }
  }

  // Environment overrides (handy for CI and scripted launches).
  const env = process.env;
  if (env.CODESEEKR_DATA_DIR) cfg.dataDir = env.CODESEEKR_DATA_DIR;
  if (env.CODESEEKR_MODEL) cfg.embedding.model = env.CODESEEKR_MODEL;
  if (env.CODESEEKR_PROMPT_STYLE && /^(auto|qwen-instruct|e5|gemma|plain)$/.test(env.CODESEEKR_PROMPT_STYLE)) {
    cfg.embedding.promptStyle = env.CODESEEKR_PROMPT_STYLE as CodeseekrConfig["embedding"]["promptStyle"];
  }
  if (env.CODESEEKR_PYTHON) cfg.embedding.python = env.CODESEEKR_PYTHON;
  if (env.CODESEEKR_AUTO_SETUP) cfg.embedding.autoSetup = !/^(0|false|no)$/i.test(env.CODESEEKR_AUTO_SETUP);
  if (env.CODESEEKR_WARM_SERVER) cfg.embedding.warmServer = !/^(0|false|no)$/i.test(env.CODESEEKR_WARM_SERVER);
  if (env.CODESEEKR_AUTO_REFRESH) cfg.search.autoRefresh = !/^(0|false|no)$/i.test(env.CODESEEKR_AUTO_REFRESH);
  if (env.CODESEEKR_EMBED_IDLE_MS) {
    const ms = Number(env.CODESEEKR_EMBED_IDLE_MS);
    if (Number.isFinite(ms) && ms >= 0) cfg.embedding.idleTimeoutMs = ms;
  }

  deepMerge(cfg, overrides);
  cfg.dataDir = path.resolve(cfg.dataDir);
  return cfg;
}

/** Path to the sqlite database file for a given config. */
export function dbPath(cfg: CodeseekrConfig): string {
  return path.join(cfg.dataDir, "seekr.db");
}

function deepMerge(target: any, source: any): void {
  if (!source || typeof source !== "object") return;
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (typeof target[key] !== "object" || target[key] === null) target[key] = {};
      deepMerge(target[key], value);
    } else {
      target[key] = value;
    }
  }
}
