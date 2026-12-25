/** Secrets shorter than this are forwarded but not redacted (they would mangle ordinary output). */
export const MIN_REDACTED_SECRET_LENGTH = 4;

export interface NamedSecret {
  name: string;
  value: string;
}

/** Placeholder shown instead of a secret value. Never contains any part of the value. */
export const redactionMarker = (name: string): string => `[REDACTED:${name}]`;

interface Needle {
  bytes: Buffer;
  marker: Buffer;
}

/**
 * Replaces secret values in a byte stream. Each `push` returns the bytes that are
 * safe to emit now; up to (longest secret - 1) trailing bytes are held back in case
 * they begin a secret split across chunks. `flush` emits the rest at end of stream.
 */
export class SecretRedactor {
  private readonly needles: Needle[];
  private readonly holdBack: number;
  private pending = Buffer.alloc(0);

  constructor(secrets: readonly NamedSecret[]) {
    this.needles = secrets
      .filter((s) => Buffer.byteLength(s.value) >= MIN_REDACTED_SECRET_LENGTH)
      .map((s) => ({ bytes: Buffer.from(s.value), marker: Buffer.from(redactionMarker(s.name)) }))
      // Longest first, so a secret containing another secret is replaced whole.
      .sort((a, b) => b.bytes.length - a.bytes.length);
    this.holdBack = Math.max(0, ...this.needles.map((n) => n.bytes.length - 1));
  }

  get active(): boolean {
    return this.needles.length > 0;
  }

  push(chunk: Uint8Array): Buffer {
    if (!this.active) return Buffer.from(chunk);
    const data = Buffer.concat([this.pending, chunk]);
    const { out, consumed } = this.scan(data, data.length - this.holdBack);
    this.pending = data.subarray(consumed);
    return out;
  }

  flush(): Buffer {
    const { out } = this.scan(this.pending, this.pending.length);
    this.pending = Buffer.alloc(0);
    return out;
  }

  /** Redact a complete string. Secrets are whole UTF-8 sequences, so the result stays valid text. */
  redactText(text: string): string {
    return this.active ? this.redactAll(Buffer.from(text)).toString("utf8") : text;
  }

  /** Redact a complete buffer (no state carried between calls). */
  redactAll(data: Uint8Array): Buffer {
    if (!this.active) return Buffer.from(data);
    return this.scan(Buffer.from(data), data.length).out;
  }

  /**
   * Emit bytes from `data`, replacing secrets, for match positions before `limit`.
   * Returns the output and how many input bytes it covers.
   */
  private scan(data: Buffer, limit: number): { out: Buffer; consumed: number } {
    const parts: Buffer[] = [];
    let start = 0;
    let i = 0;
    while (i < limit) {
      const hit = this.needles.find(
        (n) => i + n.bytes.length <= data.length && data.compare(n.bytes, 0, n.bytes.length, i, i + n.bytes.length) === 0,
      );
      if (hit) {
        parts.push(data.subarray(start, i), hit.marker);
        i += hit.bytes.length;
        start = i;
      } else {
        i++;
      }
    }
    const consumed = Math.max(start, Math.max(0, limit));
    parts.push(data.subarray(start, consumed));
    return { out: Buffer.concat(parts), consumed };
  }
}
