import type { VmOverview } from "../instances/overview.js";

/**
 * Pure state, input mapping and rendering for the interactive VM manager.
 * Nothing here touches the terminal or a VM, so every interaction is unit-testable.
 */

export interface ScreenSize { cols: number; rows: number }

export type TuiKey =
  | "up" | "down" | "home" | "end"
  | "attach" | "stop" | "stopDiscard" | "review" | "refresh" | "quit"
  | "yes" | "no";

export type TuiCommand =
  | { kind: "attach"; name: string }
  | { kind: "review"; name: string }
  | { kind: "stop"; name: string; discard: boolean }
  | { kind: "refresh" }
  | { kind: "quit" };

export interface TuiState {
  vms: VmOverview[];
  /** Selected VM name; kept across refreshes while that VM still exists. */
  selected: string | null;
  /** Pending destructive action awaiting y/n. */
  confirm: { name: string; discard: boolean } | null;
  message: string | null;
  loadError: string | null;
  loaded: boolean;
  size: ScreenSize;
  /** Index of the first visible VM row. */
  scroll: number;
}

export const MIN_COLS = 40;
export const MIN_ROWS = 8;
/** Lines used by the header, column titles, message, prompt/help and legend. */
const CHROME_LINES = 6;

export function initialState(size: ScreenSize): TuiState {
  return {
    vms: [], selected: null, confirm: null, message: null, loadError: null,
    loaded: false, size: sanitizeSize(size), scroll: 0,
  };
}

function sanitizeSize(size: ScreenSize): ScreenSize {
  const fix = (n: number, fallback: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback);
  return { cols: fix(size.cols, 80), rows: fix(size.rows, 24) };
}

function selectedIndex(state: TuiState): number {
  return state.vms.findIndex((vm) => vm.name === state.selected);
}

function visibleRows(state: TuiState): number {
  return Math.max(1, state.size.rows - CHROME_LINES);
}

/** Keep the selected row on screen. */
function follow(state: TuiState): TuiState {
  const index = selectedIndex(state);
  const height = visibleRows(state);
  const maxScroll = Math.max(0, state.vms.length - height);
  let scroll = Math.min(state.scroll, maxScroll);
  if (index >= 0) {
    if (index < scroll) scroll = index;
    if (index >= scroll + height) scroll = index - height + 1;
  }
  return { ...state, scroll: Math.max(0, scroll) };
}

/** Replace the VM list, keeping the selection by name or the nearest row if it vanished. */
export function withVms(state: TuiState, vms: VmOverview[]): TuiState {
  const previous = selectedIndex(state);
  let selected: string | null = null;
  if (vms.some((vm) => vm.name === state.selected)) selected = state.selected;
  else if (vms.length) selected = vms[Math.min(Math.max(previous, 0), vms.length - 1)]!.name;
  const confirm = state.confirm && vms.some((vm) => vm.name === state.confirm!.name) ? state.confirm : null;
  return follow({ ...state, vms, selected, confirm, loadError: null, loaded: true });
}

export function withLoadError(state: TuiState, error: string): TuiState {
  return { ...state, loadError: error, loaded: true };
}

export function withMessage(state: TuiState, message: string | null): TuiState {
  return { ...state, message };
}

export function resize(state: TuiState, size: ScreenSize): TuiState {
  return follow({ ...state, size: sanitizeSize(size) });
}

/** Map raw terminal input (one keypress) to a key, or null when it means nothing here. */
export function keyFromInput(data: string): TuiKey | null {
  switch (data) {
    case "\x1b[A": case "\x1bOA": case "k": return "up";
    case "\x1b[B": case "\x1bOB": case "j": return "down";
    case "\x1b[H": case "\x1bOH": case "\x1b[1~": case "g": return "home";
    case "\x1b[F": case "\x1bOF": case "\x1b[4~": case "G": return "end";
    case "a": case "\r": case "\n": return "attach";
    case "s": return "stop";
    case "S": return "stopDiscard";
    case "d": return "review";
    case "r": return "refresh";
    case "q": case "\x03": return "quit";
    case "y": case "Y": return "yes";
    case "n": case "N": case "\x1b": return "no";
    default: return null;
  }
}

