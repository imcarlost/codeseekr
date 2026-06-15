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
/**
 * Run the warm embedding daemon: load the model once, serve newline-delimited
 * JSON embed requests over a unix socket, and exit `idleMs` after the last
 * request so the model doesn't sit resident forever. Multiple short-lived
 * clients (CLI invocations) share one daemon.
 */
export declare function runWarmServer(args: WarmServerArgs): Promise<void>;
