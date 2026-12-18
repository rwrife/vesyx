import { type CommitResult } from "./commit.js";
import type { FsChange, OverlayFs } from "./overlay-fs.js";
export interface ReviewPlan {
    /** Whole changes to apply, by mount-relative path. */
    paths: string[];
    /** Modified text files to apply partially: path -> selected hunk ids. */
    hunks: Map<string, string[]>;
}
export interface ReviewIo {
    ask(question: string): Promise<string>;
    write(text: string): void;
    color?: boolean;
}
export interface ReviewOutcome {
    files: CommitResult | null;
    hunkFiles: string[];
    failed?: {
        path: string;
        message: string;
    };
}
/**
 * Walk the user through every pending change. Returns the selection, or null
 * when the user quits or declines the final confirmation (nothing is applied).
 */
export declare function reviewChanges(changes: FsChange[], io: ReviewIo): Promise<ReviewPlan | null>;
/**
 * Apply a review plan: whole changes in one guarded commit, then partial files
 * one at a time. Stops at the first failure and reports what was already written.
 */
export declare function applyReviewPlan(overlay: OverlayFs, plan: ReviewPlan, options?: {
    force?: boolean;
}): Promise<ReviewOutcome>;
