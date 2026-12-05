import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { refreshCurrentListingExports } from "../output/currentListingExports.js";
import { expireUnappliedListings } from "./listingRetention.js";

const DAILY_INTERVAL_MS = 24 * 60 * 60_000;

interface ListingMaintenanceResult {
  nextRunAt: number;
  deleted?: number;
  storageWarning?: string;
}

function nextMaintenanceAt(database: DatabaseSync): number {
  const row = database.prepare("SELECT completed_at_ms FROM listing_maintenance WHERE id = 1").get();
  return row ? Number(row.completed_at_ms) + DAILY_INTERVAL_MS : 0;
}

function inWriteTransaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function compactListingStorage(database: DatabaseSync): void {
  const free = Number(database.prepare("PRAGMA freelist_count").get()?.freelist_count);
  const pages = Number(database.prepare("PRAGMA page_count").get()?.page_count);
  const pageSize = Number(database.prepare("PRAGMA page_size").get()?.page_size);
  if (free >= pages / 20 && free * pageSize >= 16 * 1024 * 1024) database.exec("VACUUM");
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}

export function maintainListingStorage(databasePath: string, outputDirectory: string, now: number): ListingMaintenanceResult | undefined {
  if (!existsSync(databasePath)) return undefined;
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(`
      PRAGMA busy_timeout = 1000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS listing_maintenance (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        completed_at_ms INTEGER NOT NULL
      );
    `);
    const nextRunAt = nextMaintenanceAt(database);
    if (now < nextRunAt) return { nextRunAt };

    database.exec("PRAGMA secure_delete = ON");
    const deleted = inWriteTransaction(database, () => {
      if (now < nextMaintenanceAt(database)) return undefined;
      return expireUnappliedListings(database, now);
    });
    if (deleted === undefined) return { nextRunAt: nextMaintenanceAt(database) };

    // Commit the removals first. An export failure can retry against the
    // saved expiration identities, even after the listing rows are gone.
    const result = inWriteTransaction<ListingMaintenanceResult>(database, () => {
      const nextRunAt = nextMaintenanceAt(database);
      if (now < nextRunAt) return { nextRunAt, deleted };
      refreshCurrentListingExports(database, outputDirectory);
      database.prepare(`
        INSERT INTO listing_maintenance (id, completed_at_ms) VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET completed_at_ms = excluded.completed_at_ms
      `).run(now);
      return { nextRunAt: now + DAILY_INTERVAL_MS, deleted };
    });
    try {
      compactListingStorage(database);
    } catch (error) {
      result.storageWarning = error instanceof Error ? error.message : String(error);
    }
    return result;
  } finally {
    database.close();
  }
}
