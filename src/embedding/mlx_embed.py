#!/usr/bin/env python3
"""
Persistent MLX embedding worker.

Loads an MLX embedding model once (e.g. Qwen3-Embedding running natively on
Apple Silicon) and then services embedding requests over a simple newline-
delimited JSON protocol on stdin/stdout. Keeping the model resident is essential:
loading an 8B model costs several seconds, so the parent Node process spawns this
once and pipes every batch through it.

Protocol
--------
Startup:  emits {"type": "ready", "dim": <int>} once the model is loaded, or
          {"type": "fatal", "error": "..."} if it cannot start.
Request:  {"id": <any>, "texts": ["...", ...], "max_length": <int?>}
Response: {"id": <same>, "embeddings": [[...], ...]}  on success
          {"id": <same>, "error": "..."}             on failure

Embeddings come back already last-token pooled and L2-normalized by
mlx-embeddings, matching Qwen3-Embedding's recommended usage.
"""

import sys
import json


def emit(obj):
    sys.stdout.write(json.dumps(obj))
    sys.stdout.write("\n")
    sys.stdout.flush()


def main():
    model_name = sys.argv[1] if len(sys.argv) > 1 else "mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ"

    try:
        from mlx_embeddings.utils import load
    except Exception as e:  # noqa: BLE001 - report any import failure to the parent
        emit({
            "type": "fatal",
            "error": (
                f"Could not import mlx-embeddings ({e}). "
                "Install it on an Apple Silicon Mac with: pip install mlx-embeddings"
            ),
        })
        return

    try:
        model, tokenizer = load(model_name)
    except Exception as e:  # noqa: BLE001
        emit({"type": "fatal", "error": f"Failed to load MLX model '{model_name}': {e}"})
        return

    def embed(texts, max_length):
        inputs = tokenizer.batch_encode_plus(
            texts,
            return_tensors="mlx",
            padding=True,
            truncation=True,
            max_length=max_length,
        )
        outputs = model(inputs["input_ids"], attention_mask=inputs["attention_mask"])
        return outputs.text_embeds.tolist()

    # Probe dimensionality so the parent can size its vector table immediately.
    try:
        dim = len(embed(["dimension probe"], 16)[0])
    except Exception as e:  # noqa: BLE001
        emit({"type": "fatal", "error": f"Model loaded but failed a probe embed: {e}"})
        return

    emit({"type": "ready", "dim": dim})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            emit({"id": None, "error": f"bad request json: {e}"})
            continue
        rid = req.get("id")
        texts = req.get("texts", [])
        if not texts:
            emit({"id": rid, "embeddings": []})
            continue
        try:
            emit({"id": rid, "embeddings": embed(texts, int(req.get("max_length", 1024)))})
        except Exception as e:  # noqa: BLE001 - never let one batch kill the worker
            emit({"id": rid, "error": str(e)})


if __name__ == "__main__":
    main()
