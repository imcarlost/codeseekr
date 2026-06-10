import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import type { CodeseekrConfig } from "./types.js";

const DEFAULTS: CodeseekrConfig = {
  dataDir: path.join(process.cwd(), ".codeseekr"),
  embedding: {
    provider: "ollama",
    model: "qwen3-embedding",
    ollamaUrl: "http://localhost:11434",
    openaiApiKey: undefined,
    openaiBaseUrl: "https://api.openai.com/v1",
    batchSize: 32,
  },
  chunking: {
    maxChars: 1800,
    minChars: 24,
  },
  search: {
    candidates: 50,
    rrfK: 60,
  },
};

/**
 * Resolve config from (lowest→highest precedence):
 * defaults → ~/.codeseekr/config.json → ./codeseekr.config.json → env vars → overrides.
 */
export function loadConfig(overrides: Partial<CodeseekrConfig> = {}): CodeseekrConfig {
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

  // Environment overrides (handy for MCP launches and CI).
  const env = process.env;
  if (env.CODESEEKR_DATA_DIR) cfg.dataDir = env.CODESEEKR_DATA_DIR;
  if (env.CODESEEKR_PROVIDER) cfg.embedding.provider = env.CODESEEKR_PROVIDER as "ollama" | "openai";
  if (env.CODESEEKR_MODEL) cfg.embedding.model = env.CODESEEKR_MODEL;
  if (env.OLLAMA_HOST) cfg.embedding.ollamaUrl = normalizeUrl(env.OLLAMA_HOST);
  if (env.CODESEEKR_OLLAMA_URL) cfg.embedding.ollamaUrl = env.CODESEEKR_OLLAMA_URL;
  if (env.OPENAI_API_KEY) cfg.embedding.openaiApiKey = env.OPENAI_API_KEY;
  if (env.OPENAI_BASE_URL) cfg.embedding.openaiBaseUrl = env.OPENAI_BASE_URL;

  deepMerge(cfg, overrides);
  cfg.dataDir = path.resolve(cfg.dataDir);
  return cfg;
}

/** Path to the sqlite database file for a given config. */
export function dbPath(cfg: CodeseekrConfig): string {
  return path.join(cfg.dataDir, "seekr.db");
}

function normalizeUrl(host: string): string {
  return /^https?:\/\//.test(host) ? host : `http://${host}`;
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
