import { enterRawMode, getTerminalSize } from "../utils/tty.js";
import { handleKey, initialState, keyFromInput, render, resize, withLoadError, withMessage, withVms, } from "./model.js";
const ENTER_SCREEN = "\x1b[?1049h\x1b[?25l";
const LEAVE_SCREEN = "\x1b[?25h\x1b[?1049l";
/** Split one input chunk into individual keypresses (pasted text or buffered escape sequences). */
export function splitKeys(data) {
    const keys = [];
    for (let i = 0; i < data.length;) {
        if (data[i] === "\x1b" && (data[i + 1] === "[" || data[i + 1] === "O")) {
            let end = i + 2;
            while (end < data.length && !/[A-Za-z~]/.test(data[end]))
                end++;
            keys.push(data.slice(i, end + 1));
            i = end + 1;
        }
        else {
            keys.push(data[i]);
            i++;
        }
    }
    return keys;
}
const errorText = (err) => (err instanceof Error ? err.message : String(err));
/** Run the interactive VM manager until the user quits. Always restores the terminal. */
export async function runVmManager(io, actions, options) {
    let state = initialState(io.size());
    let busy = false;
    let onScreen = false;
    let stopListening;
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    let quitting = false;
    const draw = () => {
        if (!onScreen)
            return;
        io.write(`\x1b[H${render(state).map((line) => `${line}\x1b[K`).join("\r\n")}\x1b[J`);
    };
    const refresh = async () => {
        try {
            state = withVms(state, await actions.load());
        }
        catch (err) {
            state = withLoadError(state, errorText(err));
        }
        draw();
    };
    const show = () => {
        onScreen = true;
        io.write(ENTER_SCREEN);
        stopListening = io.listen(onInput);
        draw();
    };
    const hide = () => {
        stopListening?.();
        stopListening = undefined;
        if (onScreen)
            io.write(LEAVE_SCREEN);
        onScreen = false;
    };
    const waitForKey = () => new Promise((resolve) => {
        const stop = io.listen(() => { stop(); resolve(); });
    });
    const run = async (command) => {
        switch (command.kind) {
            case "quit":
                quitting = true;
                finish();
                return;
            case "refresh":
                await refresh();
                return;
            case "attach":
                hide();
                io.write(`Attaching to ${command.name}. Press Ctrl+] to detach without stopping it.\r\n`);
                try {
                    await actions.attach(command.name);
                    state = withMessage(state, `Detached from ${command.name}.`);
                }
                catch (err) {
                    state = withMessage(state, `Attach failed: ${errorText(err)}`);
                }
                show();
                await refresh();
                return;
            case "review": {
                hide();
                let text;
                try {
                    text = await actions.review(command.name);
                }
                catch (err) {
                    text = `Could not load changes for ${command.name}: ${errorText(err)}`;
                }
                io.write(`${text.replace(/\r?\n/g, "\r\n")}\r\n\r\nUse "vesyx vm commit ${command.name}" to save changes. Press any key to return.`);
                await waitForKey();
                show();
                await refresh();
                return;
            }
            case "stop":
                draw();
                try {
                    await actions.stop(command.name, command.discard);
                    state = withMessage(state, `Stopped ${command.name}.`);
                }
                catch (err) {
                    state = withMessage(state, `Stop failed: ${errorText(err)}`);
                }
                await refresh();
                return;
        }
    };
    function onInput(data) {
        // Input that arrives while an action runs is dropped, so keys typed ahead never trigger a stop.
        if (busy || quitting)
            return;
        busy = true;
        void (async () => {
            try {
                for (const raw of splitKeys(data)) {
                    const key = keyFromInput(raw);
                    if (!key)
                        continue;
                    const opensPrompt = !state.confirm;
                    const result = handleKey(state, key);
                    state = result.state;
                    draw();
                    // A confirmation must be answered by a separate keypress, never by keys pasted or typed ahead.
                    if (opensPrompt && state.confirm)
                        break;
                    if (result.command) {
                        await run(result.command);
                        // Remaining keys in the same chunk are discarded after any action.
                        break;
                    }
                }
            }
            finally {
                busy = false;
            }
        })();
    }
    const offResize = io.onResize(() => {
        state = resize(state, io.size());
        draw();
    });
    const timer = options.refreshMs > 0
        ? setInterval(() => { if (!busy && onScreen)
            void refresh(); }, options.refreshMs)
        : undefined;
    try {
        show();
        await refresh();
        await done;
    }
    finally {
        if (timer)
            clearInterval(timer);
        offResize();
        hide();
    }
    return 0;
}
/** Real terminal implementation of TuiIo. */
export function terminalIo() {
    return {
        write: (text) => { process.stdout.write(text); },
        size: getTerminalSize,
        listen: (onData) => {
            const restore = enterRawMode();
            const handler = (chunk) => onData(chunk.toString());
            process.stdin.on("data", handler);
            return () => {
                process.stdin.off("data", handler);
                restore();
            };
        },
        onResize: (fn) => {
            process.stdout.on("resize", fn);
            return () => { process.stdout.off("resize", fn); };
        },
    };
}
//# sourceMappingURL=app.js.map