import type { VmOverview } from "../instances/overview.js";
/**
 * Pure state, input mapping and rendering for the interactive VM manager.
 * Nothing here touches the terminal or a VM, so every interaction is unit-testable.
 */
export interface ScreenSize {
    cols: number;
    rows: number;
}
export type TuiKey = "up" | "down" | "home" | "end" | "attach" | "stop" | "stopDiscard" | "review" | "refresh" | "quit" | "yes" | "no";
export type TuiCommand = {
    kind: "attach";
    name: string;
} | {
    kind: "review";
    name: string;
} | {
    kind: "stop";
    name: string;
    discard: boolean;
} | {
    kind: "refresh";
} | {
    kind: "quit";
};
export interface TuiState {
    vms: VmOverview[];
    /** Selected VM name; kept across refreshes while that VM still exists. */
    selected: string | null;
    /** Pending destructive action awaiting y/n. */
    confirm: {
        name: string;
        discard: boolean;
    } | null;
    message: string | null;
    loadError: string | null;
    loaded: boolean;
    size: ScreenSize;
    /** Index of the first visible VM row. */
    scroll: number;
}
export declare const MIN_COLS = 40;
export declare const MIN_ROWS = 8;
export declare function initialState(size: ScreenSize): TuiState;
/** Replace the VM list, keeping the selection by name or the nearest row if it vanished. */
export declare function withVms(state: TuiState, vms: VmOverview[]): TuiState;
export declare function withLoadError(state: TuiState, error: string): TuiState;
export declare function withMessage(state: TuiState, message: string | null): TuiState;
export declare function resize(state: TuiState, size: ScreenSize): TuiState;
/** Map raw terminal input (one keypress) to a key, or null when it means nothing here. */
export declare function keyFromInput(data: string): TuiKey | null;
export declare function handleKey(state: TuiState, key: TuiKey): {
    state: TuiState;
    command?: TuiCommand;
};
/** Render the whole screen as exactly `size.rows` lines of at most `size.cols` characters. */
export declare function render(state: TuiState): string[];