export function handleKey(state: TuiState, key: TuiKey): { state: TuiState; command?: TuiCommand } {
  // q / Ctrl+C always leave; a pending confirmation is abandoned, never accepted.
  if (key === "quit") return { state: { ...state, confirm: null }, command: { kind: "quit" } };
  if (state.confirm) {
    if (key === "yes") {
      const { name, discard } = state.confirm;
      return { state: { ...state, confirm: null, message: `Stopping ${name}...` }, command: { kind: "stop", name, discard } };
    }
    if (key === "no") return { state: { ...state, confirm: null, message: "Cancelled." } };
    return { state };
  }
  const index = selectedIndex(state);
  const vm = index >= 0 ? state.vms[index]! : undefined;
  const move = (to: number): { state: TuiState } => {
    if (!state.vms.length) return { state };
    const clamped = Math.min(Math.max(to, 0), state.vms.length - 1);
    return { state: follow({ ...state, selected: state.vms[clamped]!.name, message: null }) };
  };
  switch (key) {
    case "up": return move(index - 1);
    case "down": return move(index + 1);
    case "home": return move(0);
    case "end": return move(state.vms.length - 1);
    case "refresh": return { state: { ...state, message: null }, command: { kind: "refresh" } };
    case "yes": case "no": return { state };
    default: break;
  }
  if (!vm) return { state: { ...state, message: "No VM selected." } };
  if (vm.state !== "running") {
    return { state: { ...state, message: `${vm.name} is ${vm.state}; only running VMs can be managed here.` } };
  }
  if (key === "attach") return { state: { ...state, message: null }, command: { kind: "attach", name: vm.name } };
  if (key === "review") {
    if (vm.workdir === null) return { state: { ...state, message: `${vm.name} has no mounted folder to review.` } };
    return { state: { ...state, message: null }, command: { kind: "review", name: vm.name } };
  }
  // stop / stopDiscard always ask first.
  return { state: { ...state, confirm: { name: vm.name, discard: key === "stopDiscard" }, message: null } };
}

const dash = "-";

function fit(text: string, width: number): string {
  if (width <= 0) return "";
  const flat = text.replace(/[\r\n\t]+/g, " ");
  return flat.length <= width ? flat.padEnd(width) : `${flat.slice(0, Math.max(0, width - 1))}…`;
}

function cells(vm: VmOverview): string[] {
  return [
    vm.name,
    vm.state,
    vm.resources ? String(vm.resources.cpus) : dash,
    vm.resources ? `${vm.resources.memoryMiB}M` : dash,
    vm.network ? vm.network.netMode : dash,
    vm.forwards ? (vm.forwards.length ? vm.forwards.map((f) => `${f.hostPort}:${f.guestPort}`).join(",") : "none") : dash,
    vm.pendingChanges === null ? dash : String(vm.pendingChanges),
  ];
}

const HEADERS = ["NAME", "STATE", "CPU", "MEM", "NET", "PORTS", "CHANGES"];
const WIDTHS = [20, 12, 4, 7, 6, 0, 8]; // 0 = takes the remaining width

function row(values: string[], cols: number): string {
  const fixed = WIDTHS.reduce((sum, w) => sum + w, 0) + WIDTHS.length - 1;
  const flexible = Math.max(5, cols - 2 - fixed);
  return values.map((v, i) => fit(v, WIDTHS[i] || flexible)).join(" ");
}

function stopPrompt(state: TuiState): string {
  const { name, discard } = state.confirm!;
  if (!discard) return `Stop ${name}? Pending changes block the stop. [y/N]`;
  const pending = state.vms.find((vm) => vm.name === name)?.pendingChanges;
  const what = pending === null || pending === undefined ? "any uncommitted changes" : `${pending} uncommitted change(s)`;
  return `Stop ${name} and DISCARD ${what}? This cannot be undone. [y/N]`;
}

/** Render the whole screen as exactly `size.rows` lines of at most `size.cols` characters. */
export function render(state: TuiState): string[] {
  const { cols, rows } = state.size;
  const finish = (lines: string[]): string[] => {
    const out = lines.slice(0, rows).map((l) => fit(l, cols).trimEnd());
    while (out.length < rows) out.push("");
    return out;
  };
  if (cols < MIN_COLS || rows < MIN_ROWS) {
    return finish([`Terminal too small (${cols}x${rows}).`, `Need at least ${MIN_COLS}x${MIN_ROWS}.`, "Press q to quit."]);
  }
  const lines: string[] = [`Vesyx VMs (${state.vms.length})`];
  const height = visibleRows(state);
  if (state.loadError) {
    lines.push("", `Could not load VMs: ${state.loadError}`, "Press r to retry or q to quit.");
  } else if (!state.loaded) {
    lines.push("", "Loading...");
  } else if (!state.vms.length) {
    lines.push("", "No VMs yet. Start one with: vesyx vm start");
  } else {
    lines.push(`  ${row(HEADERS, cols)}`);
    const shown = state.vms.slice(state.scroll, state.scroll + height);
    for (const vm of shown) lines.push(`${vm.name === state.selected ? ">" : " "} ${row(cells(vm), cols)}`);
    while (lines.length < 2 + height) lines.push("");
  }
  while (lines.length < rows - 3) lines.push("");
  const selected = state.vms.find((vm) => vm.name === state.selected);
  lines.push(state.message ?? (selected?.error ? `${selected.name}: ${selected.error}` : ""));
  lines.push(state.confirm
    ? stopPrompt(state)
    : "↑/↓ move  Enter/a attach  d review changes  s stop  S stop+discard  r refresh  q quit");
  lines.push("- = not available (VM not running or not reporting). CPU/MEM are limits, not usage.");
  return finish(lines);
}
