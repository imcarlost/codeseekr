import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolvePromptStyle,
  formatQueryText,
  formatDocText,
} from "../src/embedding/promptStyle.js";

// --- resolvePromptStyle: infer from model id -------------------------------

test("resolvePromptStyle: infers family from the model id", () => {
  assert.equal(resolvePromptStyle("mlx-community/multilingual-e5-base-mlx"), "e5");
  assert.equal(resolvePromptStyle("Qwen/Qwen3-Embedding-0.6B"), "qwen-instruct");
  assert.equal(resolvePromptStyle("mlx-community/embeddinggemma-300m-6bit"), "gemma");
  assert.equal(resolvePromptStyle("BAAI/bge-m3"), "plain");
});

test("resolvePromptStyle: an explicit, non-auto setting always wins", () => {
  assert.equal(resolvePromptStyle("mlx-community/embeddinggemma-300m-6bit", "e5"), "e5");
  assert.equal(resolvePromptStyle("some/unknown-model", "gemma"), "gemma");
  assert.equal(resolvePromptStyle("mlx-community/embeddinggemma-300m-6bit", "auto"), "gemma");
});

// --- gemma formatting is in lockstep on both sides -------------------------

test("gemma: query and document get EmbeddingGemma's retrieval prompts", () => {
  assert.equal(
    formatQueryText("where is auth validated", "gemma"),
    "task: search result | query: where is auth validated",
  );
  assert.equal(
    formatDocText("function verifyJwt() {}", "gemma"),
    "title: none | text: function verifyJwt() {}",
  );
});

test("e5 and plain styles are unchanged", () => {
  assert.equal(formatQueryText("q", "e5"), "query: q");
  assert.equal(formatDocText("d", "e5"), "passage: d");
  assert.equal(formatQueryText("q", "plain"), "q");
  assert.equal(formatDocText("d", "plain"), "d");
});
