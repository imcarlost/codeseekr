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

type Health = "checking" | "up" | "down";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const BAR_FILL = "█";
const BAR_EMPTY = "░";

// Minimal ANSI helpers (no dependency). Disabled automatically off-TTY.
const ESC = "\x1b[";
const c = {
  dim: (s: string) => `${ESC}2m${s}${ESC}0m`,
  bold: (s: string) => `${ESC}1m${s}${ESC}0m`,
  cyan: (s: string) => `${ESC}36m${s}${ESC}0m`,
  green: (s: string) => `${ESC}32m${s}${ESC}0m`,
  yellow: (s: string) => `${ESC}33m${s}${ESC}0m`,
  red: (s: string) => `${ESC}31m${s}${ESC}0m`,
};

const BLOCK_LINES = 5;
/** Sliding window for the throughput/ETA estimate. */
const RATE_WINDOW_MS = 15_000;

export class IndexDashboard {
  private readonly tty: boolean;
  private readonly out = process.stderr;

  private painted = 0; // lines of the live block currently on screen
  private frame = 0;
  private timer?: NodeJS.Timeout;
  private startedAt = 0;

  private prog: IndexProgress | null = null;
  private peakRss = 0;
  private rss = 0;

  // Throughput from a sliding window of real progress samples (only recorded
  // when the unit count actually advances, so idle ticks never skew the rate).
  // Units are files during phase 1 (structure) and chunks during phase 2
  // (embed); the window resets on a phase change so units never mix.
  private samples: Array<{ t: number; files: number }> = [];
  private lastPhase: IndexProgress["phase"] | null = null;

  // Optional endpoint health, refreshed on a slow cadence (unused for local MLX).
  private health: Health = "checking";
  private healthMs = 0;
  private lastPingAt = 0;
  private pinging = false;

  constructor(private readonly opts: DashboardOptions) {
    this.tty = Boolean(this.out.isTTY);
  }

  start(): void {
    this.startedAt = Date.now();
    if (this.opts.healthUrl) void this.ping();
    if (this.tty) {
      this.out.write(`${ESC}?25l`); // hide cursor
      process.once("exit", () => this.out.write(`${ESC}?25h`));
      this.timer = setInterval(() => this.tick(), 120);
      // Don't keep the event loop alive solely for the animation.
      this.timer.unref?.();
    }
  }

  /** Feed an indexer progress event. */
  update = (p: IndexProgress): void => {
    this.prog = p;
    this.recordSample(p);
    if (!this.tty) this.plainTick();
  };

  /** Print a permanent line above the live block (e.g. a per-repo summary). */
  log(line: string): void {
    if (!this.tty) {
      this.out.write(line + "\n");
      return;
    }
    if (this.painted > 0) this.out.write(`${ESC}${this.painted}A${ESC}0J`);
    this.painted = 0;
    this.out.write(line + "\n");
    this.render();
  }

  /** Tear down the live block, leaving logged lines intact. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.tty) {
      if (this.painted > 0) this.out.write(`${ESC}${this.painted}A${ESC}0J`);
      this.painted = 0;
      this.out.write(`${ESC}?25h`); // restore cursor
    }
  }

  // ---- internals ----------------------------------------------------------

  private tick(): void {
    this.frame = (this.frame + 1) % SPINNER.length;
    this.refreshResources();
    if (this.opts.healthUrl && Date.now() - this.lastPingAt > 5000 && !this.pinging) {
      void this.ping();
    }
    this.render();
  }

  private refreshResources(): void {
    this.rss = process.memoryUsage.rss();
    if (this.rss > this.peakRss) this.peakRss = this.rss;
  }

  /** Record a sample only when the unit count advanced; keep a recent window. */
  private recordSample(p: IndexProgress): void {
    if (p.phase !== this.lastPhase) {
      this.samples = [];
      this.lastPhase = p.phase;
    }
    const cur = p.phase === "embed" ? p.chunksDone ?? 0 : p.filesDone;
    const last = this.samples[this.samples.length - 1];
    if (last && cur === last.files) return;
    this.samples.push({ t: Date.now(), files: cur });
    // Slide the window, but always keep the two most recent points so a stall
    // holds the last good rate instead of dropping to zero.
    const cutoff = Date.now() - RATE_WINDOW_MS;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift();
  }

  /** Files/sec over the current window, or 0 if not yet measurable. */
  private rate(): number {
    if (this.samples.length < 2) return 0;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const dt = (last.t - first.t) / 1000;
    return dt > 0 ? (last.files - first.files) / dt : 0;
  }

