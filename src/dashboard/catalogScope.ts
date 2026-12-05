import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import { PRIMARY_LOCATION_SQL } from "../database/dashboardCatalog.js";
import { canadianLocationForRole } from "../dashboardTabs.js";
import { parseLocation } from "../parsing/locations.js";

export type CatalogScope = "all" | "canada";
export const catalogScope = new AsyncLocalStorage<CatalogScope>();
export const currentCatalogScope = (): CatalogScope => catalogScope.getStore() ?? "all";

/** Read the covering location index before hydrating Canadian roles. */
export function canadaCatalogRowIds(database: DatabaseSync): number[] {
  const rows = database.prepare(`SELECT rowid AS row_cursor, ${PRIMARY_LOCATION_SQL} AS location
    FROM internships WHERE availability_status = 'open'`).all() as Array<{ row_cursor: number; location: unknown }>;
  const locations = new Map<string, boolean>();
  const fallback = database.prepare("SELECT payload_json FROM internships WHERE rowid = ?");
  const rowIds = new Set(rows.filter((row) => {
    if (typeof row.location === "string") {
      const cached = locations.get(row.location);
      if (cached !== undefined) return cached;
      const location = parseLocation(row.location);
      const canadian = location.country?.toLowerCase() === "canada" || location.remoteScope === "canada";
      locations.set(row.location, canadian);
      return canadian;
    }
    try {
      const stored = fallback.get(row.row_cursor) as { payload_json: string };
      const role = JSON.parse(stored.payload_json) as Parameters<typeof canadianLocationForRole>[0];
      return canadianLocationForRole(role) !== null;
    } catch { return false; }
  }).map((row) => row.row_cursor));
  return [...rowIds].sort((a, b) => a - b);
}
