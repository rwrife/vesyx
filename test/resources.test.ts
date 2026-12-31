import http from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_VM_CPUS,
  MAX_VM_MEMORY_MIB,
  MIN_VM_MEMORY_MIB,
  parseCpuCount,
  parseMemoryMiB,
  SandboxSession,
} from "../src/backend/session.js";
import type { SandboxBackend, SandboxOptions } from "../src/backend/types.js";
import { UnkernelBackend } from "../src/backend/unkernel.js";
import { parseCliArgs, runCli } from "../src/cli.js";
import { parseByteSize } from "../src/utils/size.js";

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

describe("--max-net", () => {
  it("parses binary sizes and rejects bad values or unsupported combinations", () => {
    expect(parseByteSize("500000", "--max-net")).toBe(500000);
    expect(parseByteSize("512k", "--max-net")).toBe(512 * 1024);
    expect(parseByteSize("100MB", "--max-net")).toBe(100 * 1024 ** 2);
    expect(parseByteSize("1.5g", "--max-net")).toBe(1.5 * 1024 ** 3);
    expect(parseByteSize("2GiB", "--max-net")).toBe(2 * 1024 ** 3);
    for (const bad of ["0", "-1k", "lots", "10x", "0.0001"]) {
      expect(() => parseByteSize(bad, "--max-net")).toThrow(/Invalid size for --max-net/);
    }

    expect(parseCliArgs(["--max-net", "10m"]).maxNetBytes).toBe(10 * 1024 ** 2);
    expect(parseCliArgs(["--net=local", "--max-net=64k"]).maxNetBytes).toBe(64 * 1024);
    expect(parseCliArgs([]).maxNetBytes).toBeUndefined();
    expect(() => parseCliArgs(["--max-net"])).toThrow(/Missing size argument for --max-net/);
    expect(() => parseCliArgs(["--no-net", "--max-net", "1m"])).toThrow(/no effect with --net=none/);
    expect(() => parseCliArgs(["--max-net", "1m", "--name", "box"])).toThrow(/only for shell runs/);
    expect(() => parseCliArgs(["serve", "--max-net", "1m"])).toThrow(/only for shell runs/);
  });

  it("forwards maxNetBytes from runCli to the sandbox backend", async () => {
    let received: SandboxOptions | undefined;
    const backend: SandboxBackend = {
      async run(options) {
        received = options;
        return 0;
      },
    };
    expect(await runCli(["--no-mount", "--net=local", "--max-net", "2m", "--", "true"], { backend })).toBe(0);
    expect(received?.maxNetBytes).toBe(2 * 1024 ** 2);
  });

  it("cuts off a real VM's download at the cap and says so on stderr", async () => {
    const big = Buffer.alloc(256 * 1024, 0x61);
    const server = http.createServer((req, res) => res.end(req.url === "/big" ? big : "small-ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    let stdout = "";
    let stderr = "";
    const so = vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => {
      stdout += Buffer.from(c).toString();
      return true;
    });
    const se = vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => {
      stderr += Buffer.from(c).toString();
      return true;
    });
    let code: number;
    try {
      code = await new UnkernelBackend().run({
        distro: "alpine",
        netMode: "local",
        maxNetBytes: 64 * 1024,
        command: [
          "/bin/sh",
          "-c",
          "for i in $(seq 1 60); do ip addr show eth0 2>/dev/null | grep -q '10.0.2.' && break; sleep 0.05; done; " +
            `wget -qO- http://10.0.2.2:${port}/small; echo; ` +
            `wget -q -T 5 -O- http://10.0.2.2:${port}/big | wc -c; ` +
            `wget -q -T 5 -O- http://10.0.2.2:${port}/small || echo after-cap-failed; exit 7`,
        ],
      });
    } finally {
      so.mockRestore();
      se.mockRestore();
      server.close();
    }
    expect(code).toBe(7);
    const lines = stdout.trim().split(/\r?\n/);
    expect(lines[0]).toBe("small-ok");
    expect(Number(lines[1])).toBeLessThan(big.length);
    expect(lines[2]).toBe("after-cap-failed");
    expect(stderr).toMatch(/vesyx: network budget of 64\.0 KiB reached \(.* sent, .* received\); open connections were closed and further network access is blocked\./);
  }, 60_000);
});
