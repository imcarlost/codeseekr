import type { CodeseekrConfig } from "./types.js";
/**
 * Resolve config from (lowest→highest precedence):
 * defaults → ~/.codeseekr/config.json → ./codeseekr.config.json → env vars → overrides.
 */
export declare function loadConfig(overrides?: Partial<CodeseekrConfig>): CodeseekrConfig;
/** Path to the sqlite database file for a given config. */
export declare function dbPath(cfg: CodeseekrConfig): string;
