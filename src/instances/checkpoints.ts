import fsp from "node:fs/promises";
import path from "node:path";
import type { FsChange } from "../fs/overlay-fs.js";
import { instanceDir } from "./registry.js";

interface StoredChange extends Omit<FsChange, "content" | "originalContent"> {
  content?: string;
  originalContent?: string;
}

interface CheckpointRecord {
  version: 1;
  instanceName: string;
  name: string;
  createdAt: string;
  changes: StoredChange[];
}

export interface CheckpointSummary {
  name: string;
  createdAt: string;
  changeCount: number;
  storageBytes: number;
}

export function validateCheckpointName(name: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) {
    throw new Error("Checkpoint names must be 1..63 lowercase letters, digits, underscores or hyphens, starting with a letter or digit.");
  }
  return name;
}

function checkpointsDir(instanceName: string): string {
  return path.join(instanceDir(instanceName), "checkpoints");
}

function checkpointPath(instanceName: string, checkpointName: string): string {
  return path.join(checkpointsDir(instanceName), `${validateCheckpointName(checkpointName)}.json`);
}

function encodeChanges(changes: FsChange[]): StoredChange[] {
  return changes.map(({ content, originalContent, ...change }) => ({
    ...change,
    ...(content !== undefined ? { content: Buffer.from(content).toString("base64") } : {}),
    ...(originalContent !== undefined ? { originalContent: Buffer.from(originalContent).toString("base64") } : {}),
  }));
}

function decodeChanges(changes: StoredChange[]): FsChange[] {
  if (!Array.isArray(changes)) throw new Error("Invalid checkpoint changes.");
  return changes.map((change) => {
    if (!change || typeof change !== "object" || typeof change.path !== "string" ||
        typeof change.guestPath !== "string" || !["added", "modified", "deleted"].includes(change.kind) ||
        !["file", "dir", "symlink"].includes(change.entryKind)) {
      throw new Error("Invalid checkpoint change entry.");
    }
    const { content, originalContent, ...rest } = change;
    if ((content !== undefined && typeof content !== "string") ||
        (originalContent !== undefined && typeof originalContent !== "string")) {
      throw new Error("Invalid checkpoint file content.");
    }
    return {
      ...rest,
      ...(content !== undefined ? { content: new Uint8Array(Buffer.from(content, "base64")) } : {}),
      ...(originalContent !== undefined ? { originalContent: new Uint8Array(Buffer.from(originalContent, "base64")) } : {}),
    };
  });
}

async function readRecord(instanceName: string, checkpointName: string): Promise<CheckpointRecord> {
  const file = checkpointPath(instanceName, checkpointName);
  const stat = await fsp.lstat(file);
  if (!stat.isFile()) throw new Error(`Checkpoint "${checkpointName}" is not a regular file.`);
  const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as CheckpointRecord;
  if (parsed.version !== 1 || parsed.instanceName !== instanceName || parsed.name !== checkpointName ||
      typeof parsed.createdAt !== "string") {
    throw new Error(`Invalid checkpoint record for "${checkpointName}".`);
  }
  decodeChanges(parsed.changes);
  return parsed;
}

export async function createCheckpoint(
  instanceName: string,
  checkpointName: string,
  changes: FsChange[],
): Promise<CheckpointSummary> {
  const name = validateCheckpointName(checkpointName);
  const dir = checkpointsDir(instanceName);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await fsp.chmod(dir, 0o700);
  const record: CheckpointRecord = {
    version: 1, instanceName, name, createdAt: new Date().toISOString(),
    changes: encodeChanges(changes),
  };
  const serialized = JSON.stringify(record) + "\n";
  const file = checkpointPath(instanceName, name);
  let handle: Awaited<ReturnType<typeof fsp.open>> | undefined;
  try {
    handle = await fsp.open(file, "wx", 0o600);
    await handle.writeFile(serialized);
    await handle.sync();
    await handle.close();
    handle = undefined;
  } catch (err) {
    await handle?.close();
    if (handle) await fsp.rm(file, { force: true });
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Checkpoint "${name}" already exists for VM "${instanceName}".`);
    }
    throw err;
  }
  return {
    name, createdAt: record.createdAt, changeCount: changes.length,
    storageBytes: Buffer.byteLength(serialized),
  };
}

export async function listCheckpoints(instanceName: string): Promise<CheckpointSummary[]> {
  let entries;
  try {
    entries = await fsp.readdir(checkpointsDir(instanceName), { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name.slice(0, -5))
    .sort();
  return Promise.all(names.map(async (name) => {
    const record = await readRecord(instanceName, name);
    const stat = await fsp.stat(checkpointPath(instanceName, name));
    return { name, createdAt: record.createdAt, changeCount: record.changes.length, storageBytes: stat.size };
  }));
}

export async function restoreCheckpoint(instanceName: string, checkpointName: string): Promise<FsChange[]> {
  const record = await readRecord(instanceName, checkpointName);
  return decodeChanges(record.changes);
}

export async function removeCheckpoint(instanceName: string, checkpointName: string): Promise<void> {
  await fsp.rm(checkpointPath(instanceName, checkpointName));
}
