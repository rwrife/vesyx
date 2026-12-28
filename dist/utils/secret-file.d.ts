import type { NamedSecret } from "./redact.js";
/**
 * Parse a dotenv-style secrets file: `NAME=VALUE` lines, optional `export `
 * prefix, `#` comment lines, and optional matching single or double quotes
 * around the value (taken literally, no escapes or interpolation).
 * Errors name the file and line but never include file content.
 */
export declare function parseSecretFile(text: string, label: string): NamedSecret[];
export declare function readSecretFile(file: string, cwd: string): NamedSecret[];
