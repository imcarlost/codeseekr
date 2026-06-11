#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Codeseekr } from "../index.js";
/**
 * MCP server exposing Codeseekr to AI coding agents. Tools mirror the CLI:
 * search, index, reindex, list repos, and status (see `./tools/`). Designed to
 * run over stdio (e.g. launched by Claude Code). All logging goes to stderr so
 * stdout stays a clean JSON-RPC channel.
 */
export declare function createServer(seekr?: Codeseekr): McpServer;
