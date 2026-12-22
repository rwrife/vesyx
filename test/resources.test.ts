import { describe, expect, it } from "vitest";
import {
  MAX_VM_CPUS,
  MAX_VM_MEMORY_MIB,
  MIN_VM_MEMORY_MIB,
  parseCpuCount,
  parseMemoryMiB,
  SandboxSession,
} from "../src/backend/session.js";
import type { SandboxBackend, SandboxOptions } from "../src/backend/types.js";
import {
  enforceRuntimeBudget,
  parseRuntimeMs,
  RUNTIME_BUDGET_EXIT_CODE,
} from "../src/backend/runtime-budget.js";
import { UnkernelBackend } from "../src/backend/unkernel.js";
import { parseCliArgs, runCli } from "../src/cli.js";

describe("runtime budget", () => {
  it("parses durations from 1s to 24h and rejects everything else", () => {
    expect(parseRuntimeMs("90")).toBe(90_000);
    expect(parseRuntimeMs("90s")).toBe(90_000);
    expect(parseRuntimeMs("5m")).toBe(300_000);
    expect(parseRuntimeMs("1.5h")).toBe(5_400_000);
    expect(parseRuntimeMs("24H")).toBe(86_400_000);
    for (const bad of ["0", "0.5s", "25h", "-5m", "5d", "", "abc", "1m30s"]) {
      expect(() => parseRuntimeMs(bad)).toThrow(/Invalid runtime budget/);
    }
  });

  it("returns the program's own exit code when it finishes within budget", async () => {
    const kills: string[] = [];
    const result = await enforceRuntimeBudget(
      { kill: (s) => kills.push(s ?? "") },
      Promise.resolve(3),
      { budgetMs: 1_000, graceMs: 10, log: () => {} },
    );
    expect(result).toEqual({ exitCode: 3, timedOut: false });
    expect(kills).toEqual([]);
  });

  it("escalates SIGTERM, SIGKILL, then gives up so the VM can be stopped", async () => {
    const kills: string[] = [];
    const logs: string[] = [];
    const never = new Promise<number>(() => {});
    const result = await enforceRuntimeBudget(
      { kill: (s) => { kills.push(s ?? ""); throw new Error("already gone"); } },
      never,
      { budgetMs: 10, graceMs: 10, log: (l) => logs.push(l) },
    );
    expect(result).toEqual({ exitCode: RUNTIME_BUDGET_EXIT_CODE, timedOut: true });
    expect(kills).toEqual(["SIGTERM", "SIGKILL"]);
    expect(logs.join("\n")).toMatch(/runtime budget of 0s exceeded[\s\S]*SIGKILL[\s\S]*stopping the VM/);
  });

  it("reports 124 even when the program exits on SIGTERM with its own code", async () => {
    let exit!: (code: number) => void;
    const done = new Promise<number>((resolve) => { exit = resolve; });
    const kills: string[] = [];
    const result = await enforceRuntimeBudget(
      { kill: (s) => { kills.push(s ?? ""); exit(143); } },
      done,
      { budgetMs: 10, graceMs: 1_000, log: () => {} },
    );
    expect(result).toEqual({ exitCode: RUNTIME_BUDGET_EXIT_CODE, timedOut: true });
    expect(kills).toEqual(["SIGTERM"]);
  });

  it("accepts --max-runtime only for regular shell runs and forwards it to the backend", async () => {
    expect(parseCliArgs(["--max-runtime", "5m"]).maxRuntimeMs).toBe(300_000);
    expect(parseCliArgs(["--max-runtime=90s", "--", "make"]).maxRuntimeMs).toBe(90_000);
    expect(parseCliArgs([]).maxRuntimeMs).toBeUndefined();
    for (const args of [
      ["--max-runtime"], ["--max-runtime", "0s"], ["serve", "--max-runtime", "5m"],
      ["-d", "--max-runtime", "5m"], ["vm", "start", "--max-runtime", "5m"],
    ]) expect(() => parseCliArgs(args)).toThrow();

    let received: SandboxOptions | undefined;
    const code = await runCli(["--no-mount", "--net=none", "--max-runtime", "2m", "--", "true"], {
      backend: { async run(o) { received = o; return 0; } },
    });
    expect(code).toBe(0);
    expect(received?.maxRuntimeMs).toBe(120_000);
  });

  it("stops a real guest program that ignores SIGTERM and exits 124", async () => {
    const started = Date.now();
    const code = await new UnkernelBackend().run({
      distro: "alpine",
      netMode: "none",
      command: ["/bin/sh", "-c", "trap '' TERM; while true; do sleep 1; done"],
      maxRuntimeMs: 1_000,
    });
    expect(code).toBe(RUNTIME_BUDGET_EXIT_CODE);
    // 1s budget + up to two 5s grace periods, plus boot and shutdown.
    expect(Date.now() - started).toBeLessThan(45_000);
  }, 90_000);
});

