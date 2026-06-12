/** Default idle TTL: unload the model this long after the last request. */
export declare const DEFAULT_IDLE_MS = 180000;
/**
 * Per-(dataDir, model) unix socket for the warm embedding daemon. Keyed by a
 * hash of the model so two models never share a socket (their dims differ).
 */
export declare function socketPathFor(dataDir: string, model: string): string;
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
 * clients (CLI invocations) and the long-lived MCP server share one daemon.
 */
export declare function runWarmServer(args: WarmServerArgs): Promise<void>;
