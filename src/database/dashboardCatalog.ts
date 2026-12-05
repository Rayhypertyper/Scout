import type { DatabaseSync } from "node:sqlite";

// An ordinary SQLite expression index stays current for every writer, including
// legacy payload-only updates. No crawler callback or custom SQL function is needed.
export const PRIMARY_LOCATION_SQL = "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.location[0]') END";
export function ensureDashboardCatalogIndex(database: DatabaseSync): void {
  database.exec(`CREATE INDEX IF NOT EXISTS internships_dashboard_location_idx
    ON internships(availability_status, ${PRIMARY_LOCATION_SQL})`);
}
