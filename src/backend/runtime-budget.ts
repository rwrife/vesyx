/** Exit code reported when a run exceeds its runtime budget (same convention as GNU `timeout`). */
export const RUNTIME_BUDGET_EXIT_CODE = 124;
export const MIN_RUNTIME_MS = 1_000;
export const MAX_RUNTIME_MS = 24 * 60 * 60 * 1000;
/** Time between SIGTERM and SIGKILL, and between SIGKILL and stopping the VM. */
export const RUNTIME_GRACE_MS = 5_000;

const UNITS: Record<string, number> = { "": 1000, s: 1000, m: 60_000, h: 3_600_000 };

/** Parse "90", "90s", "5m", "1.5h" into milliseconds (1s..24h). A bare number means seconds. */
export function parseRuntimeMs(raw: string): number {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([smh]?)\s*$/i.exec(raw);
  const ms = match ? Math.round(Number(match[1]) * UNITS[match[2]!.toLowerCase()]!) : Number.NaN;
  if (!Number.isFinite(ms) || ms < MIN_RUNTIME_MS || ms > MAX_RUNTIME_MS) {
    throw new Error(
      `Invalid runtime budget ${JSON.stringify(raw)}. Expected a duration from 1s to 24h, e.g. 90s, 5m, 1h.`,
    );
  }
  return ms;
}

export function formatRuntime(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${Math.round(ms / 100) / 10}s`;
}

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
export async function enforceRuntimeBudget(
  proc: BudgetedProcess,
  done: Promise<number>,
  options: RuntimeBudgetOptions,
): Promise<{ exitCode: number; timedOut: boolean }> {
  const grace = options.graceMs ?? RUNTIME_GRACE_MS;
  let timedOut = false;
  const timers: NodeJS.Timeout[] = [];
  const signal = (name: string): void => {
    try { proc.kill(name); } catch { /* the program may already have exited */ }
  };
  const abandon = new Promise<number>((resolve) => {
    timers.push(setTimeout(() => {
      timedOut = true;
      options.log(`\nvesyx: runtime budget of ${formatRuntime(options.budgetMs)} exceeded; sending SIGTERM.`);
      signal("SIGTERM");
      timers.push(setTimeout(() => {
        options.log("vesyx: program still running; sending SIGKILL.");
        signal("SIGKILL");
        timers.push(setTimeout(() => {
          options.log("vesyx: program did not exit; stopping the VM.");
          resolve(RUNTIME_BUDGET_EXIT_CODE);
        }, grace));
      }, grace));
    }, options.budgetMs));
  });
  try {
    const exitCode = await Promise.race([done, abandon]);
    return timedOut ? { exitCode: RUNTIME_BUDGET_EXIT_CODE, timedOut } : { exitCode, timedOut };
  } finally {
    for (const t of timers) clearTimeout(t);
  }
}
