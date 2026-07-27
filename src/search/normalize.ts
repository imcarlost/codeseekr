import type { ContractEdgeKind } from "../types.js";

/**
 * Normalize a raw contract-edge token to the form flow assembly groups on.
 * The whole point: an OpenAPI spec declaring `GET /users/{id}` and an Express
 * handler registering `app.get("/users/:id", ...)` are the same route, but
 * their raw tokens differ purely on path-parameter syntax. Without
 * normalization, cross-repo IDF has no dynamic range at the scale this
 * matters at (see the design doc's "Why cross-repo edges are typed"): every
 * client rephrases the literal, so an unnormalized token match finds almost
 * nothing.
 *
 * Only http_route tokens need this — rpc_method/graphql_op/schema_ref tokens
 * are already canonical identifiers (a dotted name path or a bare type name),
 * so those normalize to themselves (trimmed).
 *
 * NOT attempted here: resolving a route built from `BASE_URL + "/users/" + id`
 * string concatenation in application code. That requires per-language
 * constant folding at the call site, which is a property of the code doing
 * the concatenating, not of the token string itself — out of scope for a
 * pure token normalizer. Flagged in the module doc rather than silently
 * missed, per the plan's "statically determinable base-URL concatenation"
 * being explicitly called out as unfinished work.
 */
export function normalizeToken(kind: ContractEdgeKind, rawToken: string): string {
  if (kind !== "http_route") return rawToken.trim();
  return normalizeRoute(rawToken.trim());
}

/** Path-parameter segment syntaxes across common frameworks, each replaced with the same placeholder. */
const PARAM_SEGMENT_RES: RegExp[] = [
  /^\{.+\}$/, // OpenAPI / Spring: {id}
  /^:[A-Za-z_][\w]*$/, // Express / Rails: :id
  /^\[(?:\.{3})?[A-Za-z_][\w]*\]$/, // Next.js: [id], [...slug]
  /^<[A-Za-z_][\w:]*>$/, // Flask / Django: <id>, <int:id>
  /^\$[A-Za-z_][\w]*$/, // some Go routers: $id
];

function isParamSegment(segment: string): boolean {
  return PARAM_SEGMENT_RES.some((re) => re.test(segment));
}

/**
 * `"GET /users/{id}"` -> `"GET /users/{}"`. A bare path with no leading
 * method (a declaration source that didn't specify one) normalizes the same
 * way, just without a method prefix.
 */
function normalizeRoute(token: string): string {
  const spaceIdx = token.indexOf(" ");
  const hasMethod = spaceIdx > 0 && /^[A-Za-z]+$/.test(token.slice(0, spaceIdx));
  const method = hasMethod ? token.slice(0, spaceIdx).toUpperCase() : undefined;
  const path = hasMethod ? token.slice(spaceIdx + 1) : token;

  const segments = path.split("/").map((seg) => (isParamSegment(seg) ? "{}" : seg));
  let normalizedPath = segments.join("/");
  // Trailing slash is not meaningful for route identity, except the root itself.
  if (normalizedPath.length > 1 && normalizedPath.endsWith("/")) {
    normalizedPath = normalizedPath.slice(0, -1);
  }

  return method ? `${method} ${normalizedPath}` : normalizedPath;
}
