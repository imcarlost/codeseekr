import type { EmbeddingProvider, CodeseekrConfig } from "../types.js";
import { MlxEmbedder } from "./mlx.js";
/** Build the embedding provider — a native MLX model running on Apple Silicon. */
export declare function createEmbedder(cfg: CodeseekrConfig): EmbeddingProvider;
export { MlxEmbedder };
