import crypto from "node:crypto";
import { commitChanges, ConflictError, type CommitResult } from "./commit.js";
import { diffLines, isBinaryBuffer, type DiffOp } from "./diff.js";
import type { FsChange, OverlayFs } from "./overlay-fs.js";

export interface TextHunk {
  /** Content-derived id; stays stable while this hunk's text and position are unchanged. */
  id: string;
  /** 1-based first old line (0 when the hunk only inserts before line 1). */
  oldStart: number;
  /** 1-based first new line (0 when the hunk only deletes from the start). */
  newStart: number;
  removed: string[];
  added: string[];
}

export type HunkListing =
  | { path: string; supported: true; hunks: TextHunk[]; modeChanged: boolean }
  | { path: string; supported: false; reason: string };

export class HunkSelectionError extends Error {
  readonly unmatched: string[];
  constructor(message: string, unmatched: string[] = []) {
    super(message);
    this.name = "HunkSelectionError";
    this.unmatched = unmatched;
  }
}

interface Block {
  hunk: TextHunk;
  start: number;
  end: number;
}

/** Split text into lines that keep their terminators so reassembly is byte-exact. */
function splitKeepingEol(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

const decoder = new TextDecoder("utf-8", { fatal: true });

function unsupportedReason(change: FsChange): string | undefined {
  if (change.entryKind !== "file") return `Hunks are only available for regular files, not ${change.entryKind}s.`;
  if (change.kind === "added") return "New files are applied whole; select the file path instead.";
  if (change.kind === "deleted") return "Deletions are applied whole; select the file path instead.";
  if (change.previousEntryKind !== undefined) return `Path changed from ${change.previousEntryKind} to file; select the whole path.`;
  const before = change.originalContent ?? new Uint8Array(0);
  const after = change.content ?? new Uint8Array(0);
  if (isBinaryBuffer(before) || isBinaryBuffer(after)) return "Binary or non-UTF-8 file; select the whole path.";
  return undefined;
}

function blocksFor(change: FsChange): { ops: DiffOp[]; blocks: Block[] } {
  const ops = diffLines(
    splitKeepingEol(decoder.decode(change.originalContent ?? new Uint8Array(0))),
    splitKeepingEol(decoder.decode(change.content ?? new Uint8Array(0))),
  );
  const blocks: Block[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (let i = 0; i < ops.length;) {
    if (ops[i].type === "equal") {
      oldLine++;
      newLine++;
      i++;
      continue;
    }
    const start = i;
    const removed: string[] = [];
    const added: string[] = [];
    while (i < ops.length && ops[i].type !== "equal") {
      (ops[i].type === "delete" ? removed : added).push(ops[i].line);
      i++;
    }
    const oldStart = removed.length ? oldLine : oldLine - 1;
    const newStart = added.length ? newLine : newLine - 1;
    const id = crypto.createHash("sha256")
      .update(JSON.stringify([change.path, oldStart, removed, added]))
      .digest("hex").slice(0, 12);
    blocks.push({ hunk: { id, oldStart, newStart, removed, added }, start, end: i });
    oldLine += removed.length;
    newLine += added.length;
  }
  return { ops, blocks };
}

/** List independently selectable change blocks for one pending change. */
export function listHunks(change: FsChange): HunkListing {
  const reason = unsupportedReason(change);
  if (reason) return { path: change.path, supported: false, reason };
  return {
    path: change.path,
    supported: true,
    hunks: blocksFor(change).blocks.map((b) => b.hunk),
    modeChanged: change.mode !== undefined && change.originalMode !== undefined &&
      (change.mode & 0o777) !== (change.originalMode & 0o777),
  };
}

/**
 * Build file bytes containing the original text plus only the selected hunks.
 * Every id must match a current hunk, otherwise nothing is produced.
 */
export function applySelectedHunks(change: FsChange, hunkIds: string[]): Uint8Array {
  const reason = unsupportedReason(change);
  if (reason) throw new HunkSelectionError(`${change.path}: ${reason}`);
  if (!hunkIds.length) throw new HunkSelectionError("Select at least one hunk.");
  const { ops, blocks } = blocksFor(change);
  const wanted = new Set(hunkIds);
  const unmatched = [...wanted].filter((id) => !blocks.some((b) => b.hunk.id === id));
  if (unmatched.length) {
    throw new HunkSelectionError(
      `No current hunk in ${change.path} matches: ${unmatched.join(", ")}. Re-list hunks; the file may have changed.`,
      unmatched,
    );
  }
  const out: string[] = [];
  let blockIndex = 0;
  for (let i = 0; i < ops.length;) {
    const block = blocks[blockIndex];
    if (block && block.start === i) {
      const take = wanted.has(block.hunk.id) ? "insert" : "delete";
      for (let j = block.start; j < block.end; j++) if (ops[j].type === take) out.push(ops[j].line);
      i = block.end;
      blockIndex++;
    } else {
      out.push(ops[i].line);
      i++;
    }
  }
  return new TextEncoder().encode(out.join(""));
}

/**
 * Commit selected text hunks of one modified file to the host. The host keeps
 * its current mode; the unselected hunks (and any mode change) stay pending.
 */
export async function commitOverlayHunks(
  overlay: OverlayFs,
  relPath: string,
  hunkIds: string[],
  options: { force?: boolean } = {},
): Promise<CommitResult & { remainingHunks: number }> {
  const target = relPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^work\//, "");
  const change = (await overlay.collectChanges()).find((c) => c.path === target);
  if (!change) throw new HunkSelectionError(`No pending change for ${relPath}.`, [relPath]);
  if (!options.force) {
    const conflicts = await overlay.detectHostConflicts([change]);
    if (conflicts.length) throw new ConflictError(conflicts);
  }
  const content = applySelectedHunks(change, hunkIds);
  const result = await commitChanges(overlay.hostDir, [{ ...change, content, mode: change.originalMode }]);
  const remaining = (await overlay.collectChanges()).find((c) => c.path === target);
  if (remaining) overlay.markPartiallyCommitted(target, content);
  else overlay.markCommitted([target]);
  const left = remaining ? listHunks(remaining) : undefined;
  return { ...result, remainingHunks: left?.supported ? left.hunks.length : 0 };
}
