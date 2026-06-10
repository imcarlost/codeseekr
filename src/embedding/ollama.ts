import type { EmbeddingProvider } from "../types.js";

/**
 * Local-first embedding provider backed by Ollama's /api/embed endpoint.
 * Default model is qwen3-embedding. Dimensionality is detected at runtime,
 * so swapping models needs no code change. No data leaves the machine.
 */
export class OllamaEmbedder implements EmbeddingProvider {
  readonly name = "ollama";
  private dim?: number;

  constructor(
    readonly model: string,
    private readonly baseUrl: string,
    private readonly batchSize: number,
  ) {}

  async dimensions(): Promise<number> {
    if (this.dim === undefined) {
      const [v] = await this.embed(["dimension probe"]);
      this.dim = v.length;
    }
    return this.dim;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      out.push(...(await this.embedBatch(batch)));
    }
    return out;
  }

  private async embedBatch(batch: string[]): Promise<number[][]> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: this.model, input: batch }),
      });
    } catch (err) {
      throw new Error(
        `Cannot reach Ollama at ${this.baseUrl}. Is it running? (ollama serve)\n  ${(err as Error).message}`,
      );
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (res.status === 404 && /model/i.test(body)) {
        throw new Error(
          `Ollama model "${this.model}" not found. Pull it first: ollama pull ${this.model}`,
        );
      }
      throw new Error(`Ollama embed failed (${res.status}): ${body}`);
    }
    const data = (await res.json()) as { embeddings?: number[][] };
    if (!data.embeddings || data.embeddings.length !== batch.length) {
      throw new Error("Ollama returned an unexpected embedding payload");
    }
    return data.embeddings;
  }
}
