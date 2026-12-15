import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCheckpoint, listCheckpoints, removeCheckpoint, restoreCheckpoint } from "../src/instances/checkpoints.js";
import { reserveInstance } from "../src/instances/registry.js";
import type { FsChange } from "../src/fs/overlay-fs.js";

describe("managed VM checkpoints", () => {
  let dir: string;
  let previousRoot: string | undefined;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-checkpoints-"));
    previousRoot = process.env.VESYX_INSTANCE_DIR;
    process.env.VESYX_INSTANCE_DIR = path.join(dir, "instances");
    await reserveInstance({ name: "one", distro: "alpine" });
    await reserveInstance({ name: "two", distro: "alpine" });
  });

  afterEach(async () => {
    if (previousRoot === undefined) delete process.env.VESYX_INSTANCE_DIR;
    else process.env.VESYX_INSTANCE_DIR = previousRoot;
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it("persists binary diffs per VM, lists metadata, rejects overwrites and cleans up", async () => {
    const changes: FsChange[] = [{
      path: "data.bin", guestPath: "/data.bin", kind: "added", entryKind: "file",
      content: new Uint8Array([0, 1, 255]), mode: 0o644,
    }];
    const created = await createCheckpoint("one", "before", changes);
    expect(created).toMatchObject({ name: "before", changeCount: 1 });
    expect(created.storageBytes).toBeGreaterThan(0);
    await expect(createCheckpoint("one", "before", changes)).rejects.toThrow(/already exists/);
    expect(await listCheckpoints("two")).toEqual([]);
    expect(await listCheckpoints("one")).toMatchObject([{ name: "before", changeCount: 1 }]);
    expect((await restoreCheckpoint("one", "before"))[0].content).toEqual(changes[0].content);
    await removeCheckpoint("one", "before");
    expect(await listCheckpoints("one")).toEqual([]);
  });
});
