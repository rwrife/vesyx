/** Secrets shorter than this are forwarded but not redacted (they would mangle ordinary output). */
export declare const MIN_REDACTED_SECRET_LENGTH = 4;
export interface NamedSecret {
    name: string;
    value: string;
}
/** Placeholder shown instead of a secret value. Never contains any part of the value. */
export declare const redactionMarker: (name: string) => string;
/**
 * Replaces secret values in a byte stream. Each `push` returns the bytes that are
 * safe to emit now; up to (longest secret - 1) trailing bytes are held back in case
 * they begin a secret split across chunks. `flush` emits the rest at end of stream.
 */
export declare class SecretRedactor {
    private readonly needles;
    private readonly holdBack;
    private pending;
    constructor(secrets: readonly NamedSecret[]);
    get active(): boolean;
    push(chunk: Uint8Array): Buffer;
    flush(): Buffer;
    /** Redact a complete string. Secrets are whole UTF-8 sequences, so the result stays valid text. */
    redactText(text: string): string;
    /** Redact a complete buffer (no state carried between calls). */
    redactAll(data: Uint8Array): Buffer;
    /**
     * Emit bytes from `data`, replacing secrets, for match positions before `limit`.
     * Returns the output and how many input bytes it covers.
     */
    private scan;
}
