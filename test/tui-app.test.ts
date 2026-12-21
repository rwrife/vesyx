import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import type { VmOverview } from "../src/instances/overview.js";
import { runVmManager, splitKeys, type TuiActions, type TuiIo } from "../src/tui/app.js";

const vm = (name: string, patch: Partial<VmOverview> = {}): VmOverview => ({
  name, state: "running", distro: "alpine", workdir: "/proj", createdAt: "2026-01-01T00:00:00.000Z",
  stoppedAt: null, error: null, resources: { cpus: 1, memoryMiB: 2048 },
  network: { netMode: "full", enableNet: true }, forwards: [], pendingChanges: 1, ...patch,
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };

/** In-memory terminal: records output and lets the test type keys and resize. */
class FakeTerminal implements TuiIo {
  out = "";
  cols = 100;
  rows = 12;
  listeners: Array<(data: string) => void> = [];
  rawDepth = 0;
  resizeFn: (() => void) | undefined;
  write(text: string) { this.out += text; }
  size() { return { cols: this.cols, rows: this.rows }; }
  listen(fn: (data: string) => void) {
    this.listeners.push(fn);
    this.rawDepth++;
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
      this.rawDepth--;
    };
  }
  onResize(fn: () => void) { this.resizeFn = fn; return () => { this.resizeFn = undefined; }; }
  async type(data: string) {
    for (const l of [...this.listeners]) l(data);
    await settle();
  }
  /** Text of the most recent full-screen frame. */
  frame() { return this.out.slice(this.out.lastIndexOf("\x1b[H")); }
}

function harness(vms: VmOverview[]) {
  const term = new FakeTerminal();
  const calls: string[] = [];
  let list = vms;
  const actions: TuiActions = {
    load: async () => { calls.push("load"); return list; },
    attach: async (name) => { calls.push(`attach ${name}`); },
    review: async (name) => { calls.push(`review ${name}`); return "1 change\n--- a/x\n+++ b/x"; },
    stop: async (name, discard) => {
      calls.push(`stop ${name} discard=${discard}`);
      list = list.filter((v) => v.name !== name);
    },
  };
  const exit = runVmManager(term, actions, { refreshMs: 0 });
  return { term, calls, actions, exit, setList: (v: VmOverview[]) => { list = v; } };
}

describe("VM manager terminal loop", () => {
  it("splits pasted keys and escape sequences", () => {
    expect(splitKeys("j\x1b[Bk\x1b[1~q")).toEqual(["j", "\x1b[B", "k", "\x1b[1~", "q"]);
  });

  it("draws the list, quits on q and always restores the terminal", async () => {
    const h = harness([vm("dev")]);
    await settle();
    expect(h.term.out.startsWith("\x1b[?1049h")).toBe(true);
    expect(h.term.frame()).toContain("> dev");
    await h.term.type("q");
    expect(await h.exit).toBe(0);
    expect(h.term.out.endsWith("\x1b[?25h\x1b[?1049l")).toBe(true);
    expect(h.term.rawDepth).toBe(0);
  });

  it("stops only after confirmation and refreshes the list", async () => {
    const h = harness([vm("dev"), vm("web")]);
    await settle();
    await h.term.type("s");
    expect(h.term.frame()).toContain("Stop dev?");
    await h.term.type("n");
    expect(h.calls.some((c) => c.startsWith("stop"))).toBe(false);
    await h.term.type("Sy");
    expect(h.calls.some((c) => c.startsWith("stop"))).toBe(false); // y in the same chunk is not an answer
    expect(h.term.frame()).toContain("DISCARD");
    await h.term.type("y");
    expect(h.calls).toContain("stop dev discard=true");
    expect(h.term.frame()).toContain("Stopped dev.");
    expect(h.term.frame()).not.toContain(" dev ");
    await h.term.type("\x03");
    await h.exit;
  });

  it("drops keys typed ahead of an action so they cannot confirm a stop", async () => {
    const h = harness([vm("dev")]);
    await settle();
    await h.term.type("rsy"); // refresh runs; the rest of the chunk is ignored
    expect(h.calls.filter((c) => c.startsWith("stop"))).toEqual([]);
    expect(h.term.frame()).not.toContain("Stop dev?");
    await h.term.type("q");
    await h.exit;
  });

  it("hands the terminal to attach and returns to the list afterwards", async () => {
    const h = harness([vm("dev")]);
    await settle();
    let listenersDuringAttach = -1;
    let rawDuringAttach = -1;
    h.actions.attach = async (name) => {
      listenersDuringAttach = h.term.listeners.length;
      rawDuringAttach = h.term.rawDepth;
      h.calls.push(`attach ${name}`);
    };
    await h.term.type("\r");
    expect(h.calls).toContain("attach dev");
    expect(listenersDuringAttach).toBe(0);
    expect(rawDuringAttach).toBe(0);
    expect(h.term.out).toContain("Press Ctrl+] to detach without stopping it.");
    expect(h.term.frame()).toContain("Detached from dev.");
    await h.term.type("q");
    await h.exit;
  });

  it("shows review output on the normal screen until a key is pressed", async () => {
    const h = harness([vm("dev")]);
    await settle();
    await h.term.type("d");
    expect(h.calls).toContain("review dev");
    expect(h.term.out).toContain("--- a/x\r\n+++ b/x");
    expect(h.term.out).toContain('Use "vesyx vm commit dev" to save changes. Press any key to return.');
    const before = h.calls.filter((c) => c === "load").length;
    await h.term.type("x");
    expect(h.calls.filter((c) => c === "load").length).toBe(before + 1);
    expect(h.term.frame()).toContain("> dev");
    await h.term.type("q");
    await h.exit;
  });

  it("reports action and load failures on screen instead of crashing", async () => {
    const h = harness([vm("dev")]);
    await settle();
    h.actions.stop = async () => { throw new Error("1 uncommitted change(s)"); };
    await h.term.type("s");
    await h.term.type("y");
    expect(h.term.frame()).toContain("Stop failed: 1 uncommitted change(s)");
    h.actions.load = async () => { throw new Error("EACCES"); };
    await h.term.type("r");
    expect(h.term.frame()).toContain("Could not load VMs: EACCES");
    await h.term.type("q");
    await h.exit;
  });

  it("redraws at the new size on resize", async () => {
    const h = harness([vm("dev")]);
    await settle();
    h.term.cols = 30;
    h.term.rows = 6;
    h.term.resizeFn!();
    expect(h.term.frame()).toContain("Terminal too small (30x6).");
    await h.term.type("q");
    await h.exit;
  });

  it("parses vm ui without an instance name", () => {
    expect(parseCliArgs(["vm", "ui"]).vmAction).toBe("ui");
    expect(() => parseCliArgs(["vm", "ui", "dev"])).toThrow();
    expect(() => parseCliArgs(["vm", "ui", "--json"])).toThrow();
  });
});
