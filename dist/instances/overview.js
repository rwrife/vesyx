import { listInstances } from "./registry.js";
const isObject = (v) => typeof v === "object" && v !== null;
const isCount = (v) => Number.isInteger(v) && v >= 0;
function liveFields(status) {
    const s = isObject(status) ? status : {};
    const resources = isCount(s.cpus) && isCount(s.memoryMiB) ? { cpus: s.cpus, memoryMiB: s.memoryMiB } : null;
    const network = typeof s.netMode === "string" && typeof s.enableNet === "boolean"
        ? { netMode: s.netMode, enableNet: s.enableNet }
        : null;
    const forwards = Array.isArray(s.forwards) &&
        s.forwards.every((f) => isObject(f) && isCount(f.hostPort) && isCount(f.guestPort))
        ? s.forwards.map((f) => ({ hostPort: f.hostPort, guestPort: f.guestPort }))
        : null;
    const pendingChanges = s.mounted === true && isCount(s.changeCount) ? s.changeCount : null;
    return { resources, network, forwards, pendingChanges };
}
const unknownLive = { resources: null, network: null, forwards: null, pendingChanges: null };
/** Describe one VM, querying its supervisor only when the record says it is running. */
export async function describeInstance(record, request) {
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
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ...base, state: "unreachable", error: `Supervisor unreachable: ${message}`, ...unknownLive };
    }
}
/** Snapshot every managed VM, sorted by name. Running VMs are queried in parallel. */
export async function collectVmOverview(request) {
    const records = await listInstances();
    const rows = await Promise.all(records.map((r) => describeInstance(r, request)));
    return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
//# sourceMappingURL=overview.js.map