/**
 * Live indexing dashboard. Renders a sticky multi-line status block at the
 * bottom of the terminal (spinner, progress bar, throughput/ETA, memory,
 * current file) and lets callers print permanent lines above it via `log()`.
 * Falls back to throttled plain lines when stderr is not a TTY.
 *
 * Memory is shown prominently on purpose: grammar compilation and embedding can
 * push RSS hard, and watching it climb is the first warning of trouble.
 */
import type { IndexProgress } from "../indexer/indexer.js";
export interface DashboardOptions {
    provider: string;
    model: string;
    /** Endpoint label shown in the header, e.g. "localhost:11434". */
    endpoint: string;
    /** URL to GET for a liveness check; omit to skip health probes. */
    healthUrl?: string;
}
export declare class IndexDashboard {
    private readonly opts;
    private readonly tty;
    private readonly out;
    private painted;
    private frame;
    private timer?;
    private startedAt;
    private prog;
    private peakRss;
    private rss;
    private samples;
    private health;
    private healthMs;
    private lastPingAt;
    private pinging;
    constructor(opts: DashboardOptions);
    start(): void;
    /** Feed an indexer progress event. */
    update: (p: IndexProgress) => void;
    /** Print a permanent line above the live block (e.g. a per-repo summary). */
    log(line: string): void;
    /** Tear down the live block, leaving logged lines intact. */
    stop(): void;
    private tick;
    private refreshResources;
    /** Record a sample only when files actually advanced; keep a recent window. */
    private recordSample;
    /** Files/sec over the current window, or 0 if not yet measurable. */
    private rate;
    private ping;
    private render;
    private build;
    private healthDot;
    /** Off-TTY: emit a throttled single line so logs/CI stay readable. */
    private lastPlainAt;
    private plainTick;
}
