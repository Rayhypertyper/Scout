import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFeedSnapshot, writeFeedSnapshot } from "../src/dashboard/feedSnapshot.js";

describe("persistent Canada feed", () => {
  it("restores exact revisions across readers and rejects changed data or accounts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "canada-feed-"));
    const db = join(dir, "jobs.db");
    const value = { entries: [{ id: "newest", tabs: new Set(["canada"]) }] };
    try {
      expect(await readFeedSnapshot(db, "alice", "roles:actions:time")).toBeNull();
      await writeFeedSnapshot(db, "alice", "roles:actions:time", value);
      expect(await readFeedSnapshot(db, "alice", "roles:actions:time")).toEqual(value);
      for (const revision of ["new-roles:actions:time", "roles:new-actions:time", "roles:actions:new-day"]) {
        expect(await readFeedSnapshot(db, "alice", revision)).toBeNull();
      }
      expect(await readFeedSnapshot(db, "bob", "roles:actions:time")).toBeNull();
      const files = await readdir(join(dir, ".dashboard-cache"));
      expect(files).toHaveLength(1);
      const file = join(dir, ".dashboard-cache", files[0]!);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      await writeFile(file, "broken cache");
      expect(await readFeedSnapshot(db, "alice", "roles:actions:time")).toBeNull();
      await writeFeedSnapshot(db, "alice", "next", value);
      expect(await readFeedSnapshot(db, "alice", "next")).toEqual(value);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
