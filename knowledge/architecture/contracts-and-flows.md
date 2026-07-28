# Contracts & cross-repo flows

Call edges answer "who calls this function" — inside one repo. They say nothing about the thing a fleet actually runs on: an iOS app calling a route that a Go service declares in an OpenAPI spec, a client generated from a `.proto`, a screen consuming a GraphQL operation. Those are **contract edges**, and grouping them into **flows** is how `codeseekr flows` answers "what depends on this API".

Nothing here involves the embedding model.

## The two sides of a flow

| Side | What it is | Confidence |
| --- | --- | --- |
| `declares` | A schema/IDL file defining the thing: an OpenAPI `paths` entry, a `.proto` `rpc`, a GraphQL root-operation field, a message/type name | `1.0` — extracted from real structure |
| `uses` | Application code lexically referencing a declared token | `0.4` — a **proposal**, never a proven call site |

That asymmetry is the whole honesty of this feature. A declaration is parsed. A use is a string match. The output labels them differently and the tool descriptions say so; a `uses` location is a lead to verify.

## Extraction (index time)

`src/chunking/contracts.ts` dispatches on file extension during phase 1, alongside chunking. It fails soft — anything unrecognised yields `[]`, never a parse error that could abort an index run.

| Extension | Extractor | Edges produced |
| --- | --- | --- |
| `.proto` | brace-tracking scanner | `rpc_method` (`Service.Method`), `schema_ref` (`message` names) |
| `.graphql`, `.gql` | brace-tracking scanner | `graphql_op` (`Query.field`, `Mutation.field`, `Subscription.field`), `schema_ref` (other `type`/`input`/`interface` names) |
| `.json` | tree-sitter (`tree-sitter-json.wasm`) | `http_route`, one per (method, path) in `paths` |
| `.yaml`, `.yml` | indentation-tracking line scanner | `http_route`, same |

Two deliberate departures from "just parse it":

**No grammar for proto/GraphQL.** `tree-sitter-wasms` ships neither, and both formats are brace-delimited and line-oriented enough that a small scanner gets the two things that matter — service/rpc pairs and type names — without the cost of a bespoke parser.

**No grammar for YAML.** `tree-sitter-yaml.wasm` fails under this repo's pinned `web-tree-sitter` (its external scanner, which YAML needs for indentation-sensitive lexing, throws `resolved is not a function` on every input — verified directly). Rather than ship silently-broken OpenAPI YAML support, the fallback follows real block-mapping structure by indent rather than pretending a flat line window is "structural". Worth revisiting if a working grammar lands.

`.json`/`.yaml` files are sniffed first (`looksLikeOpenApiJson` / `looksLikeOpenApiYaml`); a config file that happens to be YAML produces no edges.

Edges land in the `contract_edges` table (`kind`, `direction`, `raw_token`, `normalized_token`, `confidence`, plus the usual anchor), cascade-deleted with their file and repo like everything else.

## Token normalization

An OpenAPI spec declaring `GET /users/{id}` and an Express handler registering `app.get("/users/:id", …)` are the same route — but their raw tokens differ purely on path-parameter syntax. Without normalization, cross-repo matching finds almost nothing, because every framework rephrases the literal.

`src/search/normalize.ts` rewrites every recognised parameter segment to one placeholder:

| Syntax | Example | Frameworks |
| --- | --- | --- |
| `{name}` | `/users/{id}` | OpenAPI, Spring |
| `:name` | `/users/:id` | Express, Rails |
| `[name]`, `[...name]` | `/users/[id]` | Next.js |
| `<name>`, `<int:name>` | `/users/<id>` | Flask, Django |
| `$name` | `/users/$id` | some Go routers |

All of the above normalize to `GET /users/{}`. The method is upper-cased; a trailing slash is dropped (except at the root). Other kinds (`rpc_method`, `graphql_op`, `schema_ref`) are already canonical identifiers and normalize to themselves, trimmed.

**Not attempted:** resolving a route built by concatenation (`BASE_URL + "/users/" + id`). That needs per-language constant folding at the call site — a property of the concatenating code, not of the token string — so it is out of scope for a pure normalizer and flagged rather than silently missed.

## Flow assembly (query time)

`assembleFlows` (`src/search/flows.ts`) is read-only and writes nothing:

1. Take up to 50 candidate normalized tokens that have at least one `declares` edge in scope.
2. Fetch that token's declarations from `contract_edges`.
3. Compute the `uses` side **lazily**, per token, via `Store.findChunksContainingAll` over the chunk text. Declaring files exclude themselves.
4. Drop any token whose declarations and uses all sit in **one repo** — cross-repo is the point; a single-repo bridge is not a flow.
5. Score and rank.

The `uses` side is deliberately not extracted at index time: that would mean scanning every chunk against every declared token, which is expensive and mostly wasted since only cross-repo candidates matter. Computing it per call also means a flow always reflects the current index rather than a stale scan.

### What counts as a "use"

`needlesFor` decides the literal(s) a chunk must contain:

- **`http_route`**: every static segment of the normalized path, split on `{}`. So `/orgs/{}/repos/{}` requires both `/orgs/` and `/repos/` to be present, not just the first.
- **everything else**: the leaf identifier — a generated RPC/GraphQL client call site names the method, not the fully dotted service path.

A known, measured false-positive: the HTTP **method** is not required to appear near the path, because a call site's method is usually set through a separate options argument or a wrapper (`api.delete(url)`) rather than string-adjacent to the URL. So a client that only calls `GET /users/{id}` is also proposed as a use of `DELETE /users/{id}`. This is *method conflation*, not path confusion; narrowing it needs language-specific call-site method detection.

### Ranking

```
score = (distinct repos × 10) + (Σ declare confidence × 2) + (Σ use confidence)
```

Repo breadth dominates on purpose. The plan's fuller vision scored role coverage across a five-stage pipeline (client → transport → handler → domain → persistence), which requires classifying which stage each file plays — a much larger per-language static-analysis project. Cross-repo breadth is the part of "role coverage" that is cheap and reliable to compute, and it is what makes a flow interesting in the first place.

The flow's handle is the normalized token itself, which survives reindex the way a route's identity does: files move, chunk ids churn, but `GET /users/{}` still means the same contract.

## Using it

```bash
codeseekr flows                      # every cross-repo flow, ranked
codeseekr flows -r api ios-app       # scoped
codeseekr flows -k 5                 # top 5
```

Same surface over MCP (`flows`) and in the web GUI. It returns nothing when no `.proto` / `.graphql` / OpenAPI files are indexed — there is nothing to declare a contract with.
