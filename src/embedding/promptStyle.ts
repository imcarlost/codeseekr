/**
 * Per-model prompt formatting.
 *
 * Embedding models are trained with a specific input convention. Using the
 * wrong one places queries and documents in different regions of the vector
 * space and wrecks retrieval — so we format BOTH sides to match the model
 * family, on the query path (search) and the document path (index).
 *
 *  - qwen-instruct: queries get an `Instruct: …\nQuery: …` preamble; documents
 *    are embedded verbatim. (Qwen3-Embedding.)
 *  - e5: queries are prefixed `query: `; documents `passage: `. (intfloat E5,
 *    including multilingual-e5-*.)
 *  - gemma: queries are prefixed `task: search result | query: `; documents
 *    `title: none | text: `. (Google EmbeddingGemma — its documented retrieval
 *    prompt template.)
 *  - plain: no affixes on either side. (BGE-M3 and generic models.)
 *
 * The query and document formats for a given style MUST be kept in lockstep,
 * and changing a style's document format requires a re-index of any repo built
 * under it (the stored vectors carry the old affix).
 */
export type PromptStyle = "qwen-instruct" | "e5" | "gemma" | "plain";

/** Explicit config value: a concrete style, or "auto" to infer from the model id. */
export type PromptStyleSetting = "auto" | PromptStyle;

/**
 * Resolve the effective style. An explicit, non-"auto" setting always wins;
 * otherwise infer from the model id (e5 family → e5, qwen → qwen-instruct,
 * gemma → gemma, everything else → plain so an unknown model is at least not
 * mis-affixed).
 */
export function resolvePromptStyle(model: string, configured?: PromptStyleSetting): PromptStyle {
  if (configured && configured !== "auto") return configured;
  const m = model.toLowerCase();
  if (/\be5\b/.test(m)) return "e5";
  if (m.includes("qwen")) return "qwen-instruct";
  if (m.includes("gemma")) return "gemma";
  return "plain";
}

/** Format a search query for the given style. `instruction` is used only by qwen-instruct. */
export function formatQueryText(query: string, style: PromptStyle, instruction?: string): string {
  switch (style) {
    case "qwen-instruct": {
      const ins = instruction?.trim();
      return ins ? `Instruct: ${ins}\nQuery: ${query}` : query;
    }
    case "e5":
      return `query: ${query}`;
    case "gemma":
      return `task: search result | query: ${query}`;
    case "plain":
      return query;
  }
}

/** Format a document (chunk) body for the given style. */
export function formatDocText(text: string, style: PromptStyle): string {
  switch (style) {
    case "e5":
      return `passage: ${text}`;
    case "gemma":
      return `title: none | text: ${text}`;
    default:
      return text;
  }
}
