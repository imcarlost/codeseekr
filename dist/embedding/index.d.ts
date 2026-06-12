import type { EmbeddingProvider, CodeseekrConfig } from "../types.js";
import { MlxEmbedder } from "./mlx.js";
/**
 * Build the embedding provider — a native MLX model running on Apple Silicon.
 * By default it goes through a shared warm daemon (model loaded once, reused
 * across processes, unloaded after an idle TTL); set `warmServer: false` to run
 * the model in-process per invocation instead.
 */
export declare function createEmbedder(cfg: CodeseekrConfig): EmbeddingProvider;
export { MlxEmbedder };
