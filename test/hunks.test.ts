import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConflictError } from "../src/fs/commit.js";
import { applySelectedHunks, commitOverlayHunks, HunkSelectionError, listHunks } from "../src/fs/hunks.js";
import { OverlayFs } from "../src/fs/overlay-fs.js";

const enc = new TextEncoder();
const ORIGINAL = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
const EDITED = "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";

async function writeOverlay(overlay: OverlayFs, p: string, text: string | Uint8Array): Promise<void> {
  const exists = await overlay.getattr(p).then(() => true, () => false);
  const fh = exists
    ? await overlay.open(p, { read: true, write: true, truncate: true, append: false })
    : await overlay.create(p, 0o644);
  await fh.write!(0, typeof text === "string" ? enc.encode(text) : text);
  await fh.close?.();
}

describe("text hunk selection", () => {
  let hostDir: string;
  let overlay: OverlayFs;
  const host = (p: string) => fsp.readFile(path.join(hostDir, p), "utf8");
  const change = async (p: string) => (await overlay.collectChanges()).find((c) => c.path === p)!;

  beforeEach(async () => {
    hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-hunks-"));
    await fsp.writeFile(path.join(hostDir, "notes.txt"), ORIGINAL);
    await fsp.writeFile(path.join(hostDir, "image.bin"), Buffer.from([0, 1, 2, 0xff]));
    overlay = new OverlayFs(hostDir);
  });

  afterEach(async () => {
    await fsp.rm(hostDir, { recursive: true, force: true });
  });

  it("commits only the selected hunk and keeps the rest pending", async () => {
    await writeOverlay(overlay, "/notes.txt", EDITED);
    const listing = listHunks(await change("notes.txt"));
    if (!listing.supported) throw new Error(listing.reason);
    expect(listing.hunks).toMatchObject([
      { oldStart: 1, newStart: 1, removed: ["one\n"], added: ["ONE\n"] },
      { oldStart: 7, newStart: 8, removed: [], added: ["eight\n"] },
    ]);

    const result = await commitOverlayHunks(overlay, "notes.txt", [listing.hunks[1].id]);
    expect(result.remainingHunks).toBe(1);
    expect(await host("notes.txt")).toBe(`${ORIGINAL}eight\n`);
    expect(await overlay.readText("/notes.txt")).toBe(EDITED);

    const rest = listHunks(await change("notes.txt"));
    if (!rest.supported) throw new Error(rest.reason);
    expect(rest.hunks).toHaveLength(1);
    expect(await overlay.detectHostConflicts()).toEqual([]);

    const final = await commitOverlayHunks(overlay, "/work/notes.txt", [rest.hunks[0].id]);
    expect(final.remainingHunks).toBe(0);
    expect(await host("notes.txt")).toBe(EDITED);
    expect(await overlay.collectChanges()).toEqual([]);
  });

  it("preserves CRLF endings and a missing final newline byte-for-byte", () => {
    const listing = {
      path: "crlf.txt", guestPath: "/crlf.txt", kind: "modified" as const, entryKind: "file" as const,
      originalContent: enc.encode("a\r\nb\r\nc"), content: enc.encode("A\r\nb\r\nC"),
    };
    const hunks = listHunks(listing);
    if (!hunks.supported) throw new Error(hunks.reason);
    expect(new TextDecoder().decode(applySelectedHunks(listing, [hunks.hunks[1].id]))).toBe("a\r\nb\r\nC");
  });

  it("rejects stale ids, unsupported files and host conflicts without writing", async () => {
    await writeOverlay(overlay, "/notes.txt", EDITED);
    await expect(commitOverlayHunks(overlay, "notes.txt", ["deadbeef0000"])).rejects.toThrow(HunkSelectionError);
    await expect(commitOverlayHunks(overlay, "notes.txt", [])).rejects.toThrow(/at least one hunk/);
    await expect(commitOverlayHunks(overlay, "missing.txt", ["x"])).rejects.toThrow(/No pending change/);
    expect(await host("notes.txt")).toBe(ORIGINAL);

    await writeOverlay(overlay, "/image.bin", new Uint8Array([0, 9, 9, 0xff]));
    await writeOverlay(overlay, "/new.txt", "new\n");
    expect(listHunks(await change("image.bin"))).toMatchObject({ supported: false, reason: /Binary/ });
    expect(listHunks(await change("new.txt"))).toMatchObject({ supported: false, reason: /New files/ });

    const listing = listHunks(await change("notes.txt"));
    if (!listing.supported) throw new Error(listing.reason);
    await fsp.writeFile(path.join(hostDir, "notes.txt"), "edited on host\n");
    await expect(commitOverlayHunks(overlay, "notes.txt", [listing.hunks[0].id])).rejects.toThrow(ConflictError);
    expect(await host("notes.txt")).toBe("edited on host\n");
  });
});
