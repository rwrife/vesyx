/**
 * Parse a byte size such as `500000`, `512k`, `100m`, `1.5g` or `2GiB`.
 * Units are binary (k = 1024). The result is a positive whole number of bytes.
 */
export declare function parseByteSize(input: string, flag: string): number;
