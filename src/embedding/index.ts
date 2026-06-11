import type { EmbeddingProvider, CodeseekrConfig } from "../types.js";
import { MlxEmbedder } from "./mlx.js";

/** Build the embedding provider — a native MLX model running on Apple Silicon. */
export function createEmbedder(cfg: CodeseekrConfig): EmbeddingProvider {
  const { embedding: e } = cfg;
  return new MlxEmbedder({
    model: e.model,
    python: e.python,
    batchSize: e.batchSize,
    maxLength: e.maxLength,
    dataDir: cfg.dataDir,
    autoSetup: e.autoSetup,
  });
}

export { MlxEmbedder };
