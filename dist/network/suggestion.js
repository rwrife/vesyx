import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
/** Build a review-only proposal; observed traffic never changes the policy. */
export function suggestNetworkRules(events, omittedObservations = 0) {
    const observations = events.map(({ source, kind, target, allowed }) => ({
        source,
        kind,
        target,
        allowed,
    }));
    const unsupported = [];
    const portsByRule = new Map();
    for (const event of events) {
        if (event.kind !== "connect") {
            unsupported.push({ source: event.source, kind: event.kind, target: event.target });
            continue;
        }
        const split = event.target.lastIndexOf(":");
        const host = event.target.slice(0, split);
        const port = Number(event.target.slice(split + 1));
        if (split < 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
            unsupported.push({ source: event.source, kind: event.kind, target: event.target });
            continue;
        }
        const to = host === "host"
            ? { host: true }
            : net.isIPv4(host)
                ? { cidr: `${host}/32` }
                : { service: host };
        const key = `${event.source}\0${JSON.stringify(to)}`;
        let rule = portsByRule.get(key);
        if (!rule) {
            rule = { source: event.source, to, ports: new Set() };
            portsByRule.set(key, rule);
        }
        rule.ports.add(port);
    }
    const candidates = [...portsByRule.values()]
        .map(({ source, to, ports }) => ({ source, to, tcp: [...ports].sort((a, b) => a - b) }))
        .sort((a, b) => a.source.localeCompare(b.source) || JSON.stringify(a.to).localeCompare(JSON.stringify(b.to)));
    return { version: 1, omittedObservations, observations, candidates, unsupported };
}
export async function writeNetworkSuggestion(file, events, omittedObservations = 0) {
    const target = path.resolve(file);
    const report = suggestNetworkRules(events, omittedObservations);
    await fsp.writeFile(target, `${JSON.stringify(report, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
    });
}
//# sourceMappingURL=suggestion.js.map