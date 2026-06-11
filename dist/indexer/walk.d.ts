export interface WalkedFile {
    absPath: string;
    relPath: string;
    size: number;
    mtimeMs: number;
}
/**
 * Recursively list indexable files under `root`, honoring the root .gitignore
 * and a set of always-skipped directories. Paths are returned repo-relative
 * with forward slashes.
 */
export declare function walkRepo(root: string): WalkedFile[];
