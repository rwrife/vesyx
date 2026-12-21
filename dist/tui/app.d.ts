import type { VmOverview } from "../instances/overview.js";
import { type ScreenSize } from "./model.js";
/** Terminal access, injectable so the interactive loop can be tested without a TTY. */
export interface TuiIo {
    write(text: string): void;
    size(): ScreenSize;
    /** Deliver raw keyboard input until the returned function is called, which also restores the terminal mode. */
    listen(onData: (data: string) => void): () => void;
    /** Call `fn` on terminal resize until the returned function is called. */
    onResize(fn: () => void): () => void;
}
export interface TuiActions {
    load(): Promise<VmOverview[]>;
    /** Hand the terminal to the VM console; resolves when the user detaches or the console ends. */
    attach(name: string): Promise<void>;
    /** Text shown for "review changes" (summary plus unified diff). */
    review(name: string): Promise<string>;
    stop(name: string, discard: boolean): Promise<void>;
}
export interface TuiOptions {
    /** Auto-refresh interval; 0 disables it. */
    refreshMs: number;
}
/** Split one input chunk into individual keypresses (pasted text or buffered escape sequences). */
export declare function splitKeys(data: string): string[];
/** Run the interactive VM manager until the user quits. Always restores the terminal. */
export declare function runVmManager(io: TuiIo, actions: TuiActions, options: TuiOptions): Promise<number>;
/** Real terminal implementation of TuiIo. */
export declare function terminalIo(): TuiIo;
