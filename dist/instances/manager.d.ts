import type { CliOptions } from "../cli.js";
import { type InstanceRecord } from "./registry.js";
/** Ask a VM to shut down and wait up to 15 s for its supervisor to confirm. Never force-kills. */
export declare function stopInstance(name: string, discard: boolean): Promise<void>;
export declare function instanceRequest(record: InstanceRecord, endpoint: string, body?: unknown, timeout?: number): Promise<unknown>;
export declare function startInstance(opts: CliOptions): Promise<InstanceRecord>;
export declare function runInstanceWorker(name: string): Promise<number>;
export declare function runInstanceCommand(opts: CliOptions): Promise<number>;
