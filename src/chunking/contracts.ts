/**
 * Contract-source extraction (Phase 5, step 16): pulls typed edges out of
 * schema/IDL files — protobuf, GraphQL SDL, (see openapi.ts) OpenAPI specs,
 * and API-gateway route→scope maps — rather than indexing them as line
 * windows. These are the
 * DECLARE side of a cross-repo flow: "this file defines rpc method X" /
 * "this schema exposes GraphQL operation Y". The USE side (application code
 * referencing a declared token) is detected separately by lexical matching
 * against these tokens (see flows.ts); it is inherently lower-confidence,
 * since a string literal matching a route is a proposal, not a proof.
 *
 * Deliberately not a full grammar: no tree-sitter grammar for .proto or
 * .graphql ships in tree-sitter-wasms, and both formats are simple enough
 * (brace-delimited, line-oriented) that a small brace-tracking scanner
 * extracts the two things that matter — service/rpc pairs and message names
 * for proto; root-operation fields and type names for GraphQL — without the
 * cost of a bespoke parser. It fails soft: anything it doesn't recognize is
 * silently skipped, never a parse error that could abort indexing.
 */

import type { ContractEdge } from "../types.js";
import { extractOpenApiYamlEdges, extractOpenApiJsonEdges } from "./openapi.js";

export type { ContractEdgeKind, ContractEdgeDirection } from "../types.js";
/** Alias kept for readability at extraction call sites — same shape as the stored-pending `ContractEdge`. */
export type ExtractedContractEdge = ContractEdge;

const DECLARED_CONFIDENCE = 1;

