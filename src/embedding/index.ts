import type { EmbeddingProvider, CodeseekrConfig } from "../types.js";
import { OllamaEmbedder } from "./ollama.js";
import { OpenAIEmbedder } from "./openai.js";

/** Build the configured embedding provider (local-first: Ollama by default). */
export function createEmbedder(cfg: CodeseekrConfig): EmbeddingProvider {
  const { embedding: e } = cfg;
  if (e.provider === "openai") {
    if (!e.openaiApiKey) {
      throw new Error(
        "OpenAI provider selected but no API key set (OPENAI_API_KEY or config.embedding.openaiApiKey).",
      );
    }
    return new OpenAIEmbedder(e.model, e.openaiApiKey, e.openaiBaseUrl!, e.batchSize);
  }
  return new OllamaEmbedder(e.model, e.ollamaUrl, e.batchSize);
}

export { OllamaEmbedder, OpenAIEmbedder };
