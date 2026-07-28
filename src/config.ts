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
    // Instruction channel (qwen-instruct style only): search retrieves code
    // implementing the described functionality.
    queryInstruction:
      "Given a code search query, retrieve code chunks implementing the described functionality",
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
    testPenalty: 0.4,
    // A truncated body is not a smaller answer, it is a deferred Read: the
    // continuation hint says "continue with: Read <path> offset=N" verbatim, so
    // every truncation schedules a round trip. The cap still has to exist,
    // because an 800-line function dumped in full is its own waste.
    //
    // 200 is the knee, measured over returned blocks rather than over the
    // corpus. Corpus-wide 97.6% of symbols already fit at 80, but search
    // returns the large ones: 12.4% of blocks truncate at 80, 7.8% at 120,
    // 2.3% at 200, and 400 removes no further truncation while costing another
    // 15.6k tokens across the fixture set. Going 80 to 200 grows responses
    // 128k to 154k tokens and retires 251k tokens of scheduled remainder
    // Reads, break-even at a 10% hint-follow rate. On a real TypeScript
    // service repo it takes truncation to zero.
    maxBlockLines: 200,
    distinctiveness: {
      estimator: "sample-tail",
      nullScope: "repo",
      sampleSize: 512,
      // Percentile-space cutoffs: top 5% of the null distribution reads
      // "high", top 30% "medium", the rest "low".
      thresholds: { high: 0.95, medium: 0.7 },
      fullScanLimit: 50_000,
    },
    telemetry: {
      enabled: false,
      interleaveProb: 0.1,
    },
    // Depth 2 is the shape of the question agents kept asking by hand: the
    // symbol that matched, what it calls, and what calls that. Depth 3 is
    // reachable per-call for blast-radius questions but is not the default —
    // fanout compounds, and the third ring is mostly framework noise.
    // Budget 12 lands a call at roughly what the old outline-only call cost
    // (~10 KB against ~9.3 KB) while carrying the chain and source on the top
    // symbols — so the assembled answer is not a more expensive call than the
    // survey it replaces. Above 12 the extra symbols measurably cost tokens
    // without changing whether the question got answered.
    //
    // `bodies` matches `budget` — source on every block — because withholding
    // it was never a saving. A block without source ships an anchor, and the
    // MCP instructions then forbid reasoning from an anchor alone ("Read the
    // anchor if it matters"), so each outline block is a scheduled Read of the
    // whole file plus an agent round trip. The asymmetry is structural: a
    // shipped body is capped at `maxBlockLines`, the Read it induces is not.
    // bench/transport.mjs measures the trade (`inducedReadCost`); over its 30
    // fixture queries, bodies 3 → 12 grows responses 75k → 128k tokens and
    // removes 217 outline blocks worth 2.13M tokens of induced Reads. Break-
    // even is a 2.5% read rate: if an agent opens more than one anchor in
    // forty, source-on-everything is cheaper, and at every rate above that the
    // old default cost multiples. This is not `full` — that additionally lifts
    // the caller/callee/definition caps, which is ref noise, not source.
    traversal: {
      depth: 2,
      fanout: 8,
      decay: 0.55,
      budget: 12,
      bodies: 12,
    },
  },
  serve: {
    port: 7337,
    host: "127.0.0.1",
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
  if (env.CODESEEKR_TELEMETRY) cfg.search.telemetry.enabled = !/^(0|false|no)$/i.test(env.CODESEEKR_TELEMETRY);
  if (env.CODESEEKR_SERVE_PORT) {
    const port = Number(env.CODESEEKR_SERVE_PORT);
    if (Number.isInteger(port) && port > 0 && port < 65536) cfg.serve.port = port;
  }
  if (env.CODESEEKR_SERVE_HOST) cfg.serve.host = env.CODESEEKR_SERVE_HOST;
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
