import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { recordBrowserHelperApplication } from "../src/browserHelper/tracker.js";
import { resolveSettings } from "../src/config/settings.js";
import { InternshipDatabase } from "../src/database/db.js";
import { GRIND_JOB_BOARD_SOURCE_URL, type GrindJobBoardSnapshot } from "../src/integrations/grindJobBoard.js";
import { analyzed, makeInternship } from "./helpers.js";

const ashby = "https://jobs.ashbyhq.com/pebl/49d8b355-620b-4dde-be4b-5489abf4c9cf";

describe("Ashby application tracking", () => {
  it.each(["internship", "grind"] as const)("matches %s application links to the detected overview URL and preserves progress on retry", async listingType => {
    const directory = mkdtempSync(join(tmpdir(), "scout-ashby-tracker-"));
    const databasePath = join(directory, "scout.db");
    try {
      const database = new InternshipDatabase(databasePath);
      try {
        if (listingType === "internship") {
          const runId = database.startRun({
            sources: ["https://example.test/jobs"],
            settings: resolveSettings({ databasePath, outputDirectory: directory }),
            filters: { categories: [], newOnly: false, minScore: 60 },
          });
          database.persistReadyJobs(runId, [analyzed(makeInternship({
            id: "pebl-intern", company: "Pebl", title: "Software Engineering Intern",
            applicationUrl: ashby + "/application?utm_source=scout",
            postingUrl: ashby + "/application", jobId: "49d8b355-620b-4dde-be4b-5489abf4c9cf",
          }))]);
        }
      } finally { database.close(); }
      const readBoard = (): Promise<GrindJobBoardSnapshot> => Promise.resolve({
        sourceUrl: GRIND_JOB_BOARD_SOURCE_URL, status: "ready",
        jobs: listingType === "grind" ? [{
          id: "pebl-intern", company: "Pebl", title: "Software Engineering Intern", location: "Remote",
          link: ashby + "/application?utm_source=scout", firstSeen: "2026-10-13T00:00:00.000Z",
          jobId: "49d8b355-620b-4dde-be4b-5489abf4c9cf",
        }] : [],
        jobCount: 1, freshCount: 1, companyCount: 1, companiesSynced: 1, companiesRefreshed: 1,
        lastAttemptAt: null, lastSuccessfulSyncAt: null, cacheTtlMinutes: 5, attempts: 1,
        retrievalUrl: GRIND_JOB_BOARD_SOURCE_URL, failures: [],
      });
      const submission = { company: "pebl", title: "DOM role", applicationUrl: ashby, confirmedSubmitted: true as const };
      const listingKey = `${listingType}:pebl-intern`;
      expect(await recordBrowserHelperApplication(databasePath, "owner", submission, readBoard)).toEqual({ listingKey, alreadyLogged: false });
      const inspection = new DatabaseSync(databasePath);
      try {
        const original = inspection.prepare("SELECT * FROM user_listing_actions WHERE user_id = ? AND listing_key = ?").get("owner", listingKey)!;
        expect(original).toMatchObject({ action: "applied", company: "Pebl", title: "Software Engineering Intern" });
        inspection.prepare("UPDATE user_listing_actions SET application_stage = 'interview' WHERE user_id = ? AND listing_key = ?").run("owner", listingKey);
        expect(await recordBrowserHelperApplication(databasePath, "owner", { ...submission, applicationUrl: ashby + "/application?utm_source=retry" }, readBoard))
          .toEqual({ listingKey, alreadyLogged: true });
        expect(inspection.prepare("SELECT application_stage, created_at FROM user_listing_actions WHERE user_id = ? AND listing_key = ?").get("owner", listingKey))
          .toMatchObject({ application_stage: "interview", created_at: original.created_at });
        expect(inspection.prepare("SELECT COUNT(*) AS count FROM user_listing_actions WHERE user_id = ?").get("owner")).toMatchObject({ count: 1 });
      } finally { inspection.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
