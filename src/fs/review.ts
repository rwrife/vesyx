import { commitOverlay, type CommitResult } from "./commit.js";
import { formatChangesDiff, formatSummary } from "./diff.js";
import { commitOverlayHunks, listHunks, type TextHunk } from "./hunks.js";
import type { FsChange, OverlayFs } from "./overlay-fs.js";

export interface ReviewPlan {
  /** Whole changes to apply, by mount-relative path. */
  paths: string[];
  /** Modified text files to apply partially: path -> selected hunk ids. */
  hunks: Map<string, string[]>;
}

export interface ReviewIo {
  ask(question: string): Promise<string>;
  write(text: string): void;
  color?: boolean;
}

export interface ReviewOutcome {
  files: CommitResult | null;
  hunkFiles: string[];
  failed?: { path: string; message: string };
}

const kindLabel: Record<FsChange["kind"], string> = { added: "added", modified: "modified", deleted: "deleted" };

function formatHunk(hunk: TextHunk): string {
  const strip = (l: string) => l.replace(/\r?\n$/, "");
  return [
    `@@ -${hunk.oldStart},${hunk.removed.length} +${hunk.newStart},${hunk.added.length} @@`,
    ...hunk.removed.map((l) => `-${strip(l)}`),
    ...hunk.added.map((l) => `+${strip(l)}`),
  ].join("\n");
}

/**
 * Walk the user through every pending change. Returns the selection, or null
 * when the user quits or declines the final confirmation (nothing is applied).
 */
export async function reviewChanges(changes: FsChange[], io: ReviewIo): Promise<ReviewPlan | null> {
  const plan: ReviewPlan = { paths: [], hunks: new Map() };
  const total = changes.length;
  for (let index = 0; index < total; index++) {
    const change = changes[index];
    const listing = listHunks(change);
    const canSplit = listing.supported && listing.hunks.length > 1;
    const label = `[${index + 1}/${total}] ${change.path}${change.entryKind === "dir" ? "/" : ""} (${kindLabel[change.kind]})`;
    for (;;) {
      const options = `[y]es / [n]o / [d]iff${canSplit ? " / [h]unks" : ""} / [q]uit`;
      const answer = (await io.ask(`${label} apply? ${options}: `)).trim().toLowerCase();
      if (answer === "y" || answer === "yes") {
        plan.paths.push(change.path);
        break;
      }
      if (answer === "n" || answer === "no" || answer === "") break;
      if (answer === "q" || answer === "quit") {
        io.write("Review cancelled; nothing was applied.\n");
        return null;
      }
      if (answer === "d" || answer === "diff") {
        io.write(`${formatChangesDiff([change], { color: io.color })}\n`);
        continue;
      }
      if ((answer === "h" || answer === "hunks") && canSplit && listing.supported) {
        const chosen: string[] = [];
        for (let h = 0; h < listing.hunks.length; h++) {
          const hunk = listing.hunks[h];
          io.write(`${formatHunk(hunk)}\n`);
          let pick: string;
          do {
            pick = (await io.ask(`  hunk ${h + 1}/${listing.hunks.length} apply? [y]es / [N]o: `)).trim().toLowerCase();
          } while (!["y", "yes", "n", "no", ""].includes(pick));
          if (pick === "y" || pick === "yes") chosen.push(hunk.id);
        }
        if (chosen.length === listing.hunks.length) plan.paths.push(change.path);
        else if (chosen.length) plan.hunks.set(change.path, chosen);
        break;
      }
      if (answer === "h" || answer === "hunks") {
        io.write(listing.supported
          ? "This file has a single hunk; answer y or n.\n"
          : `Hunks unavailable: ${listing.reason}\n`);
        continue;
      }
      io.write(`Please answer ${options}.\n`);
    }
  }

  // A file inside a path that changed from a file to a directory needs that replacement first.
  for (const selected of [...plan.paths, ...plan.hunks.keys()]) {
    for (const parent of changes) {
      if (parent.previousEntryKind !== undefined && parent.entryKind === "dir" &&
          selected.startsWith(`${parent.path}/`) && !plan.paths.includes(parent.path)) {
        plan.paths.push(parent.path);
        io.write(`Also applying ${parent.path}/ (it replaces a ${parent.previousEntryKind} that ${selected} needs).\n`);
      }
    }
  }

  const count = plan.paths.length + plan.hunks.size;
  if (count === 0) {
    io.write("Nothing selected; nothing was applied.\n");
    return null;
  }
  const selected = changes.filter((c) => plan.paths.includes(c.path));
  io.write(`\n${formatSummary(selected, { color: io.color })}\n`);
  for (const [p, ids] of plan.hunks) io.write(`  ~ ${p} (${ids.length} selected hunk${ids.length === 1 ? "" : "s"})\n`);
  const confirm = (await io.ask(`Apply ${count} selected change${count === 1 ? "" : "s"}? [y]es / [N]o: `)).trim().toLowerCase();
  if (confirm !== "y" && confirm !== "yes") {
    io.write("Review cancelled; nothing was applied.\n");
    return null;
  }
  return plan;
}

/**
 * Apply a review plan: whole changes in one guarded commit, then partial files
 * one at a time. Stops at the first failure and reports what was already written.
 */
export async function applyReviewPlan(
  overlay: OverlayFs,
  plan: ReviewPlan,
  options: { force?: boolean } = {},
): Promise<ReviewOutcome> {
  const outcome: ReviewOutcome = { files: null, hunkFiles: [] };
  try {
    if (plan.paths.length) {
      outcome.files = await commitOverlay(overlay, { paths: plan.paths, force: options.force });
    }
  } catch (err) {
    outcome.failed = { path: plan.paths.join(", "), message: err instanceof Error ? err.message : String(err) };
    return outcome;
  }
  for (const [p, ids] of plan.hunks) {
    try {
      await commitOverlayHunks(overlay, p, ids, { force: options.force });
      outcome.hunkFiles.push(p);
    } catch (err) {
      outcome.failed = { path: p, message: err instanceof Error ? err.message : String(err) };
      return outcome;
    }
  }
  return outcome;
}