/** Extract rpc_method and schema_ref edges from a .proto file. */
export function extractProtoEdges(source: string): ExtractedContractEdge[] {
  const edges: ExtractedContractEdge[] = [];
  const lines = source.split("\n");

  let serviceName: string | null = null;
  let serviceDepth = 0; // brace depth at which the current service body sits
  let depth = 0;

  const SERVICE_RE = /^\s*service\s+(\w+)\s*\{/;
  const RPC_RE = /^\s*rpc\s+(\w+)\s*\(/;
  const MESSAGE_RE = /^\s*message\s+(\w+)\s*\{/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    if (serviceName === null) {
      const svc = SERVICE_RE.exec(line);
      if (svc) {
        serviceName = svc[1];
        serviceDepth = depth + 1; // the '{' just consumed opens this depth
      } else {
        const msg = MESSAGE_RE.exec(line);
        if (msg) {
          edges.push({ line: lineNo, kind: "schema_ref", direction: "declares", token: msg[1], confidence: DECLARED_CONFIDENCE });
        }
      }
    } else {
      const rpc = RPC_RE.exec(line);
      if (rpc) {
        edges.push({
          line: lineNo,
          kind: "rpc_method",
          direction: "declares",
          token: `${serviceName}.${rpc[1]}`,
          confidence: DECLARED_CONFIDENCE,
        });
      }
    }

    depth += countChar(line, "{") - countChar(line, "}");
    if (serviceName !== null && depth < serviceDepth) serviceName = null;
  }

  return edges;
}

/** Root operation types whose fields are GraphQL operations, not plain schema types. */
const ROOT_OPERATION_TYPES = new Set(["Query", "Mutation", "Subscription"]);

/** Extract graphql_op and schema_ref edges from a .graphql / .gql SDL file. */
export function extractGraphQLEdges(source: string): ExtractedContractEdge[] {
  const edges: ExtractedContractEdge[] = [];
  const lines = source.split("\n");

  let typeName: string | null = null;
  let typeDepth = 0;
  let depth = 0;

  const TYPE_RE = /^\s*(?:type|input|interface)\s+(\w+)\b[^{]*\{/;
  // A field line: `name(args): Type` or `name: Type`, not a comment/directive-only line.
  const FIELD_RE = /^\s*(\w+)\s*(?:\([^)]*\))?\s*:\s*\S/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    if (typeName === null) {
      const t = TYPE_RE.exec(line);
      if (t) {
        typeName = t[1];
        typeDepth = depth + 1;
        if (!ROOT_OPERATION_TYPES.has(typeName)) {
          edges.push({ line: lineNo, kind: "schema_ref", direction: "declares", token: typeName, confidence: DECLARED_CONFIDENCE });
        }
      }
    } else if (ROOT_OPERATION_TYPES.has(typeName)) {
      const f = FIELD_RE.exec(line);
      if (f) {
        edges.push({
          line: lineNo,
          kind: "graphql_op",
          direction: "declares",
          token: `${typeName}.${f[1]}`,
          confidence: DECLARED_CONFIDENCE,
        });
      }
    }

    depth += countChar(line, "{") - countChar(line, "}");
    if (typeName !== null && depth < typeDepth) typeName = null;
  }

  return edges;
}

function countChar(line: string, ch: string): number {
  let n = 0;
  for (const c of line) if (c === ch) n++;
  return n;
}

/** `METHOD:/path` — one entry of an API-gateway route→scope map. */
const SCOPE_ROUTE_KEY = /^([A-Z]+):(\/\S*)$/;
/**
 * Share of a JSON object's keys that must look like routes before the file is
 * claimed as a route map. High on purpose: one route-shaped key in an
 * otherwise unrelated config is a coincidence, not a contract source.
 */
const SCOPE_MAP_PURITY = 0.8;

/**
 * Route→scope maps: a flat JSON object keyed by `"METHOD:/path"`, as API
 * gateway authorizers use to decide which scope a route requires.
 *
 * These are contract sources in the sense that matters here — an explicit,
 * exhaustive enumeration of the routes a service exposes — even though they
 * are not an API definition format. Without this, an authorizer repo lands in
 * a multi-repo search with no declared tokens at all, so the client→route
 * bridge that is the whole point of the flow never forms and the only signal
 * left is embedding similarity between a config file and application code,
 * which is weak by construction.
 *
 * Parsed with JSON.parse rather than a grammar: the file is by definition
 * valid JSON, and a failed parse means it isn't one of these.
 */
export function extractRouteScopeMapEdges(source: string): ExtractedContractEdge[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return [];
  const routes = entries.filter(([k, v]) => typeof v === "string" && SCOPE_ROUTE_KEY.test(k));
  if (routes.length === 0 || routes.length < entries.length * SCOPE_MAP_PURITY) return [];

  const lines = source.split("\n");
  return routes.map(([key]) => {
    const [, method, path] = SCOPE_ROUTE_KEY.exec(key)!;
    // JSON.parse loses positions; recover the anchor by finding the key back in
    // the source. A miss falls back to line 1 rather than dropping the edge.
    const idx = lines.findIndex((l) => l.includes(`"${key}"`));
    return {
      line: idx >= 0 ? idx + 1 : 1,
      kind: "http_route" as const,
      direction: "declares" as const,
      token: `${method} ${path}`,
      confidence: DECLARED_CONFIDENCE,
    };
  });
}

/**
 * Dispatch contract-edge extraction by extension. Returns `[]` for anything
 * that isn't a recognized contract source (including a `.yaml`/`.json` file
 * that isn't an OpenAPI spec — see openapi.ts's sniff functions) — never
 * throws, so a malformed contract file degrades to "no edges", not a failed
 * index run.
 */
export async function extractContractEdges(ext: string, source: string): Promise<ExtractedContractEdge[]> {
  try {
    switch (ext.toLowerCase()) {
      case ".proto":
        return extractProtoEdges(source);
      case ".graphql":
      case ".gql":
        return extractGraphQLEdges(source);
      case ".yaml":
      case ".yml":
        return extractOpenApiYamlEdges(source);
      case ".json": {
        // OpenAPI first; a route→scope map is the fallback reading of a .json
        // file, never a competing one.
        const openapi = await extractOpenApiJsonEdges(source);
        return openapi.length > 0 ? openapi : extractRouteScopeMapEdges(source);
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}
