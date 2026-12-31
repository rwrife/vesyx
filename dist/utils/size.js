const UNITS = {
    "": 1,
    b: 1,
    k: 1024,
    kb: 1024,
    kib: 1024,
    m: 1024 ** 2,
    mb: 1024 ** 2,
    mib: 1024 ** 2,
    g: 1024 ** 3,
    gb: 1024 ** 3,
    gib: 1024 ** 3,
    t: 1024 ** 4,
    tb: 1024 ** 4,
    tib: 1024 ** 4,
};
/**
 * Parse a byte size such as `500000`, `512k`, `100m`, `1.5g` or `2GiB`.
 * Units are binary (k = 1024). The result is a positive whole number of bytes.
 */
export function parseByteSize(input, flag) {
    const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(input);
    const unit = match ? UNITS[match[2].toLowerCase()] : undefined;
    if (!match || unit === undefined) {
        throw new Error(`Invalid size for ${flag}: ${JSON.stringify(input)} (e.g. 500k, 100m, 2g).`);
    }
    const bytes = Math.floor(Number(match[1]) * unit);
    if (!Number.isSafeInteger(bytes) || bytes < 1) {
        throw new Error(`Invalid size for ${flag}: ${JSON.stringify(input)} must be at least 1 byte.`);
    }
    return bytes;
}
//# sourceMappingURL=size.js.map