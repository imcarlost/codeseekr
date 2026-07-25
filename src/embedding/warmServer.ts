import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { MlxEmbedder } from "./mlx.js";
import { DEFAULT_IDLE_MS, ndjson, socketPathFor } from "./warmSocket.js";

export { DEFAULT_IDLE_MS, socketPathFor } from "./warmSocket.js";

export interface WarmServerArgs {
  socket: string;
  model: string;
  python: string;
  dataDir: string;
  autoSetup: boolean;
  batchSize: number;
  maxLength: number;
  idleMs: number;
}

/** Minimal embedder surface the daemon needs. */
export interface WarmServerEmbedder {
  dimensions(): Promise<number>;
  embed(texts: string[]): Promise<number[][]>;
  close(): void;
}

export interface WarmServerDeps {
  /** Override the embedder (tests inject an MLX-free stub). */
  makeEmbedder?: (args: WarmServerArgs) => WarmServerEmbedder;
  /** Stop the process instead of `process.exit` (tests assert on shutdown). */
  exit?: (code: number) => void;
}

/**
 * Run the warm embedding daemon: load the model once, serve newline-delimited
 * JSON embed requests over a unix socket, and exit `idleMs` after the last
 * request so the model doesn't sit resident forever. Multiple short-lived
 * clients (CLI invocations) share one daemon.
 */
export async function runWarmServer(args: WarmServerArgs, deps: WarmServerDeps = {}): Promise<void> {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  // This daemon is a separate process that never opens a Store, so it can't rely
  // on the Store's mkdir. Ensure the data dir exists before we bind the socket or
  // write the daemon log there — otherwise a fresh dataDir ENOENTs the listen().
  fs.mkdirSync(args.dataDir, { recursive: true });

  // Another daemon already serving this socket? Defer to it.
  if (await isLive(args.socket)) {
    log(args, "another daemon already live — exiting");
    return;
  }
  try {
    fs.unlinkSync(args.socket); // clear a stale socket from a crashed daemon
  } catch {
    /* nothing to clear */
  }

  const embedder: WarmServerEmbedder = deps.makeEmbedder
    ? deps.makeEmbedder(args)
    : new MlxEmbedder({
        model: args.model,
        python: args.python,
        batchSize: args.batchSize,
        maxLength: args.maxLength,
        dataDir: args.dataDir,
        autoSetup: args.autoSetup,
      });
  // Start loading immediately, in parallel with binding the socket.
  const modelReady = embedder.dimensions();
  modelReady.catch((err: Error) => {
    log(args, `model load failed: ${err.message}`);
    setTimeout(() => exit(1), 1000); // let connected clients read the fatal
  });

  let inFlight = 0;
  let connections = 0;
  let idleTimer: NodeJS.Timeout | undefined;
  const shutdown = () => {
    // Never unload while anyone is connected or a request is running: a client
    // can connect and then spend minutes scanning/chunking before its first
    // embed request, and that gap must not look like idleness.
    if (connections > 0 || inFlight > 0) return armIdle();
    log(args, `idle timeout — no clients connected for ${args.idleMs}ms; unloading model and exiting`);
    try {
      embedder.close();
    } catch {
      /* already gone */
    }
    cleanup();
    exit(0);
  };
  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  // Arm the idle countdown only when fully quiescent. While a client is
  // connected (or a request is in flight) the timer stays disarmed, so a slow
  // chunk phase can never trip it. The countdown begins when the last client
  // disconnects, keeping the daemon warm for the next CLI invocation.
  const armIdle = () => {
    clearIdle();
    if (connections > 0 || inFlight > 0) return;
    idleTimer = setTimeout(shutdown, args.idleMs);
  };

  const server = net.createServer((sock) => {
    sock.setEncoding("utf8");
    connections++;
    clearIdle(); // a client is here — hold the model resident
    let counted = true;
    const dropped = () => {
      if (!counted) return;
      counted = false;
      connections--;
      armIdle(); // begin the idle countdown only once the last client leaves
    };
    modelReady.then(
      (dim) => sock.write(ndjson({ type: "ready", dim, model: args.model })),
      (err: Error) => {
        sock.write(ndjson({ type: "fatal", error: err.message }));
        sock.end();
      },
    );
    const rl = createInterface({ input: sock });
    rl.on("line", async (line) => {
      line = line.trim();
      if (!line) return;
      let req: { id?: number; texts?: string[] };
      try {
        req = JSON.parse(line);
      } catch {
        return;
      }
      clearIdle();
      inFlight++;
      try {
        const embeddings = await embedder.embed(req.texts ?? []);
        sock.write(ndjson({ id: req.id, embeddings }));
      } catch (err) {
        // An error message can quote the offending source (and so carry a
        // separator of its own) — serialize it the same way as any other frame.
        sock.write(ndjson({ id: req.id, error: (err as Error).message }));
      } finally {
        inFlight--;
        armIdle();
      }
    });
    sock.on("error", () => {
      /* client vanished mid-stream — ignore; 'close' handles bookkeeping */
    });
    sock.on("close", dropped);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    // Lost a spawn race with another daemon, or the socket is taken.
    if (err.code === "EADDRINUSE") {
      log(args, "lost bind race — exiting");
      exit(0);
      return;
    }
    log(args, `server error: ${err.message}`);
    exit(1);
  });

  const cleanup = () => {
    try {
      server.close();
    } catch {
      /* not listening */
    }
    try {
      fs.unlinkSync(args.socket);
    } catch {
      /* already gone */
    }
  };
  process.on("SIGTERM", () => {
    cleanup();
    exit(0);
  });
  process.on("exit", cleanup);

  server.listen(args.socket, () => {
    log(args, `listening on ${args.socket} (idle ${args.idleMs}ms, armed only when no client is connected)`);
    armIdle();
  });
}

/** True if something is already accepting connections on the socket. */
function isLive(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(socket);
    const done = (v: boolean) => {
      c.destroy();
      resolve(v);
    };
    c.once("connect", () => done(true));
    c.once("error", () => resolve(false));
    setTimeout(() => done(false), 500);
  });
}

function log(args: WarmServerArgs, msg: string): void {
  try {
    fs.appendFileSync(
      path.join(args.dataDir, "embed-daemon.log"),
      `[${new Date().toISOString()}] ${msg}\n`,
    );
  } catch {
    /* logging is best-effort */
  }
}

/** Parse `--key value` pairs from argv. */
function parseArgs(argv: string[]): WarmServerArgs {
  const m = new Map<string, string>();
  for (let i = 0; i < argv.length - 1; i += 2) m.set(argv[i].replace(/^--/, ""), argv[i + 1]);
  return {
    socket: m.get("socket")!,
    model: m.get("model")!,
    python: m.get("python") ?? "python3",
    dataDir: m.get("data-dir")!,
    autoSetup: m.get("auto-setup") !== "false",
    batchSize: Number(m.get("batch-size") ?? 16),
    maxLength: Number(m.get("max-length") ?? 1024),
    idleMs: Number(m.get("idle-ms") ?? DEFAULT_IDLE_MS),
  };
}

// Entry point when run directly: `node warmServer.js --socket … --model … …`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runWarmServer(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