  private async ping(): Promise<void> {
    if (!this.opts.healthUrl) return;
    this.pinging = true;
    this.lastPingAt = Date.now();
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch(this.opts.healthUrl, { signal: ctl.signal });
      clearTimeout(to);
      this.health = res.ok ? "up" : "down";
      this.healthMs = Date.now() - t0;
    } catch {
      this.health = "down";
      this.healthMs = 0;
    } finally {
      this.pinging = false;
    }
  }

  private render(): void {
    if (!this.tty) return;
    const lines = this.build();
    let s = "";
    if (this.painted > 0) s += `${ESC}${this.painted}A`;
    s += lines.map((l) => `\r${ESC}2K${l}`).join("\n") + "\n";
    this.out.write(s);
    this.painted = lines.length;
  }

  private build(): string[] {
    const cols = this.out.columns || 80;
    const p = this.prog;
    // Phase 1 (structure) is file-based; phase 2 (embed) is chunk-based.
    const embedding = p?.phase === "embed";
    const unit = embedding ? "chunks" : "files";
    const done = (embedding ? p?.chunksDone : p?.filesDone) ?? 0;
    const total = (embedding ? p?.chunksTotal : p?.filesTotal) ?? 0;
    const pct = total ? done / total : 0;
    const elapsed = (Date.now() - this.startedAt) / 1000;
    const remaining = total - done;
    const rate = this.rate(); // units/sec
    const eta = rate > 0 && remaining > 0 ? remaining / rate : NaN;

    const spin = c.cyan(SPINNER[this.frame]);
    const endpoint = this.opts.healthUrl
      ? `${this.opts.endpoint} ${this.healthDot()}`
      : this.opts.endpoint;
    const phaseLabel = embedding ? "phase 2 · embedding" : "phase 1 · structure";
    const header =
      `${spin} ${c.bold(p?.repo ?? "…")}  ${c.dim("·")}  ${c.yellow(phaseLabel)}  ${c.dim("·")}  ` +
      `${this.opts.provider} ${c.cyan(this.opts.model)}  ${c.dim("·")}  ` +
      `${endpoint}`;

    const barW = clamp(cols - 34, 12, 32);
    const filled = Math.round(pct * barW);
    const bar = c.cyan(BAR_FILL.repeat(filled)) + c.dim(BAR_EMPTY.repeat(barW - filled));
    const barLine =
      `  ${bar} ${c.bold(`${Math.round(pct * 100)}%`)}  ` +
      `${c.dim(`${fmtNum(done)}/${fmtNum(total)} ${unit}`)}`;

    const rateLabel = rate > 0 ? `${fmtNum(Math.round(rate * 60))} ${unit}/min` : `— ${unit}/min`;
    const stats =
      `  ${c.bold(fmtNum(p?.chunks ?? 0))} chunks  ${c.dim("·")}  ${rateLabel}  ${c.dim("·")}  ` +
      `ETA ${fmtDur(eta)}  ${c.dim("·")}  elapsed ${fmtDur(elapsed)}`;

    const res =
      `  ${c.dim("rss")} ${rssColor(this.rss)}  ` +
      `${c.dim(`(peak ${fmtBytes(this.peakRss)})`)}  ${c.dim("·")}  ` +
      `${c.dim("heap")} ${fmtBytes(process.memoryUsage().heapUsed)}`;

    const file = clip(`  ${c.dim("›")} ${p?.currentFile ?? ""}`, cols);

    return [header, barLine, stats, res, file];
  }

  private healthDot(): string {
    if (this.health === "up") return `${c.green("●")} ${c.dim(`${this.healthMs}ms`)}`;
    if (this.health === "down") return `${c.red("●")} ${c.red("unreachable")}`;
    return `${c.yellow("◌")} ${c.dim("checking")}`;
  }

  /** Off-TTY: emit a throttled single line so logs/CI stay readable. */
  private lastPlainAt = 0;
  private plainTick(): void {
    const now = Date.now();
    if (now - this.lastPlainAt < 2000) return;
    this.lastPlainAt = now;
    const p = this.prog!;
    const embedding = p.phase === "embed";
    const done = (embedding ? p.chunksDone : p.filesDone) ?? 0;
    const total = (embedding ? p.chunksTotal : p.filesTotal) ?? 0;
    const unit = embedding ? "chunks" : "files";
    const pct = total ? Math.round((done / total) * 100) : 100;
    this.out.write(
      `  [${p.repo} · ${p.phase}] ${pct}% — ${done}/${total} ${unit}, ${p.chunks} chunks, ` +
        `rss ${fmtBytes(process.memoryUsage.rss())} · ${p.currentFile ?? ""}\n`,
    );
  }
}

// ---- formatting -----------------------------------------------------------

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function fmtBytes(b: number): string {
  if (b >= 1 << 30) return `${(b / (1 << 30)).toFixed(2)} GB`;
  return `${Math.round(b / (1 << 20))} MB`;
}

/** RSS with a color warning as it climbs — green < 1G, yellow < 2G, red beyond. */
function rssColor(b: number): string {
  const s = fmtBytes(b);
  if (b >= 2 * (1 << 30)) return c.red(s);
  if (b >= 1 << 30) return c.yellow(s);
  return c.green(s);
}

function fmtDur(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "--";
  if (seconds >= 360_000) return ">99h"; // backstop against runaway estimates
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** Truncate to terminal width so a wrapped line never breaks the redraw math. */
function clip(s: string, cols: number): string {
  // Caller passes plain text (no ANSI) for clipped lines.
  return s.length > cols ? s.slice(0, Math.max(0, cols - 1)) + "…" : s;
}
