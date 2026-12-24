import type { Duplex } from "node:stream";
import type { Pty } from "unkernel";
import { type NamedSecret } from "../utils/redact.js";
/** Owns and drains the PTY even while no terminal is attached. */
export declare class InstanceConsole {
    private readonly pty;
    private tail;
    private client?;
    private exitCode?;
    private readonly redactor;
    readonly ended: Promise<number>;
    /**
     * `secrets` are replaced in the stored replay (vm logs, replay on attach). Live
     * output to an attached terminal is passed through unchanged so typing stays responsive.
     */
    constructor(pty: Pick<Pty, "output" | "ended" | "write" | "resize">, secrets?: readonly NamedSecret[]);
    output(): string;
    private record;
    private drain;
    connect(socket: Duplex, head: Buffer): void;
    close(): void;
}
export declare function attachConsole(record: {
    url: string;
    token: string;
}): Promise<number>;
