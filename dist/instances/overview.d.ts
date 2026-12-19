import { type InstanceRecord } from "./registry.js";
/**
 * One managed VM as shown by `vm list --json` and interactive front ends.
 *
 * Live fields are `null` whenever the supervisor did not report them (the VM is
 * not running, or is unreachable). `null` means "unknown", never zero.
 */
export interface VmOverview {
    name: string;
    state: InstanceRecord["state"] | "unreachable";
    distro: string;
    /** Host folder mounted at /work, or null when the VM has no mount. */
    workdir: string | null;
    createdAt: string;
    stoppedAt: string | null;
    error: string | null;
    resources: {
        cpus: number;
        memoryMiB: number;
    } | null;
    network: {
        netMode: string;
        enableNet: boolean;
    } | null;
    forwards: Array<{
        hostPort: number;
        guestPort: number;
    }> | null;
    /** Uncommitted /work changes; null when unknown or the VM has no mount. */
    pendingChanges: number | null;
}
export type InstanceStatusRequest = (record: InstanceRecord) => Promise<unknown>;
/** Describe one VM, querying its supervisor only when the record says it is running. */
export declare function describeInstance(record: InstanceRecord, request: InstanceStatusRequest): Promise<VmOverview>;
/** Snapshot every managed VM, sorted by name. Running VMs are queried in parallel. */
export declare function collectVmOverview(request: InstanceStatusRequest): Promise<VmOverview[]>;
