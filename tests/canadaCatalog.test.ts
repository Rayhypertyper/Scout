import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { canadaCatalogRowIds } from "../src/dashboard/catalogScope.js";
import { ensureDashboardCatalogIndex, PRIMARY_LOCATION_SQL } from "../src/database/dashboardCatalog.js";
import { makeInternship } from "./helpers.js";

describe("indexed Canada catalog", () => {
  it("requires Canadian locations for remote roles regardless of their mode, term, or year", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE internships(payload_json TEXT, availability_status TEXT)");
    const insert = db.prepare("INSERT INTO internships VALUES (?, ?)");
    const remote = makeInternship({ location: ["Remote in USA"], normalizedLocations: [], remoteStatus: "remote", internshipTerm: "Winter" });
    for (const overrides of [{}, { internshipYear: "2026" }, { internshipTerm: "Summer" }, { remoteStatus: "hybrid" },
      { internshipYear: null, internshipTerm: null, description: "Software internship for Winter 2027." }]) {
      insert.run(JSON.stringify({ ...remote, ...overrides }), "open");
    }
    insert.run(JSON.stringify(remote), "closed");
    insert.run(JSON.stringify({ ...remote, location: ["Remote Canada"] }), "open");
    ensureDashboardCatalogIndex(db);
    try {
      expect(canadaCatalogRowIds(db)).toEqual([7]);
      db.exec("UPDATE internships SET payload_json = json_set(payload_json, '$.internshipYear', '2027') WHERE rowid = 2");
      db.exec("UPDATE internships SET payload_json = json_set(payload_json, '$.internshipTerm', 'Winter') WHERE rowid = 3");
      db.exec("UPDATE internships SET payload_json = json_set(payload_json, '$.remoteStatus', 'remote') WHERE rowid = 4");
      db.exec("UPDATE internships SET availability_status = 'closed' WHERE rowid = 1");
      expect(canadaCatalogRowIds(db)).toEqual([7]);
      db.exec("UPDATE internships SET payload_json = json_set(payload_json, '$.location[0]', 'Remote Canada') WHERE rowid = 2");
      db.exec("UPDATE internships SET availability_status = 'closed' WHERE rowid = 7");
      expect(canadaCatalogRowIds(db)).toEqual([2]);
    } finally { db.close(); }
  });

  it("uses primary locations, preserves legacy fallbacks, and tracks every SQL writer", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE internships(payload_json TEXT, availability_status TEXT)");
    const insert = db.prepare("INSERT INTO internships VALUES (?, ?)");
    const payload = (location: string[], normalizedLocations: unknown[] = []) => JSON.stringify({ location, normalizedLocations });
    insert.run(payload(["Toronto, ON"], [{ raw: "Seattle", country: "USA" }]), "open");
    insert.run(payload(["Seattle, WA, USA", "Toronto, Canada"]), "open");
    insert.run(payload([], [{ raw: "Vancouver, BC, Canada", country: "Canada" }]), "open");
    insert.run(payload(["Remote, Canada"]), "open");
    insert.run(payload(["Ottawa, Canada"]), "closed");
    insert.run("{corrupt", "open");
    ensureDashboardCatalogIndex(db);
    try {
      expect(canadaCatalogRowIds(db)).toEqual([1, 3, 4]);
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid, ${PRIMARY_LOCATION_SQL} FROM internships WHERE availability_status = 'open'`).all();
      expect(JSON.stringify(plan)).toContain("internships_dashboard_location_idx");
      // No application hook is needed for either kind of legacy update.
      db.prepare("UPDATE internships SET payload_json = ? WHERE rowid = 2").run(payload(["Montreal, Quebec"]));
      db.exec("UPDATE internships SET availability_status = 'closed' WHERE rowid = 1");
      expect(canadaCatalogRowIds(db)).toEqual([2, 3, 4]);
    } finally { db.close(); }
  });
});
