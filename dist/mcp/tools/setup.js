import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { lockfilePath, resolvePython, pythonVersion, MIN_PYTHON } from "../../embedding/pyenv.js";
const WORKER = fileURLToPath(new URL("../../embedding/mlx_embed.py", import.meta.url));
function canImport(python) {
    try {
        return spawnSync(python, ["-c", "import mlx_embeddings"], { encoding: "utf8" }).status === 0;
    }
    catch {
        return false;
    }
}
function runPip(python, args, onLine, timeoutMs = 15 * 60_000) {
    return new Promise((resolve, reject) => {
        const proc = spawn(python, ["-m", "pip", ...args], { stdio: ["ignore", "pipe", "pipe"] });
        let buf = "";
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            proc.kill("SIGKILL");
        }, timeoutMs);
        const flush = (chunk) => {
            buf += chunk;
            const lines = buf.split("\n");
            buf = lines.pop();
            for (const line of lines)
                if (line.trim())
                    onLine(line.trim());
        };
        proc.stdout.setEncoding("utf8");
        proc.stderr.setEncoding("utf8");
        proc.stdout.on("data", flush);
        proc.stderr.on("data", flush);
        proc.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
        });
        proc.on("close", (code) => {
            clearTimeout(timer);
            if (buf.trim())
                onLine(buf.trim());
            if (timedOut) {
                reject(new Error(`pip timed out after ${Math.round(timeoutMs / 60_000)} min — likely dependency-resolution ` +
                    `backtracking. Ensure the venv uses Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+.`));
            }
            else if (code === 0)
                resolve();
            else
                reject(new Error(`pip exited with code ${code}`));
        });
    });
}
function warmupModel(python, model, onStderr, timeoutMs = 20 * 60_000) {
    return new Promise((resolve, reject) => {
        const proc = spawn(python, [WORKER, model], { stdio: ["pipe", "pipe", "pipe"] });
        let stderrBuf = "";
        let stdoutBuf = "";
        let resolved = false;
        const timer = setTimeout(() => {
            if (resolved)
                return;
            proc.kill("SIGKILL");
            reject(new Error(`Model warmup timed out after ${Math.round(timeoutMs / 60_000)} min — the weight download ` +
                `may have stalled. Check your network and retry; the partial download is cached and resumes.`));
        }, timeoutMs);
        const done = () => clearTimeout(timer);
        proc.stderr.setEncoding("utf8");
        proc.stderr.on("data", (d) => {
            stderrBuf += d;
            // Strip ANSI / carriage-return progress bars before surfacing
            const lines = stderrBuf.split(/\r?\n/);
            stderrBuf = lines.pop();
            for (const line of lines) {
                const clean = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
                if (clean)
                    onStderr(clean);
            }
        });
        proc.stdout.setEncoding("utf8");
        proc.stdout.on("data", (d) => {
            stdoutBuf += d;
            const lines = stdoutBuf.split("\n");
            stdoutBuf = lines.pop();
            for (const line of lines) {
                try {
                    const msg = JSON.parse(line.trim());
                    if (msg.type === "ready") {
                        resolved = true;
                        done();
                        proc.kill();
                        resolve(msg.dim ?? 0);
                    }
                    else if (msg.type === "fatal") {
                        done();
                        proc.kill();
                        reject(new Error(msg.error ?? "MLX worker failed to start"));
                    }
                }
                catch {
                    // non-JSON stdout line; ignore
                }
            }
        });
        proc.on("error", (e) => {
            done();
            reject(e);
        });
        proc.on("close", (code) => {
            done();
            if (!resolved) {
                reject(new Error(`Worker exited (code ${code}).${stderrBuf.trim() ? `\n${stderrBuf.trim()}` : ""}`));
            }
        });
    });
}
/** `codeseekr_setup` — provision the Python env and warm up the embedding model. */
export function registerSetup(server, seekr) {
    server.registerTool("codeseekr_setup", {
        title: "Set up embedding runtime",
        description: "Provision the Python environment and warm up the embedding model before the first index. " +
            "Safe to run multiple times — skips already-completed steps. Reports progress at each stage " +
            "so you can see what is happening instead of waiting silently.",
        inputSchema: {},
    }, async (_args, extra) => {
        const log = [];
        const cfg = seekr.config;
        const venvDir = path.join(cfg.dataDir, "pyenv");
        const venvPython = path.join(venvDir, "bin", "python");
        const model = cfg.embedding.model;
        const TOTAL = 4;
        /** Send an MCP progress notification (fire-and-forget) and append to the log. */
        const notify = (step, message) => {
            log.push(message);
            const token = extra._meta?.progressToken;
            if (token !== undefined) {
                extra
                    .sendNotification({
                    method: "notifications/progress",
                    params: { progressToken: token, progress: step, total: TOTAL, message },
                })
                    .catch(() => { });
            }
        };
        // ── Step 1: resolve Python ────────────────────────────────────────────────
        notify(1, "Step 1/4: Checking Python environment…");
        let python = cfg.embedding.python;
        if (canImport(python)) {
            notify(1, `  ✓ mlx-embeddings already available via ${python}`);
        }
        else if (canImport(venvPython)) {
            python = venvPython;
            notify(1, "  ✓ mlx-embeddings already available in managed venv");
        }
        else {
            // ── Step 2: create venv ────────────────────────────────────────────────
            if (!fs.existsSync(venvPython)) {
                // Gate on Python ≥3.10 up front: a 3.9 venv sends pip into a multi-minute
                // dependency-resolution backtrack (mlx-vlm → scipy>=1.15.3 has no <3.10 wheels).
                const resolved = resolvePython(python);
                if (resolved.error) {
                    return {
                        content: [{ type: "text", text: `${resolved.error}\n\n${log.join("\n")}` }],
                        isError: true,
                    };
                }
                const [maj, min] = resolved.version;
                notify(1, `  Creating Python ${maj}.${min} venv at ${venvDir} …`);
                fs.mkdirSync(cfg.dataDir, { recursive: true });
                const r = spawnSync(resolved.python, ["-m", "venv", venvDir], { encoding: "utf8" });
                if (r.status !== 0) {
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Failed to create Python venv:\n${r.stderr}\n\n${log.join("\n")}`,
                            },
                        ],
                        isError: true,
                    };
                }
                notify(1, `  ✓ Venv created at ${venvDir} (Python ${maj}.${min})`);
            }
            else {
                // An existing venv on Python <3.10 will never resolve the install; surface
                // an actionable message instead of letting pip fail on the scipy constraint.
                const v = pythonVersion(venvPython);
                const ok = v && (v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1]));
                if (!ok) {
                    return {
                        content: [
                            {
                                type: "text",
                                text: `The existing managed venv at ${venvDir} uses Python ${v ? `${v[0]}.${v[1]}` : "unknown"}, ` +
                                    `but codeseekr needs ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+ ` +
                                    `(mlx-embeddings → mlx-vlm → scipy>=1.15.3 has no wheels for <3.10).\n` +
                                    `Fix: delete the venv and re-run setup with a newer Python — ` +
                                    `\`rm -rf ${venvDir}\`, then ensure python3.10+ is on PATH or set CODESEEKR_PYTHON.\n\n` +
                                    log.join("\n"),
                            },
                        ],
                        isError: true,
                    };
                }
                notify(1, `  Venv already exists at ${venvDir} (Python ${v[0]}.${v[1]})`);
            }
            python = venvPython;
            // Upgrade pip first: its modern resolver fails fast on unsatisfiable
            // constraints instead of silently backtracking for many minutes.
            notify(2, "Step 2/4: Upgrading pip …");
            try {
                await runPip(python, ["install", "--upgrade", "pip"], (line) => notify(2, `  pip: ${line}`), 5 * 60_000);
            }
            catch (e) {
                return {
                    content: [
                        { type: "text", text: `pip self-upgrade failed: ${e.message}\n\n${log.join("\n")}` },
                    ],
                    isError: true,
                };
            }
            // ── Step 3: pip install ────────────────────────────────────────────────
            const lock = lockfilePath();
            notify(2, `Step 2/4: Installing the pinned MLX runtime from ${path.basename(lock)} (first run only — may take a few minutes) …`);
            try {
                // --no-deps: the lockfile is the complete, pinned closure — install it
                // verbatim so pip never resolves (and never backtracks).
                await runPip(python, ["install", "--no-deps", "-r", lock], (line) => {
                    notify(2, `  pip: ${line}`);
                });
                notify(2, "  ✓ MLX embedding runtime installed");
            }
            catch (e) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `pip install failed: ${e.message}\n\n${log.join("\n")}`,
                        },
                    ],
                    isError: true,
                };
            }
        }
        // ── Step 3 (display): warm up the model ───────────────────────────────────
        notify(3, `Step 3/4: Loading model ${model} … (first run downloads model weights — this can take several minutes)`);
        let dim;
        try {
            dim = await warmupModel(python, model, (line) => {
                notify(3, `  ${line}`);
            });
        }
        catch (e) {
            return {
                content: [
                    {
                        type: "text",
                        text: `Model warmup failed: ${e.message}\n\n${log.join("\n")}`,
                    },
                ],
                isError: true,
            };
        }
        // ── Step 4: done ──────────────────────────────────────────────────────────
        notify(4, `Step 4/4: Setup complete — model loaded (${dim}-dim). You can now call codeseekr_index.`);
        return { content: [{ type: "text", text: log.join("\n") }] };
    });
}
//# sourceMappingURL=setup.js.map