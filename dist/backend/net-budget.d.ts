import type { NetBackend } from "unkernel";
/** Guest network payload bytes carried so far. */
export interface NetUsage {
    /** Guest -> remote (TCP payload written plus UDP datagrams sent). */
    sentBytes: number;
    /** Remote -> guest (TCP payload received plus UDP datagrams received). */
    receivedBytes: number;
}
export interface NetBudgetOptions {
    /** Maximum combined sent + received payload bytes. Positive integer. */
    maxBytes: number;
    /** Called once, when traffic would first exceed `maxBytes`. */
    onExceeded?: (usage: NetUsage) => void;
}
export interface BudgetedNetBackend extends NetBackend {
    /** A snapshot of the bytes carried so far. */
    readonly usage: NetUsage;
    /** True once the budget has tripped; all traffic is then refused. */
    readonly exceeded: boolean;
}
export declare class NetBudgetExceededError extends Error {
    readonly code: string;
    constructor(maxBytes: number, code: "ECONNRESET" | "ECONNREFUSED");
}
/**
 * Wrap a NetBackend so the guest's combined TCP and UDP payload never
 * exceeds `maxBytes`. The chunk or datagram that would cross the limit is
 * dropped, every open flow is closed with an error, and every later
 * connection, datagram flow and DNS lookup is refused. Counting covers
 * payload only: TCP/IP headers and the DNS lookups the backend answers
 * itself are not counted.
 */
export declare function budgetBackend(inner: NetBackend, options: NetBudgetOptions): BudgetedNetBackend;
