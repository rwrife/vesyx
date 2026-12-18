import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OverlayFs } from "../src/fs/overlay-fs.js";
import { applyReviewPlan, reviewChanges } from "../src/fs/review.js";

const enc = new TextEncoder();

async function put(overlay: OverlayFs, p: string, text: string): Promise<void> {
  const exists = await overlay.getattr(p).then(() => true, () => false);
  const fh = exists
    ? await overlay.open(p, { read: true, write: true, truncate: true, append: false })
    : await overlay.create(p, 0o644);
  await fh.write!(0, enc.encode(text));
  await fh.close?.();
}

function scripted(answers: string[]) {
  const asked: string[] = [];
  let output = "";
  return {
    asked,
    output: () => output,
    io: {
      ask: async (q: string) => {
        asked.push(q);
        if (!answers.length) throw new Error(`Unexpected question: ${q}`);
        return answers.shift()!;
      },
      write: (t: string) => { output += t; },
      color: false,
    },
  };
}

describe("interactive change review", () => {
  let hostDir: string;
  let overlay: OverlayFs;
  const host = (p: string) => fsp.readFile(path.join(hostDir, p), "utf8");

  beforeEach(async () => {
    hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-review-"));
    await fsp.writeFile(path.join(hostDir, "notes.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\n");
    await fsp.writeFile(path.join(hostDir, "gone.txt"), "delete me\n");
    overlay = new OverlayFs(hostDir);
    await put(overlay, "/added.txt", "added\n");
    await overlay.remove("/gone.txt", false);
    await put(overlay, "/notes.txt", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  });

  afterEach(async () => {
    await fsp.rm(hostDir, { recursive: true, force: true });
  });

  it("applies selected files and hunks, leaving the rest untouched on the host", async () => {
    // Order: added.txt, gone.txt, notes.txt
    const s = scripted(["d", "y", "n", "h", "n", "y", "y"]);
    const plan = await reviewChanges(await overlay.collectChanges(), s.io);
    expect(s.output()).toContain("+added");
    expect(s.asked.at(2)).not.toContain("[h]unks");
    expect(s.asked.at(3)).toContain("[h]unks");
    expect(plan).toEqual({ paths: ["added.txt"], hunks: new Map([["notes.txt", [expect.any(String)]]]) });

    const outcome = await applyReviewPlan(overlay, plan!);
    expect(outcome.failed).toBeUndefined();
    expect(await host("added.txt")).toBe("added\n");
    expect(await host("gone.txt")).toBe("delete me\n");
    expect(await host("notes.txt")).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  });

  it("writes nothing when the user quits, selects nothing, or declines the confirmation", async () => {
    const changes = await overlay.collectChanges();
    expect(await reviewChanges(changes, scripted(["y", "q"]).io)).toBeNull();
    expect(await reviewChanges(changes, scripted(["n", "n", "n"]).io)).toBeNull();
    const declined = scripted(["y", "y", "y", ""]);
    expect(await reviewChanges(changes, declined.io)).toBeNull();
    expect(declined.output()).toContain("nothing was applied");
    await expect(fsp.stat(path.join(hostDir, "added.txt"))).rejects.toThrow();
    expect(await host("gone.txt")).toBe("delete me\n");
  });

  it("explains why hunks are unavailable and reports conflicts without partial writes", async () => {
    const s = scripted(["h", "y", "y", "y", "y"]);
    const plan = await reviewChanges(await overlay.collectChanges(), s.io);
    expect(s.output()).toMatch(/Hunks unavailable: New files are applied whole/);
    await fsp.writeFile(path.join(hostDir, "gone.txt"), "edited on host\n");
    const outcome = await applyReviewPlan(overlay, plan!);
    expect(outcome.failed?.message).toMatch(/Host files changed/);
    await expect(fsp.stat(path.join(hostDir, "added.txt"))).rejects.toThrow();
    expect(await host("gone.txt")).toBe("edited on host\n");
  });
});
