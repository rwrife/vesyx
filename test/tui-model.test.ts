import { describe, expect, it } from "vitest";
import type { VmOverview } from "../src/instances/overview.js";
import {
  handleKey, initialState, keyFromInput, render, resize, withLoadError, withVms,
  type TuiKey, type TuiState,
} from "../src/tui/model.js";

const vm = (name: string, patch: Partial<VmOverview> = {}): VmOverview => ({
  name, state: "running", distro: "alpine", workdir: "/proj", createdAt: "2026-01-01T00:00:00.000Z",
  stoppedAt: null, error: null, resources: { cpus: 1, memoryMiB: 2048 },
  network: { netMode: "full", enableNet: true }, forwards: [{ hostPort: 8080, guestPort: 80 }],
  pendingChanges: 2, ...patch,
});

const press = (state: TuiState, ...keys: TuiKey[]) => {
  let command;
  for (const key of keys) ({ state, command } = handleKey(state, key));
  return { state, command };
};

const size = { cols: 100, rows: 12 };

describe("VM manager model", () => {
  it("maps arrows, vim keys, Enter, Escape and Ctrl+C", () => {
    expect(["\x1b[A", "k", "\x1b[B", "j", "\r", "\x1b", "\x03", "S", "x"].map(keyFromInput))
      .toEqual(["up", "up", "down", "down", "attach", "no", "quit", "stopDiscard", null]);
  });

  it("navigates with clamping and keeps the selection across refreshes", () => {
    let s = withVms(initialState(size), [vm("a"), vm("b"), vm("c")]);
    expect(s.selected).toBe("a");
    s = press(s, "up").state;
    expect(s.selected).toBe("a");
    s = press(s, "down", "down", "down").state;
    expect(s.selected).toBe("c");
    s = withVms(s, [vm("c"), vm("d")]);
    expect(s.selected).toBe("c");
    s = withVms(s, [vm("a"), vm("b")]);
    expect(s.selected).toBe("a"); // removed VM falls back to the nearest row
    expect(press(s, "end").state.selected).toBe("b");
  });

  it("requires confirmation before stopping and never stops on cancel or quit", () => {
    const s = withVms(initialState(size), [vm("dev")]);
    const asked = press(s, "stop");
    expect(asked.command).toBeUndefined();
    expect(asked.state.confirm).toEqual({ name: "dev", discard: false });
    expect(press(asked.state, "down", "attach").command).toBeUndefined(); // other keys are ignored while asking
    expect(press(asked.state, "no").state.confirm).toBeNull();
    expect(press(asked.state, "no").command).toBeUndefined();
    expect(press(asked.state, "quit").command).toEqual({ kind: "quit" });
    expect(press(asked.state, "yes").command).toEqual({ kind: "stop", name: "dev", discard: false });

    const discard = press(s, "stopDiscard").state;
    expect(render(discard).join("\n")).toContain("Stop dev and DISCARD 2 uncommitted change(s)? This cannot be undone.");
    expect(press(discard, "yes").command).toEqual({ kind: "stop", name: "dev", discard: true });
  });

  it("only offers actions that make sense for the selected VM", () => {
    let s = withVms(initialState(size), [vm("dev"), vm("nomount", { workdir: null, pendingChanges: null }), vm("old", { state: "stopped" })]);
    expect(press(s, "attach").command).toEqual({ kind: "attach", name: "dev" });
    expect(press(s, "review").command).toEqual({ kind: "review", name: "dev" });
    s = press(s, "down").state;
    const noReview = press(s, "review");
    expect(noReview.command).toBeUndefined();
    expect(noReview.state.message).toMatch(/no mounted folder/);
    s = press(s, "down").state;
    for (const key of ["attach", "review", "stop", "stopDiscard"] as const) {
      const r = press(s, key);
      expect(r.command).toBeUndefined();
      expect(r.state.message).toMatch(/old is stopped/);
    }
    expect(press(withVms(initialState(size), []), "stop").command).toBeUndefined();
  });

  it("renders unknown values as '-' and never as zero", () => {
    const s = withVms(initialState(size), [
      vm("live"), vm("gone", { state: "unreachable", resources: null, network: null, forwards: null, pendingChanges: null, error: "Supervisor unreachable: boom" }),
    ]);
    const lines = render(s);
    const gone = lines.find((l) => l.includes("gone"))!;
    expect(gone).toMatch(/gone\s+unreachable\s+-\s+-\s+-\s+-\s+-/);
    expect(lines.find((l) => l.includes("live"))).toMatch(/^> live\s+running\s+1\s+2048M\s+full\s+8080:80\s+2/);
    expect(render(press(s, "down").state).join("\n")).toContain("gone: Supervisor unreachable: boom");
  });

  it("handles loading, empty, error and too-small states", () => {
    expect(render(initialState(size)).join("\n")).toContain("Loading...");
    expect(render(withVms(initialState(size), [])).join("\n")).toContain("No VMs yet. Start one with: vesyx vm start");
    expect(render(withLoadError(initialState(size), "EACCES")).join("\n")).toContain("Could not load VMs: EACCES");
    expect(render(initialState({ cols: 30, rows: 5 }))[0]).toBe("Terminal too small (30x5).");
  });

  it("always fills the screen exactly and scrolls to keep the selection visible after resize", () => {
    const many = Array.from({ length: 20 }, (_, i) => vm(`vm-${String(i).padStart(2, "0")}`));
    let s = withVms(initialState(size), many);
    s = press(s, "end").state;
    for (const dims of [size, { cols: 40, rows: 8 }, { cols: 200, rows: 40 }, { cols: 0, rows: Number.NaN }]) {
      s = resize(s, dims);
      const lines = render(s);
      expect(lines).toHaveLength(s.size.rows);
      expect(lines.every((l) => l.length <= s.size.cols)).toBe(true);
      expect(lines.some((l) => l.startsWith("> vm-19"))).toBe(true);
    }
    s = resize(press(s, "home").state, { cols: 80, rows: 10 });
    expect(render(s).some((l) => l.startsWith("> vm-00"))).toBe(true);
  });
});
