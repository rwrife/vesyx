/** Exit code reported when a run exceeds its runtime budget (same convention as GNU `timeout`). */
export declare const RUNTIME_BUDGET_EXIT_CODE = 124;
export declare const MIN_RUNTIME_MS = 1000;
export declare const MAX_RUNTIME_MS: number;
/** Time between SIGTERM and SIGKILL, and between SIGKILL and stopping the VM. */
export declare const RUNTIME_GRACE_MS = 5000;
/** Parse "90", "90s", "5m", "1.5h" into milliseconds (1s..24h). A bare number means seconds. */
export declare function parseRuntimeMs(raw: string): number;
export declare function formatRuntime(ms: number): string;
export interface BudgetedProcess {
    kill(signal?: string): void;
}
export interface RuntimeBudgetOptions {
    budgetMs: number;
    graceMs?: number;
    log: (line: string) => void;
}
/**
 * Wait for `done`, enforcing a wall-clock budget on the guest program.
 *
 * On expiry the program gets SIGTERM, then SIGKILL after the grace period. If it
 * still has not ended one more grace period later (for example a stuck console),
 * this resolves anyway so the caller can stop the VM. A timed-out run always
 * reports RUNTIME_BUDGET_EXIT_CODE, whatever the program's own exit status was.
 */
export declare function enforceRuntimeBudget(proc: BudgetedProcess, done: Promise<number>, options: RuntimeBudgetOptions): Promise<{
    exitCode: number;
    timedOut: boolean;
}>;