describe("VM CPU & RAM resource parsing", () => {
  it("parses valid CPU counts and rejects invalid values", () => {
    expect(parseCpuCount("1")).toBe(1);
    expect(parseCpuCount("4")).toBe(4);
    expect(parseCpuCount(MAX_VM_CPUS)).toBe(MAX_VM_CPUS);
    expect(parseCpuCount(" 8 ")).toBe(8);

    expect(() => parseCpuCount("0")).toThrow(/Invalid CPU count/);
    expect(() => parseCpuCount("-2")).toThrow(/Invalid CPU count/);
    expect(() => parseCpuCount("1.5")).toThrow(/Invalid CPU count/);
    expect(() => parseCpuCount("abc")).toThrow(/Invalid CPU count/);
    expect(() => parseCpuCount(MAX_VM_CPUS + 1)).toThrow(/Invalid CPU count/);
  });

  it("parses MiB integers and unit-suffixed RAM sizes and rejects out-of-range values", () => {
    expect(parseMemoryMiB("512")).toBe(512);
    expect(parseMemoryMiB(2048)).toBe(2048);
    expect(parseMemoryMiB("512m")).toBe(512);
    expect(parseMemoryMiB("512MB")).toBe(512);
    expect(parseMemoryMiB("512MiB")).toBe(512);
    expect(parseMemoryMiB("2g")).toBe(2048);
    expect(parseMemoryMiB("2GB")).toBe(2048);
    expect(parseMemoryMiB("1.5g")).toBe(1536);
    expect(parseMemoryMiB("4G")).toBe(4096);
    expect(parseMemoryMiB(`${MIN_VM_MEMORY_MIB}m`)).toBe(MIN_VM_MEMORY_MIB);
    expect(parseMemoryMiB(`${MAX_VM_MEMORY_MIB}`)).toBe(MAX_VM_MEMORY_MIB);

    expect(() => parseMemoryMiB("32m")).toThrow(/Invalid memory size/);
    expect(() => parseMemoryMiB("5g")).toThrow(/Invalid memory size/);
    expect(() => parseMemoryMiB("0")).toThrow(/Invalid memory size/);
    expect(() => parseMemoryMiB("-512m")).toThrow(/Invalid memory size/);
    expect(() => parseMemoryMiB("2tb")).toThrow(/Invalid memory size/);
    expect(() => parseMemoryMiB("lots")).toThrow(/Invalid memory size/);
  });

  it("parses --cpus/--cores and --memory/--mem/--ram CLI flags", () => {
    const a = parseCliArgs(["--cpus", "4", "--memory", "3g"]);
    expect(a.cpus).toBe(4);
    expect(a.memoryMiB).toBe(3072);

    const b = parseCliArgs(["--cores=2", "--mem=512m"]);
    expect(b.cpus).toBe(2);
    expect(b.memoryMiB).toBe(512);

    const c = parseCliArgs(["--ram", "1.5g", "--cpus=8"]);
    expect(c.cpus).toBe(8);
    expect(c.memoryMiB).toBe(1536);

    const d = parseCliArgs([]);
    expect(d.cpus).toBeUndefined();
    expect(d.memoryMiB).toBeUndefined();

    expect(() => parseCliArgs(["--cpus"])).toThrow(/Missing integer argument/);
    expect(() => parseCliArgs(["--memory"])).toThrow(/Missing size argument/);
    expect(() => parseCliArgs(["--cpus=99"])).toThrow(/Invalid CPU count/);
    expect(() => parseCliArgs(["--ram=16g"])).toThrow(/Invalid memory size/);
  });

  it("forwards cpus and memoryMiB from runCli to the sandbox backend", async () => {
    let received: SandboxOptions | undefined;
    const mockBackend: SandboxBackend = {
      async run(options) {
        received = options;
        return 0;
      },
    };

    const code = await runCli(
      ["--no-mount", "--cpus", "2", "--mem", "512m", "--", "echo", "hi"],
      { backend: mockBackend },
    );
    expect(code).toBe(0);
    expect(received?.cpus).toBe(2);
    expect(received?.memoryMiB).toBe(512);
  });
});

describe("live VM CPU & RAM allocation", () => {
  it("boots a 2-CPU 512 MiB Alpine VM and exposes configured cores and memory inside the guest", async () => {
    const session = await SandboxSession.start({
      distro: "alpine",
      netMode: "none",
      cpus: 2,
      memoryMiB: 512,
    });

    try {
      expect(session.cpus).toBe(2);
      expect(session.memoryMiB).toBe(512);

      const nprocRes = await session.exec("nproc");
      expect(nprocRes.exitCode).toBe(0);
      expect(nprocRes.stdout.trim()).toBe("2");

      const memRes = await session.exec("/bin/sh", [
        "-c",
        "awk '/^MemTotal:/ {print $2}' /proc/meminfo",
      ]);
      expect(memRes.exitCode).toBe(0);
      const memTotalKiB = Number(memRes.stdout.trim());
      // 512 MiB guest RAM minus kernel/reserved overhead should land well under 600 MiB and above 300 MiB
      expect(memTotalKiB).toBeGreaterThan(300_000);
      expect(memTotalKiB).toBeLessThan(600_000);
    } finally {
      await session.stop();
    }
  }, 60_000);
});
