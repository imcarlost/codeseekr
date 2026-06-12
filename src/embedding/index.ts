import type { EmbeddingProvider, CodeseekrConfig } from "../types.js";
import { MlxEmbedder } from "./mlx.js";
import { WarmEmbedder } from "./warmClient.js";

/**
 * Build the embedding provider — a native MLX model running on Apple Silicon.
 * By default it goes through a shared warm daemon (model loaded once, reused
 * across processes, unloaded after an idle TTL); set `warmServer: false` to run
 * the model in-process per invocation instead.
 */
export function createEmbedder(cfg: CodeseekrConfig): EmbeddingProvider {
  const { embedding: e } = cfg;
  const base = {
    model: e.model,
    python: e.python,
    batchSize: e.batchSize,
    maxLength: e.maxLength,
    dataDir: cfg.dataDir,
    autoSetup: e.autoSetup,
  };
  return e.warmServer
    ? new WarmEmbedder({ ...base, idleTimeoutMs: e.idleTimeoutMs })
    : new MlxEmbedder(base);
}

export { MlxEmbedder };
