import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { deserialize, serialize } from "node:v8";

const MAX_BYTES = 32 * 1024 * 1024;
let runtimeRevision: string | undefined;

// Derived snapshots must also expire when parsing, policy, or deduplication code changes.
function codeRevision(): string {
  if (runtimeRevision) return runtimeRevision;
  const hash = createHash("sha256");
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:js|ts)$/.test(entry.name)) hash.update(path).update(readFileSync(path));
    }
  };
  visit(join(import.meta.dirname, ".."));
  runtimeRevision = hash.digest("hex");
  return runtimeRevision;
}

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");
const snapshotPath = (databasePath: string, account: string): string =>
  join(dirname(databasePath), ".dashboard-cache", `${digest(`${databasePath}:${account}`)}.bin`);

/** Exact-revision cache only: never return stale listings or another account's feed. */
export async function readFeedSnapshot<T>(databasePath: string, account: string, revision: string): Promise<T | null> {
  try {
    const path = snapshotPath(databasePath, account);
    if ((await stat(path)).size > MAX_BYTES) return null;
    const bytes = await readFile(path);
    if (bytes.length > MAX_BYTES) return null;
    const stored = deserialize(bytes) as { revision?: string; runtime?: string; value?: T };
    return stored.revision === revision && stored.runtime === codeRevision() ? stored.value ?? null : null;
  } catch { return null; }
}

export async function writeFeedSnapshot<T>(databasePath: string, account: string, revision: string, value: T): Promise<void> {
  const path = snapshotPath(databasePath, account);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const bytes = serialize({ revision, runtime: codeRevision(), value });
    if (bytes.length > MAX_BYTES) return;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, bytes, { mode: 0o600 });
    await rename(temporary, path);
  } catch {
    // A read-only directory, quota, or interrupted write cannot break live reads.
  } finally { await rm(temporary, { force: true }).catch(() => undefined); }
}
