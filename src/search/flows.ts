import type { ContractEdgeKind, ContractEdgeDirection, Repo } from "../types.js";
import type { Store } from "../storage/store.js";

/**
 * Flow assembly (Phase 5, step 19): groups contract edges sharing a
 * normalized token into a ranked "flow" — a cross-repo bridge, not a
 * single-file match. The flow handle is the normalized token itself, which
 * survives reindex the same way a route's identity does: files move,
 * chunk ids churn, but "GET /users/{}" still means the same contract.
 *
 * Role model: the plan's fuller vision scores role coverage across a
 * five-stage pipeline (client -> transport -> handler -> domain ->
 * persistence). That requires classifying which pipeline stage a given file
 * plays, which is a much larger per-language static-analysis project. This
 * implementation uses a coarser, honestly-scoped two-role model instead:
 * `declares` (a contract source — the schema IS the handler-side contract)
 * and `uses` (application code lexically referencing the declared token).
 * Cross-repo breadth (how many distinct repos touch the token) stands in for
 * role coverage — it is the part of "role coverage" that is actually
 * cheap and reliable to compute, and it is the property that makes a flow
 * interesting in the first place.
 *
 * The `uses` side is NOT extracted at index time (that would mean scanning
 * every chunk against every declared token — expensive and mostly wasted,
 * since only cross-repo candidates matter). It is computed lazily here, per
 * candidate token, via `Store.findChunksContainingAll` — a lexical proposal,
 * confidence-tagged lower than a declaration, never claimed as proof.
 */

export interface FlowMember {
  repo: string;
  relPath: string;
  absPath: string;
  line: number;
  kind: ContractEdgeKind;
  direction: ContractEdgeDirection;
  rawToken: string;
  confidence: number;
}

export interface Flow {
  /** The normalized bridge token — stable across reindex. */
  handle: string;
  kind: ContractEdgeKind;
  /** Distinct repos this flow spans, sorted. */
  repos: string[];
  /** Contract-source declarations of this token. */
  declares: FlowMember[];
  /** Application code lexically referencing this token (proposed, not proven). */
  uses: FlowMember[];
  /** Ranking score: repo breadth dominates, then edge strength (declared over inferred). */
  score: number;
}

const USES_CONFIDENCE = 0.4;
/** How many candidate uses-chunks to fetch per token before dedup/exclusion. */
const USES_FETCH_LIMIT = 20;
/**
 * How many candidate tokens to build flows for per call — bounds the
 * lexical-scan cost.
 *
 * 50 was calibrated when `findChunksContainingAll` reduced each needle to its
 * longest word and scanned a capped, unordered candidate pool: every token was
 * both expensive and unreliable, so scanning few was the only option. With the
 * needle's own words ANDed in FTS and the substring test pushed into SQL, a
 * token costs ~1.7ms against a 165k-chunk index (measured: 495 tokens across
 * three real repos in ~820ms). The old budget silently truncated an
 * authorizer's route list at a tenth of its size, so which routes could form a
 * flow came down to their arbitrary position in the token list.
 */
const DEFAULT_TOKEN_BUDGET = 500;

export interface AssembleFlowsOptions {
  /** Restrict to these repo names/paths; empty/undefined scopes to all registered repos. */
  repos?: string[];
  /** Max flows returned, highest-scoring first (default 20). */
  limit?: number;
}

/**
 * The needle(s) a chunk's content must ALL contain to count as a lexical use
 * of `normalizedToken`. http_route splits on the "{}" placeholder so a
 * multi-parameter route ("/orgs/{}/repos/{}") requires every static segment
 * present, not just the first. Other kinds use the leaf identifier — a
 * generated RPC/GraphQL client call site names the method, not the fully
 * dotted service path.
 */
