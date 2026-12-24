import http from "node:http";
import { enterRawMode, exitCodeFromPtyEnd, getTerminalSize, isInteractiveTty } from "../utils/tty.js";
import { SecretRedactor } from "../utils/redact.js";
const REPLAY_BYTES = 256 * 1024;
const MAX_PENDING_BYTES = 1024 * 1024;
/** Owns and drains the PTY even while no terminal is attached. */
export class InstanceConsole {
    pty;
    tail = Buffer.alloc(0);
    client;
    exitCode;
    redactor;
    ended;
    /**
     * `secrets` are replaced in the stored replay (vm logs, replay on attach). Live
     * output to an attached terminal is passed through unchanged so typing stays responsive.
     */
    constructor(pty, secrets = []) {
        this.pty = pty;
        this.redactor = new SecretRedactor(secrets);
        this.ended = this.drain();
    }
    output() {
        return this.tail.toString("utf8");
    }
    record(bytes) {
        if (bytes.length)
            this.tail = Buffer.concat([this.tail, bytes]).subarray(-REPLAY_BYTES);
    }
    async drain() {
        const reader = this.pty.output.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                const chunk = Buffer.from(value);
                this.record(this.redactor.push(chunk));
                if (this.client) {
                    if (this.client.writableLength > MAX_PENDING_BYTES)
                        this.client.destroy();
                    else
                        this.client.write(chunk);
                }
            }
            this.record(this.redactor.flush());
            this.exitCode = exitCodeFromPtyEnd(await this.pty.ended);
            this.client?.end();
            return this.exitCode;
        }
        finally {
            reader.releaseLock();
        }
    }
    connect(socket, head) {
        socket.on("error", () => { });
        if (this.client || this.exitCode !== undefined) {
            socket.end(`HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
            return;
        }
        this.client = socket;
        socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: vesyx-console\r\n\r\n");
        socket.write(this.tail);
        let pending = "";
        let writes = Promise.resolve();
        const receive = (chunk) => {
            pending += chunk.toString("utf8");
            if (Buffer.byteLength(pending) > MAX_PENDING_BYTES) {
                socket.destroy(new Error("Console input frame too large"));
                return;
            }
            let end;
            while ((end = pending.indexOf("\n")) !== -1) {
                const line = pending.slice(0, end);
                pending = pending.slice(end + 1);
                try {
                    const frame = JSON.parse(line);
                    if (typeof frame.input === "string") {
                        const data = Buffer.from(frame.input, "base64");
                        socket.pause();
                        writes = writes.then(() => this.pty.write(data)).then(() => { socket.resume(); });
                        void writes.catch((err) => socket.destroy(err));
                    }
                    else if (Number.isInteger(frame.cols) && Number.isInteger(frame.rows) &&
                        frame.cols > 0 && frame.cols <= 1000 && frame.rows > 0 && frame.rows <= 1000) {
                        this.pty.resize(frame.cols, frame.rows);
                    }
                    else {
                        throw new Error("Invalid console frame");
                    }
                }
                catch (err) {
                    socket.destroy(err instanceof Error ? err : new Error(String(err)));
                    return;
                }
            }
        };
        socket.on("data", receive);
        socket.once("end", () => socket.destroy());
        socket.once("close", () => {
            if (this.client === socket)
                this.client = undefined;
        });
        if (head.length)
            receive(head);
    }
    close() {
        this.client?.destroy();
    }
}
export async function attachConsole(record) {
    return new Promise((resolve, reject) => {
        const req = http.request(`${record.url}/__vesyx/console`, {
            headers: { Authorization: `Bearer ${record.token}`, Connection: "Upgrade", Upgrade: "vesyx-console" },
        });
        req.setTimeout(5000, () => req.destroy(new Error("Console connection timed out")));
        req.once("error", reject);
        req.once("response", (res) => {
            res.resume();
            reject(new Error(`Console unavailable (HTTP ${res.statusCode}); another client may be attached or the console has exited.`));
        });
        req.once("upgrade", (_res, socket, head) => {
            req.setTimeout(0);
            const restore = isInteractiveTty() ? enterRawMode() : () => { process.stdin.pause(); };
            let detached = false;
            const sendSize = () => {
                socket.write(JSON.stringify(getTerminalSize()) + "\n");
            };
            const detach = () => { detached = true; socket.destroy(); };
            const onData = (chunk) => {
                // Ctrl+] is reserved locally and never sent to the guest.
                const escape = chunk.indexOf(0x1d);
                const input = escape === -1 ? chunk : chunk.subarray(0, escape);
                if (input.length)
                    socket.write(JSON.stringify({ input: input.toString("base64") }) + "\n");
                if (escape !== -1)
                    detach();
            };
            const onEnd = () => detach();
            const output = (chunk) => {
                if (!process.stdout.write(chunk))
                    socket.pause();
            };
            const onDrain = () => { socket.resume(); };
            socket.on("data", output);
            socket.once("error", reject);
            socket.once("close", () => {
                process.stdin.off("data", onData);
                process.stdin.off("end", onEnd);
                process.stdout.off("resize", sendSize);
                process.stdout.off("drain", onDrain);
                process.off("SIGTERM", detach);
                process.off("SIGINT", detach);
                restore();
                if (detached)
                    process.stderr.write("\nDetached; VM is still running.\n");
                resolve(0);
            });
            process.stdout.on("drain", onDrain);
            process.stdout.on("resize", sendSize);
            process.stdin.on("data", onData);
            process.stdin.once("end", onEnd);
            process.on("SIGTERM", detach);
            process.on("SIGINT", detach);
            if (head.length)
                output(head);
            sendSize();
            process.stdin.resume();
            if (process.stdin.readableEnded)
                detach();
        });
        req.end();
    });
}
//# sourceMappingURL=console.js.map