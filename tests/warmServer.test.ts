import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { runWarmServer, type WarmServerArgs, type WarmServerEmbedder } from "../src/embedding/warmServer.js";
import { ndjson } from "../src/embedding/warmSocket.js";

// MLX-free stub: resolves dimensions instantly and echoes fixed-width vectors,
// so these tests exercise the daemon's connection/idle lifecycle without the
// Python runtime or a real model load.
const DIMS = 4;
function stubEmbedder(): WarmServerEmbedder {
  return {
    async dimensions() {
      return DIMS;
    },
    async embed(texts) {
      return texts.map(() => Array.from({ length: DIMS }, () => 0.1));
    },
    close() {
      /* nothing to release */
    },
  };
}

function tmpArgs(idleMs: number): WarmServerArgs {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cseekr-warm-"));
  return {
    socket: path.join(dataDir, "embed-test.sock"),
    model: "stub-model",
    python: "python3",
    dataDir,
    autoSetup: false,
    batchSize: 16,
    maxLength: 1024,
    idleMs,
  };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Connect and resolve once the daemon sends its `ready` handshake. */
function connectReady(socket: string): Promise<{ sock: net.Socket; lines: string[] }> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const attempt = () => {
      const sock = net.connect(socket);
      sock.setEncoding("utf8");
      const lines: string[] = [];
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() > deadline) reject(new Error("daemon never listened"));
        else setTimeout(attempt, 50);
      });
      sock.once("connect", () => {
        const rl = createInterface({ input: sock });
        rl.on("line", (line) => {
          line = line.trim();
          if (!line) return;
          lines.push(line);
          const msg = JSON.parse(line);
          if (msg.type === "ready") resolve({ sock, lines });
        });
      });
    };
    attempt();
  });
}

test("daemon does NOT idle out while a silent client stays connected past the idle timeout", async () => {
  const args = tmpArgs(300); // tiny idle window
  let exitCode: number | undefined;
  await runWarmServer(args, { makeEmbedder: stubEmbedder, exit: (c) => void (exitCode = c) });

  const { sock } = await connectReady(args.socket);
  let closed = false;
  sock.on("close", () => (closed = true));

  // Stay connected and completely silent for many idle windows — exactly the
  // slow-chunk-phase scenario that used to trip the old idle timer.
  await delay(300 * 5);

  assert.equal(exitCode, undefined, "daemon must not shut down while a client is connected");
  assert.equal(closed, false, "connection must stay open");

  sock.destroy();
});

test("daemon idles out only after the last client disconnects", async () => {
  const args = tmpArgs(300);
  let exitCode: number | undefined;
  await runWarmServer(args, { makeEmbedder: stubEmbedder, exit: (c) => void (exitCode = c) });

  const { sock } = await connectReady(args.socket);
  await delay(150);
  assert.equal(exitCode, undefined, "still connected — no shutdown yet");

  // Client leaves: the idle countdown should now start and fire.
  sock.destroy();
  await delay(300 * 3);
  assert.equal(exitCode, 0, "daemon should idle-shut-down 0 once no client remains");
});

// U+2028 LINE SEPARATOR. One of these inside a Swift string literal in iOS-mach
// used to stall an entire index: JSON.stringify passes it through raw, Node's
// readline splits on it, so the daemon saw two unparseable halves and never
// answered. The batch timed out, the drain aborted, and 24k chunks stayed
// pending with no error reported anywhere.
const LINE_SEP = "\u2028";

test("ndjson escapes the separators readline would split on", () => {
  const frame = ndjson({ texts: [`a${LINE_SEP}b`, `c\u2029d`] });
  assert.equal(frame.indexOf(LINE_SEP), -1, "no raw U+2028 survives serialization");
  assert.equal(frame.indexOf("\u2029"), -1, "no raw U+2029 survives serialization");
  assert.equal(frame.split("\n").length, 2, "exactly one line plus the terminator");
  // Escaped, but still the same string once parsed.
  assert.deepEqual(JSON.parse(frame).texts, [`a${LINE_SEP}b`, `c\u2029d`]);
});

test("a chunk containing U+2028 gets an embedding instead of hanging the daemon", async () => {
  const args = tmpArgs(5000);
  await runWarmServer(args, { makeEmbedder: stubEmbedder, exit: () => {} });

  const { sock, lines } = await connectReady(args.socket);
  sock.write(ndjson({ id: 7, texts: [`static let s = " Bci${LINE_SEP}seguros "`] }));

  const deadline = Date.now() + 3000;
  let responses: { id: number; embeddings?: number[][] }[] = [];
  while (Date.now() < deadline) {
    responses = lines.map((l) => JSON.parse(l)).filter((m) => typeof m.id === "number");
    if (responses.length > 0) break;
    await delay(25);
  }

  assert.equal(responses.length, 1, "daemon answered the frame carrying a separator");
  assert.equal(responses[0].id, 7);
  assert.equal(responses[0].embeddings?.length, 1);

  sock.destroy();
});

test("a request between long silent gaps keeps the daemon alive", async () => {
  const args = tmpArgs(300);
  let exitCode: number | undefined;
  await runWarmServer(args, { makeEmbedder: stubEmbedder, exit: (c) => void (exitCode = c) });

  const { sock, lines } = await connectReady(args.socket);

  await delay(300 * 2); // long gap before first request
  sock.write(JSON.stringify({ id: 1, texts: ["hello"] }) + "\n");
  await delay(100);

  const responses = lines.map((l) => JSON.parse(l)).filter((m) => typeof m.id === "number");
  assert.equal(exitCode, undefined, "daemon survived the pre-request gap");
  assert.equal(responses.length, 1, "got an embedding response");
  assert.equal(responses[0].embeddings.length, 1);

  sock.destroy();
});