export function needlesFor(kind: ContractEdgeKind, normalizedToken: string): string[] {
  if (kind === "http_route") {
    const spaceIdx = normalizedToken.indexOf(" ");
    const hasMethod = spaceIdx > 0 && /^[A-Z]+$/.test(normalizedToken.slice(0, spaceIdx));
    const routePath = hasMethod ? normalizedToken.slice(spaceIdx + 1) : normalizedToken;
    // Deliberately does NOT require the HTTP method itself to appear near the
    // path — a fetch()/axios call's method is often set via a separate
    // options arg or a wrapper (`api.delete(url)`), not string-adjacent to
    // the URL. Verified false-positive: a client calling only GET /users/{id}
    // still gets proposed as a "use" of DELETE /users/{id} too, since both
    // routes share the static segment "/users/". This is the known
    // false-bridge source the plan's Phase 5 gate asks to measure — method
    // conflation, not path confusion. Narrowing it needs call-site method
    // detection, which is language-specific and out of scope here.
    return routePath
      .split("{}")
      .map((s) => s.trim())
      .filter((s) => s.length > 1 && s !== "/");
  }
  const leaf = normalizedToken.split(".").pop() ?? normalizedToken;
  return [leaf];
}

/** repo score, member score. Repo breadth is the dominant term on purpose — see the module doc. */
function scoreFlow(repos: Set<string>, declares: FlowMember[], uses: FlowMember[]): number {
  const declareStrength = declares.reduce((s, d) => s + d.confidence, 0) * 2;
  const useStrength = uses.reduce((s, u) => s + u.confidence, 0);
  return repos.size * 10 + declareStrength + useStrength;
}

/**
 * Build the ranked flow list. Read-only, no store writes: tokens and
 * declared edges come straight from contract_edges; uses are proposed fresh
 * each call (never persisted), so a flow always reflects the current index,
 * not a stale scan.
 */
export function assembleFlows(store: Store, opts: AssembleFlowsOptions = {}): Flow[] {
  const repoIds = resolveRepoIds(store, opts.repos);
  if (repoIds && repoIds.length === 0) return [];

  const tokens = store.getDeclaredContractTokens(repoIds).slice(0, DEFAULT_TOKEN_BUDGET);
  const flows: Flow[] = [];

  for (const token of tokens) {
    const edges = store.getContractEdgesByToken(token, repoIds);
    const declared = edges.filter((e) => e.direction === "declares");
    if (declared.length === 0) continue; // nothing to anchor a flow on

    const kind = declared[0].kind;
    const declares: FlowMember[] = declared.map((d) => ({
      repo: d.repoName,
      relPath: d.relPath,
      absPath: d.absPath,
      line: d.line,
      kind: d.kind,
      direction: d.direction,
      rawToken: d.rawToken,
      confidence: d.confidence,
    }));
    const declaredLocations = new Set(declared.map((d) => `${d.repoId}:${d.relPath}`));

    const needles = needlesFor(kind, token);
    const candidates = needles.length > 0 ? store.findChunksContainingAll(needles, { repoIds, limit: USES_FETCH_LIMIT }) : [];
    const uses: FlowMember[] = candidates
      .filter((c) => !declaredLocations.has(`${c.repoId}:${c.relPath}`)) // exclude the declaring file(s) themselves
      .map((c) => ({
        repo: c.repoName,
        relPath: c.relPath,
        absPath: c.absPath,
        line: c.startLine,
        kind,
        direction: "uses" as const,
        rawToken: token,
        confidence: USES_CONFIDENCE,
      }));

    const repos = new Set<string>([...declares.map((d) => d.repo), ...uses.map((u) => u.repo)]);
    if (repos.size < 2) continue; // cross-repo is the point; a single-repo bridge isn't a flow

    flows.push({
      handle: token,
      kind,
      repos: [...repos].sort(),
      declares,
      uses,
      score: scoreFlow(repos, declares, uses),
    });
  }

  flows.sort((a, b) => b.score - a.score || a.handle.localeCompare(b.handle));
  return flows.slice(0, opts.limit ?? 20);
}

/** Mirrors HybridSearch's own repo-name resolution (undefined = no filter, unknown names silently skipped). */
function resolveRepoIds(store: Store, names?: string[]): number[] | undefined {
  if (!names || names.length === 0) return undefined;
  const repos: Repo[] = [];
  for (const name of names) {
    const repo = store.getRepoByName(name) ?? store.getRepoByPath(name);
    if (repo) repos.push(repo);
  }
  return repos.map((r) => r.id);
}
