import fs from "node:fs";
import path from "node:path";
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * Parse a dotenv-style secrets file: `NAME=VALUE` lines, optional `export `
 * prefix, `#` comment lines, and optional matching single or double quotes
 * around the value (taken literally, no escapes or interpolation).
 * Errors name the file and line but never include file content.
 */
export function parseSecretFile(text, label) {
    const secrets = [];
    const seen = new Set();
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    lines.forEach((raw, index) => {
        const where = `${label}:${index + 1}`;
        let line = raw.trim();
        if (!line || line.startsWith("#"))
            return;
        if (/^export\s/.test(line))
            line = line.slice("export".length).trimStart();
        const eq = line.indexOf("=");
        if (eq === -1)
            throw new Error(`${where}: expected NAME=VALUE.`);
        const name = line.slice(0, eq).trim();
        if (!NAME_RE.test(name))
            throw new Error(`${where}: invalid variable name.`);
        if (seen.has(name))
            throw new Error(`${where}: ${name} is defined more than once.`);
        let value = line.slice(eq + 1).trim();
        const quote = value[0];
        if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
            value = value.slice(1, -1);
        }
        else if (quote === '"' || quote === "'") {
            throw new Error(`${where}: ${name} has an unterminated quote (multi-line values are not supported).`);
        }
        if (!value)
            throw new Error(`${where}: ${name} is empty.`);
        seen.add(name);
        secrets.push({ name, value });
    });
    return secrets;
}
export function readSecretFile(file, cwd) {
    const resolved = path.resolve(cwd, file);
    let text;
    try {
        text = fs.readFileSync(resolved, "utf8");
    }
    catch (err) {
        const code = err.code ?? "unknown error";
        throw new Error(`Cannot read secret file ${resolved} (${code}).`);
    }
    return parseSecretFile(text, resolved);
}
//# sourceMappingURL=secret-file.js.map