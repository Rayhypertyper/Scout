import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { listingRetentionEnabled } from "../config/listingRetention.js";
import { expiredListingIdLookup } from "../database/listingRetention.js";
import type { Internship } from "../domain/schemas.js";
import { renderCsvOutput, writeCsvOutput } from "./csv.js";
import { renderJsonOutput, writeJsonOutput } from "./json.js";

function replaceExport(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Publish current exports under the same SQLite write lock as retention. */
export async function publishCurrentListingExports(
  databasePath: string,
  directory: string,
  internships: Internship[],
): Promise<[string, string]> {
  if (!listingRetentionEnabled()) {
    return Promise.all([writeJsonOutput(directory, internships), writeCsvOutput(directory, internships)]);
  }
  mkdirSync(directory, { recursive: true });
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA busy_timeout = 30000; BEGIN IMMEDIATE");
    const isExpired = expiredListingIdLookup(database);
    const retained = internships.filter((listing) => !isExpired(listing));
    const jsonPath = join(directory, "internships.json");
    const csvPath = join(directory, "internships.csv");
    replaceExport(jsonPath, renderJsonOutput(retained));
    replaceExport(csvPath, renderCsvOutput(retained));
    database.exec("COMMIT");
    return [jsonPath, csvPath];
  } finally {
    database.close();
  }
}

/** Refresh the published export while the caller holds the SQLite write lock. */
export function refreshCurrentListingExports(database: DatabaseSync, directory: string): void {
  const jsonPath = join(directory, "internships.json");
  if (!existsSync(jsonPath)) return;
  const previous = JSON.parse(readFileSync(jsonPath, "utf8")) as Internship[];
  const isExpired = expiredListingIdLookup(database);
  const retained = previous.filter((listing) => !isExpired(listing));
  if (retained.length !== previous.length) replaceExport(jsonPath, renderJsonOutput(retained));
  // A previous attempt may have published JSON just before a CSV write failed.
  replaceExport(join(directory, "internships.csv"), renderCsvOutput(retained));
}
