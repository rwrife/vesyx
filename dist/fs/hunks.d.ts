import { type CommitResult } from "./commit.js";
import type { FsChange, OverlayFs } from "./overlay-fs.js";
export interface TextHunk {
    /** Content-derived id; stays stable while this hunk's text and position are unchanged. */
    id: string;
    /** 1-based first old line (0 when the hunk only inserts before line 1). */
    oldStart: number;
    /** 1-based first new line (0 when the hunk only deletes from the start). */
    newStart: number;
    removed: string[];
    added: string[];
}
export type HunkListing = {
    path: string;
    supported: true;
    hunks: TextHunk[];
    modeChanged: boolean;
} | {
    path: string;
    supported: false;
    reason: string;
};
export declare class HunkSelectionError extends Error {
    readonly unmatched: string[];
    constructor(message: string, unmatched?: string[]);
}
/** List independently selectable change blocks for one pending change. */
export declare function listHunks(change: FsChange): HunkListing;
/**
 * Build file bytes containing the original text plus only the selected hunks.
 * Every id must match a current hunk, otherwise nothing is produced.
 */
export declare function applySelectedHunks(change: FsChange, hunkIds: string[]): Uint8Array;
/**
 * Commit selected text hunks of one modified file to the host. The host keeps
 * its current mode; the unselected hunks (and any mode change) stay pending.
 */
export declare function commitOverlayHunks(overlay: OverlayFs, relPath: string, hunkIds: string[], options?: {
    force?: boolean;
}): Promise<CommitResult & {
    remainingHunks: number;
}>;
