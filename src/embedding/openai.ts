import type { EmbeddingProvider } from "../types.js";

/** Optional cloud embedding provider (OpenAI-compatible /v1/embeddings). */
export class OpenAIEmbedder implements EmbeddingProvider {
  readonly name = "openai";
  private dim?: number;

  constructor(
    readonly model: string,
    private readonly apiKey: string,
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
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, input: batch }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`OpenAI embed failed (${res.status}): ${body}`);
      }
      const data = (await res.json()) as { data: { embedding: number[]; index: number }[] };
      const sorted = data.data.sort((a, b) => a.index - b.index);
      out.push(...sorted.map((d) => d.embedding));
    }
    return out;
  }
}
