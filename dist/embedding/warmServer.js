import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { MlxEmbedder } from "./mlx.js";
/** Default idle TTL: unload the model this long after the last request. */
export const DEFAULT_IDLE_MS = 180_000;
/**
 * Per-(dataDir, model) unix socket for the warm embedding daemon. Keyed by a
 * hash of the model so two models never share a socket (their dims differ).
 */
export function socketPathFor(dataDir, model) {
    const hash = crypto.createHash("sha256").update(model).digest("hex").slice(0, 8);
    return path.join(dataDir, `embed-${hash}.sock`);
}
/**
 * Run the warm embedding daemon: load the model once, serve newline-delimited
 * JSON embed requests over a unix socket, and exit `idleMs` after the last
 * request so the model doesn't sit resident forever. Multiple short-lived
 * clients (CLI invocations) and the long-lived MCP server share one daemon.
 */
export async function runWarmServer(args) {
    // Another daemon already serving this socket? Defer to it.
    if (await isLive(args.socket)) {
        log(args, "another daemon already live — exiting");
        return;
    }
    try {
        fs.unlinkSync(args.socket); // clear a stale socket from a crashed daemon
    }
    catch {
        /* nothing to clear */
    }
    const embedder = new MlxEmbedder({
        model: args.model,
        python: args.python,
        batchSize: args.batchSize,
        maxLength: args.maxLength,
        dataDir: args.dataDir,
        autoSetup: args.autoSetup,
    });
    // Start loading immediately, in parallel with binding the socket.
    const modelReady = embedder.dimensions();
    modelReady.catch((err) => {
        log(args, `model load failed: ${err.message}`);
        setTimeout(() => process.exit(1), 1000); // let connected clients read the fatal
    });
    let inFlight = 0;
    let idleTimer;
    const shutdown = () => {
        if (inFlight > 0)
            return resetIdle();
        log(args, "idle timeout — unloading model and exiting");
        try {
            embedder.close();
        }
        catch {
            /* already gone */
        }
        cleanup();
        process.exit(0);
    };
    const resetIdle = () => {
        if (idleTimer)
            clearTimeout(idleTimer);
        idleTimer = setTimeout(shutdown, args.idleMs);
    };
    const server = net.createServer((sock) => {
        sock.setEncoding("utf8");
        modelReady.then((dim) => sock.write(JSON.stringify({ type: "ready", dim, model: args.model }) + "\n"), (err) => {
            sock.write(JSON.stringify({ type: "fatal", error: err.message }) + "\n");
            sock.end();
        });
        const rl = createInterface({ input: sock });
        rl.on("line", async (line) => {
            line = line.trim();
            if (!line)
                return;
            let req;
            try {
                req = JSON.parse(line);
            }
            catch {
                return;
            }
            resetIdle();
            inFlight++;
            try {
                const embeddings = await embedder.embed(req.texts ?? []);
                sock.write(JSON.stringify({ id: req.id, embeddings }) + "\n");
            }
            catch (err) {
                sock.write(JSON.stringify({ id: req.id, error: err.message }) + "\n");
            }
            finally {
                inFlight--;
                resetIdle();
            }
        });
        sock.on("error", () => {
            /* client vanished mid-stream — ignore */
        });
    });
    server.on("error", (err) => {
        // Lost a spawn race with another daemon, or the socket is taken.
        if (err.code === "EADDRINUSE") {
            log(args, "lost bind race — exiting");
            process.exit(0);
        }
        log(args, `server error: ${err.message}`);
        process.exit(1);
    });
    const cleanup = () => {
        try {
            server.close();
        }
        catch {
            /* not listening */
        }
        try {
            fs.unlinkSync(args.socket);
        }
        catch {
            /* already gone */
        }
    };
    process.on("SIGTERM", () => {
        cleanup();
        process.exit(0);
    });
    process.on("exit", cleanup);
    server.listen(args.socket, () => {
        log(args, `listening on ${args.socket} (idle ${args.idleMs}ms)`);
        resetIdle();
    });
}
/** True if something is already accepting connections on the socket. */
function isLive(socket) {
    return new Promise((resolve) => {
        const c = net.connect(socket);
        const done = (v) => {
            c.destroy();
            resolve(v);
        };
        c.once("connect", () => done(true));
        c.once("error", () => resolve(false));
        setTimeout(() => done(false), 500);
    });
}
function log(args, msg) {
    try {
        fs.appendFileSync(path.join(args.dataDir, "embed-daemon.log"), `[${new Date().toISOString()}] ${msg}\n`);
    }
    catch {
        /* logging is best-effort */
    }
}
/** Parse `--key value` pairs from argv. */
function parseArgs(argv) {
    const m = new Map();
    for (let i = 0; i < argv.length - 1; i += 2)
        m.set(argv[i].replace(/^--/, ""), argv[i + 1]);
    return {
        socket: m.get("socket"),
        model: m.get("model"),
        python: m.get("python") ?? "python3",
        dataDir: m.get("data-dir"),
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
//# sourceMappingURL=warmServer.js.map