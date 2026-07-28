import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { SearchResult } from "./types.js";
import { parseHandle } from "./search/handles.js";

/** One row of a logged search, in displayed order. */
export interface TelemetryResultRow {
  chunkId: number;
  repo: string;
  relPath: string;
  symbol?: string;
  /** 1-based displayed rank (post-interleave). */
  rank: number;
  denseRank?: number;
  bm25Rank?: number;
  cosine?: number;
  bm25Score?: number;
  distinctiveness?: number;
}

export interface TelemetrySearchRecord {
  type: "search";
  ts: number;
  id: string;
  query: string;
  mode: string;
  repos: string[];
  results: TelemetryResultRow[];
  /** Adjacent-pair indices swapped by interleave() before display, pre-swap positions. */
  swaps: [number, number][];
}

export interface TelemetryInspectRecord {
  type: "inspect";
  ts: number;
  /** The `id` of the search this inspect followed up on, when known. */
  searchId?: string;
  handles: string[];
}

const FILE_NAME = "telemetry.jsonl";

function telemetryPath(dataDir: string): string {
  return path.join(dataDir, FILE_NAME);
}

function appendRecord(dataDir: string, record: TelemetrySearchRecord | TelemetryInspectRecord): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(telemetryPath(dataDir), JSON.stringify(record) + "\n");
  } catch {
    // Telemetry must never break the call it's observing.
  }
}

/** Build and append a search record. Returns the generated search id. */
export function logSearch(
  dataDir: string,
  query: string,
  mode: string,
  repos: string[],
  results: SearchResult[],
  swaps: [number, number][],
): string {
  const id = crypto.randomUUID();
  appendRecord(dataDir, {
    type: "search",
    ts: Date.now(),
    id,
    query,
    mode,
    repos,
    results: results.map((r, i) => ({
      chunkId: r.id,
      repo: r.repoName,
      relPath: r.relPath,
      symbol: r.symbol,
      rank: i + 1,
      denseRank: r.denseRank,
      bm25Rank: r.bm25Rank,
      cosine: r.cosine,
      bm25Score: r.bm25Score,
      distinctiveness: r.distinctiveness,
    })),
    swaps,
  });
  return id;
}

export function logInspect(dataDir: string, handles: string[], searchId?: string): void {
  appendRecord(dataDir, { type: "inspect", ts: Date.now(), searchId, handles });
}

/** Delete the telemetry log, if present. Returns whether a file was removed. */
export function purgeTelemetry(dataDir: string): boolean {
  try {
    fs.unlinkSync(telemetryPath(dataDir));
    return true;
  } catch {
    return false;
  }
}

/**
 * Swap each adjacent pair of `items` independently with probability `prob`,
 * to de-bias inspect-derived relevance judgments from position bias. Returns
 * the (possibly reordered) array and the list of pre-swap index pairs that
 * were swapped, so analysis can correct for it later.
 *
 * Deliberately non-overlapping: after a swap at (i, i+1), the scan resumes at
 * i+2, so no element moves more than one position from its original rank.
 */
export function interleave<T>(
  items: T[],
  prob: number,
  rng: () => number = Math.random,
): { items: T[]; swaps: [number, number][] } {
  if (prob <= 0 || items.length < 2) return { items, swaps: [] };
  const out = items.slice();
  const swaps: [number, number][] = [];
  for (let i = 0; i < out.length - 1; i++) {
    if (rng() < prob) {
      [out[i], out[i + 1]] = [out[i + 1], out[i]];
      swaps.push([i, i + 1]);
      i++; // skip the pair just swapped — non-overlapping
    }
  }
  return { items: out, swaps };
}

/** One position-debiased implicit relevance observation, ready for `bench/lib/calibration.mjs`. */
export interface TelemetryPoint {
  /** The row's `distinctiveness` at search time — the calibration candidate's "stated confidence". */
  predicted: number;
  /** 1 iff a later `inspect()` named this row's handle — the implicit relevance proxy. */
  outcome: 0 | 1;
  /** Inverse-propensity weight correcting for the row's displayed slot (see below). */
  weight: number;
}

/**
 * Turn a `telemetry.jsonl` file's contents into propensity-weighted implicit
 * relevance points, joining each `inspect` record back to the `search` row it
 * named and correcting for the position bias `interleave()` exists to expose.
 *
 * A row that only got examined because a coin flip swapped it into an early
 * slot would otherwise inflate high-distinctiveness precision (top-ranked
 * results ARE disproportionately distinctive, so without correction "examined
 * more" and "more distinctive" are confounded). Since each adjacent pair
 * swaps independently with probability `interleaveProb`, a row's displayed
 * slot came from a single Bernoulli trial against its neighbor's: `weight =
 * 1 / interleaveProb` if the swap fired (it's sitting in the OTHER row's
 * slot), `1 / (1 - interleaveProb)` otherwise. This is a first-order
 * approximation applied uniformly — it does not replay `interleave()`'s
 * non-overlapping scan to work out exactly which rows were eligible to swap
 * on a given pass, so treat the weights as approximately, not exactly,
 * debiased.
 *
 * `interleaveProb` is the CALLER's current config value, not read from the
 * log — records don't carry it per-row, so this assumes it was constant over
 * the file. Rows with no `distinctiveness` (keyword-only searches) carry no
 * signal and are skipped, same as the live `distinctiveness` field itself.
 */
export function derivePropensityWeightedPoints(raw: string, interleaveProb: number): TelemetryPoint[] {
  const searches = new Map<string, TelemetrySearchRecord>();
  const inspected = new Set<string>(); // `${searchId}:${chunkId}`
  let lastSearchId: string | undefined;

  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    let record: TelemetrySearchRecord | TelemetryInspectRecord;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // a corrupt line doesn't cost the rest of the file
    }

    if (record.type === "search") {
      searches.set(record.id, record);
      lastSearchId = record.id;
      continue;
    }

    const targetId = record.searchId !== undefined && searches.has(record.searchId) ? record.searchId : lastSearchId;
    const search = targetId !== undefined ? searches.get(targetId) : undefined;
    if (!search) continue;
    for (const rawHandle of record.handles) {
      const h = parseHandle(rawHandle);
      if (!h) continue;
      const row = search.results.find(
        (r) =>
          r.repo === h.repo &&
          r.relPath === h.relPath &&
          (r.symbol === h.symbolPath || (r.symbol !== undefined && h.symbolPath.endsWith(r.symbol))),
      );
      if (row) inspected.add(`${search.id}:${row.chunkId}`);
    }
  }

  const points: TelemetryPoint[] = [];
  for (const search of searches.values()) {
    for (let i = 0; i < search.results.length; i++) {
      const row = search.results[i];
      if (row.distinctiveness === undefined) continue;
      const swapped = search.swaps.some(([a, b]) => a === i || b === i);
      const weight = swapped
        ? interleaveProb > 0
          ? 1 / interleaveProb
          : 1
        : interleaveProb < 1
          ? 1 / (1 - interleaveProb)
          : 1;
      points.push({ predicted: row.distinctiveness, outcome: inspected.has(`${search.id}:${row.chunkId}`) ? 1 : 0, weight });
    }
  }
  return points;
}
