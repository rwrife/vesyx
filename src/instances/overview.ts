import { listInstances, type InstanceRecord } from "./registry.js";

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
  resources: { cpus: number; memoryMiB: number } | null;
  network: { netMode: string; enableNet: boolean } | null;
  forwards: Array<{ hostPort: number; guestPort: number }> | null;
  /** Uncommitted /work changes; null when unknown or the VM has no mount. */
  pendingChanges: number | null;
}

export type InstanceStatusRequest = (record: InstanceRecord) => Promise<unknown>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

function liveFields(status: unknown): Pick<VmOverview, "resources" | "network" | "forwards" | "pendingChanges"> {
  const s = isObject(status) ? status : {};
  const resources = isCount(s.cpus) && isCount(s.memoryMiB) ? { cpus: s.cpus, memoryMiB: s.memoryMiB } : null;
  const network = typeof s.netMode === "string" && typeof s.enableNet === "boolean"
    ? { netMode: s.netMode, enableNet: s.enableNet }
    : null;
  const forwards = Array.isArray(s.forwards) &&
      s.forwards.every((f) => isObject(f) && isCount(f.hostPort) && isCount(f.guestPort))
    ? (s.forwards as Array<Record<string, number>>).map((f) => ({ hostPort: f.hostPort!, guestPort: f.guestPort! }))
    : null;
  const pendingChanges = s.mounted === true && isCount(s.changeCount) ? s.changeCount : null;
  return { resources, network, forwards, pendingChanges };
}

const unknownLive = { resources: null, network: null, forwards: null, pendingChanges: null };

/** Describe one VM, querying its supervisor only when the record says it is running. */
export async function describeInstance(record: InstanceRecord, request: InstanceStatusRequest): Promise<VmOverview> {
  const base = {
    name: record.name,
    distro: record.distro,
    workdir: record.workdir ?? null,
    createdAt: record.createdAt,
    stoppedAt: record.stoppedAt ?? null,
  };
  if (record.state !== "running") {
    return { ...base, state: record.state, error: record.error ?? null, ...unknownLive };
  }
  try {
    return { ...base, state: "running", error: null, ...liveFields(await request(record)) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...base, state: "unreachable", error: `Supervisor unreachable: ${message}`, ...unknownLive };
  }
}

/** Snapshot every managed VM, sorted by name. Running VMs are queried in parallel. */
export async function collectVmOverview(request: InstanceStatusRequest): Promise<VmOverview[]> {
  const records = await listInstances();
  const rows = await Promise.all(records.map((r) => describeInstance(r, request)));
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
