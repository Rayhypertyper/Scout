import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

import { ensureListingActionSchema, readListingActionMatcherCooperatively } from "../src/database/actions.js";
import { makeInternship } from "./helpers.js";

it("streams account action identities without sorting the entire history for each page", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE internships (id TEXT PRIMARY KEY, payload_json TEXT)");
  ensureListingActionSchema(database);
  const insertAction = database.prepare(`INSERT INTO user_listing_actions
    (user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at)
    VALUES (?, ?, 'internship', ?, 'applied', 'Labs', 'labs', 'Software Intern', ?)`);
  const insertIdentity = database.prepare(`INSERT INTO user_listing_action_identities
    (user_id, listing_key, identity_key) VALUES (?, ?, ?)`);
  const now = new Date().toISOString();
  for (let index = 0; index < 100; index += 1) {
    for (const owner of ["owner", "another-user"]) {
      const key = `internship:${owner}-${index}`;
      insertAction.run(owner, key, `${owner}-${index}`, now);
      for (let alias = 0; alias < 12; alias += 1) {
        insertIdentity.run(owner, key, `${alias === 0 ? "listing" : `alias-${alias}`}:${key}`);
      }
    }
  }
  const prepare = vi.spyOn(database, "prepare");
  try {
    const matcher = await readListingActionMatcherCooperatively(database, 40, "owner");
    for (const index of [0, 39, 40, 99]) {
      expect(matcher.matches(makeInternship(), [], `internship:owner-${index}`)).toBe(true);
      expect(matcher.matches(makeInternship(), [], `internship:another-user-${index}`)).toBe(false);
    }
    const identityQueries = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("SELECT p.rowid AS row_id"));
    expect(identityQueries).toHaveLength(2);
    for (const sql of identityQueries) {
      const plan = database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({
        limit: 40, cutoff: now,
        ...(sql.includes("@after") ? { after: 40 } : {}),
      }) as Array<{ detail: string }>;
      expect(plan.map(({ detail }) => detail).join("\n")).not.toContain("TEMP B-TREE");
    }
  } finally {
    prepare.mockRestore();
    database.close();
  }
});
