import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { SearchResult } from "./types.js";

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
