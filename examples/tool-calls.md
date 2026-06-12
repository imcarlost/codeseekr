# codeseekr MCP — example tool calls

Sample requests and responses for the codeseekr MCP server (stdio). Argument
shapes mirror each tool's `inputSchema` in [`src/mcp/tools/`](../src/mcp/tools).
Responses are returned on the MCP text channel.

## codeseekr_index

Index a repository so it becomes searchable. Safe to re-run; only changed files
are re-embedded.

```json
{ "name": "codeseekr_index", "arguments": { "path": "/Users/me/work/api" } }
```

```
Indexed api: 312 chunks from 47 changed file(s); 47 scanned, 0 pruned, 0 skipped.
```

## codeseekr_search

Hybrid semantic + keyword search. Use a natural-language question or identifiers.
`limit` defaults to 10; `repos` filters a multi-repo index.

```json
{
  "name": "codeseekr_search",
  "arguments": { "query": "where do we validate JWTs?", "limit": 3, "repos": ["api"] }
}
```

```
1. api/src/auth/jwt.ts:42-71 — verifyToken [typescript function] (score 0.0312)
```ts
export function verifyToken(token: string): Claims { /* ... */ }
```
```

## codeseekr_list_repos

```json
{ "name": "codeseekr_list_repos", "arguments": {} }
```

```
api	/Users/me/work/api
web	/Users/me/work/web
```

## codeseekr_reindex

Incrementally re-index every registered repository.

```json
{ "name": "codeseekr_reindex", "arguments": {} }
```

```
• api: 5 chunks, 2 changed, 0 pruned
• web: 0 chunks, 0 changed, 1 pruned
```

## codeseekr_status

```json
{ "name": "codeseekr_status", "arguments": {} }
```

```
Repositories: 2
Files: 380
Chunks: 4120
Embedding: mlx-community/Qwen3-Embedding-0.6B-4bit-DWQ (1024-dim)
Data dir: /Users/me/.codeseekr
```
