import type { FlowEvent } from "./backend.js";
export interface NetworkSuggestion {
    version: 1;
    omittedObservations: number;
    observations: Array<Pick<FlowEvent, "source" | "kind" | "target" | "allowed">>;
    candidates: Array<{
        source: string;
        to: {
            service: string;
        } | {
            host: true;
        } | {
            cidr: string;
        };
        tcp: number[];
    }>;
    unsupported: Array<Pick<FlowEvent, "source" | "kind" | "target">>;
}
/** Build a review-only proposal; observed traffic never changes the policy. */
export declare function suggestNetworkRules(events: readonly FlowEvent[], omittedObservations?: number): NetworkSuggestion;
export declare function writeNetworkSuggestion(file: string, events: readonly FlowEvent[], omittedObservations?: number): Promise<void>;
