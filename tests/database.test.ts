import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveSettings } from "../src/config/settings.js";
import {
  compileListingActionMatcher,
  internshipListingActionIdentities,
  listingActionIdentityMatches,
  readListingActionIdentities,
  readListingActionMatcherCooperatively,
} from "../src/database/actions.js";
import { InternshipDatabase } from "../src/database/db.js";
import { maintainListingStorage } from "../src/database/listingMaintenance.js";
import { internshipQuality } from "../src/deduplication/deduplicate.js";
import type { Internship } from "../src/domain/schemas.js";
import type { CrawlResult, ScoutRunOptions } from "../src/domain/types.js";
import { publishCurrentListingExports } from "../src/output/currentListingExports.js";
import { extractQualificationDetails } from "../src/parsing/qualifications.js";
import { analyzed, makeCmpaInternship, makeInternship, makeManulifeInternship } from "./helpers.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function crawl(job = makeInternship()): CrawlResult {
  return {
    sourcesRequested: 1,
    sourcesCompleted: 1,
    sourcesSuccessful: 1,
    sourcesPartiallyCompleted: 0,
    sourcesFailed: 0,
    pagesVisited: 2,
    potentialPostingsInspected: 1,
    jobs: [analyzed(job)],
    failures: [],
    closedPages: [],
    completedSourceUrls: ["https://example.com/careers"],
    sourceResults: [{
      sourceUrl: "https://example.com/careers",
      durationMs: 1_250,
      pagesVisited: 2,
      potentialPostingsInspected: 1,
      jobs: [analyzed(job)],
      failures: [],
      closedPages: [],
      completed: true,
      coverageComplete: true,
    }],
  };
}

function crawlJobs(jobs: Internship[]): CrawlResult {
  const first = jobs[0];
  if (!first) throw new Error("crawlJobs requires at least one job");
  const analyzedJobs = jobs.map(analyzed);
  const result = crawl(first);
  return {
    ...result,
    jobs: analyzedJobs,
    sourceResults: result.sourceResults.map((source) => ({ ...source, jobs: analyzedJobs })),
  };
}

describe("SQLite lifecycle", () => {
  it("cleans listings older than seven days from storage and exports while preserving applied roles", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-retention-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: directory, edition: "personal" });
    const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
    const firstSeen = new Date("2027-01-01T12:00:00.000Z");
    const cutoff = new Date("2027-01-08T12:00:00.000Z");
    const old = "2027-01-01T11:59:59.999Z";
    const makeJob = (number: number, discoveredAt = old): Internship => {
      const postingUrl = `https://boards.greenhouse.io/northstar/jobs/${number}`;
      return makeInternship({ id: `job-${number}`, jobId: String(number), postingUrl, applicationUrl: `${postingUrl}/apply`,
        discoveredAt, lastVerifiedAt: discoveredAt, employerPostingDate: "2027-01-01" });
    };
    const expired = makeJob(100);
    const applied = makeJob(101);
    const aliasOfApplied = makeJob(102);
    const recent = makeJob(103, "2027-01-01T12:00:00.001Z");
    const skipped = makeJob(104);
    const exactlySevenDays = makeJob(106, firstSeen.toISOString());
    const database = new InternshipDatabase(settings.databasePath);
    const check = new DatabaseSync(settings.databasePath);
    vi.stubEnv("SCOUT_EXPIRE_UNAPPLIED_LISTINGS", "1");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(firstSeen);
      const initial = database.persistRun(database.startRun(options),
        crawlJobs([expired, applied, aliasOfApplied, recent, skipped, exactlySevenDays]), 2);
      const [jsonPath, csvPath] = await publishCurrentListingExports(settings.databasePath, directory, initial.internships);
      check.prepare(`INSERT INTO user_listing_actions (user_id, listing_key, listing_type, listing_id, action,
        company, normalized_company, title, application_status, application_stage, created_at)
        VALUES (?, ?, 'internship', ?, 'applied', ?, ?, ?, 'rejected', 'rejected', ?)`).run(
        "owner", `internship:${applied.id}`, applied.id, applied.company, "northstar labs", applied.title, firstSeen.toISOString(),
      );
      database.recordListingAction("grind", "cross-source", "applied", aliasOfApplied.company, aliasOfApplied.title, {
        applicationUrl: aliasOfApplied.applicationUrl,
      });
      check.exec("UPDATE listing_actions SET created_at = '2026-09-01T00:00:00.000Z'");
      database.recordListingAction("internship", skipped.id, "cant_fit", skipped.company, skipped.title);
      const appliedBefore = check.prepare("SELECT * FROM user_listing_actions").all();

      vi.setSystemTime(cutoff);
      const nextRunAt = Date.parse("2027-01-09T12:00:00.000Z");
      expect(maintainListingStorage(settings.databasePath, directory, Date.now())).toEqual({ deleted: 2, nextRunAt });
      expect(maintainListingStorage(settings.databasePath, directory, Date.now() + 60_000)).toEqual({ nextRunAt });
      expect(check.prepare("SELECT internship_id FROM run_internships WHERE internship_id IN (?, ?)")
        .all(expired.id, skipped.id)).toEqual([]);
      expect(check.prepare("SELECT internship_id FROM listing_sightings WHERE internship_id IN (?, ?)")
        .all(expired.id, skipped.id)).toEqual([]);
      expect((JSON.parse(readFileSync(jsonPath, "utf8")) as Internship[]).map(({ id }) => id).sort())
        .toEqual([applied.id, aliasOfApplied.id, recent.id, exactlySevenDays.id]);
      expect(readFileSync(csvPath, "utf8")).not.toContain(`${expired.id},`);
      expect(readFileSync(csvPath, "utf8")).not.toContain(`${skipped.id},`);
      expect(readFileSync(csvPath, "utf8")).toContain(`${applied.id},`);
      await publishCurrentListingExports(settings.databasePath, directory, initial.internships);
      expect(readFileSync(jsonPath, "utf8")).not.toContain(`"id": "${expired.id}"`);

      const rediscovered = { ...expired, id: "copy-of-expired", discoveredAt: cutoff.toISOString(), lastVerifiedAt: cutoff.toISOString() };
      const runId = database.startRun(options);
      database.persistReadyJobs(runId, [analyzed(rediscovered), analyzed(makeJob(105))]);
      expect(check.prepare("SELECT id FROM internships WHERE id IN ('copy-of-expired', 'job-105')").all()).toEqual([]);
      database.persistRun(runId, crawl(rediscovered), 2);
      expect(check.prepare("SELECT id FROM internships ORDER BY id").all()).toEqual([
        { id: applied.id }, { id: aliasOfApplied.id }, { id: recent.id }, { id: exactlySevenDays.id },
      ]);
      expect(check.prepare("SELECT * FROM user_listing_actions").all()).toEqual(appliedBefore);
      expect(database.getAppliedRoleCount()).toBe(1);
      expect(maintainListingStorage(settings.databasePath, directory, nextRunAt)).toMatchObject({ deleted: 2 });
      expect(check.prepare("SELECT id FROM internships ORDER BY id").all()).toEqual([{ id: applied.id }, { id: aliasOfApplied.id }]);

      vi.setSystemTime(new Date("2027-02-02T12:00:00.000Z"));
      const repost = { ...rediscovered, employerPostingDate: "2027-02-02", lastVerifiedAt: new Date().toISOString() };
      const result = database.persistRun(database.startRun(options), crawl(repost), 2);
      expect(result.internships.filter(({ lifecycleStatus }) => lifecycleStatus === "NEW")).toEqual([
        expect.objectContaining({ id: rediscovered.id, discoveredAt: repost.lastVerifiedAt }),
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      check.close();
      database.close();
    }
  });

  it("freezes source ages and preserves the original publication date on a later recrawl", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-publication-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: directory });
    const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
    const database = new InternshipDatabase(settings.databasePath);
    const first = makeInternship({ postingDate: "1d", discoveredAt: "2026-10-10T12:00:00Z", lastVerifiedAt: "2026-10-10T12:00:00Z" });
    try {
      const initial = database.persistRun(database.startRun(options), crawl(first), 2);
      expect(initial.internships[0]?.postingDate).toBe("2026-10-09");
      const later = { ...first, postingDate: "today", discoveredAt: "2026-10-20T12:00:00Z", lastVerifiedAt: "2026-10-20T12:00:00Z" };
      const refreshed = database.persistRun(database.startRun(options), crawl(later), 2);
      expect(refreshed.internships).toHaveLength(1);
      expect(refreshed.internships[0]?.postingDate).toBe("2026-10-09");
      expect(refreshed.internships[0]?.discoveredAt).toBe(first.discoveredAt);
    } finally { database.close(); }
  });

  it("re-keys tagged go.vansh.nyc rows so the untagged copy reuses the stored listing", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-vansh-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const taggedUrl = "https://go.vansh.nyc/1Ra?s=z";
    const vansh = "https://github.com/vanshb03/Summer2027-Internships";
    const tagged = makeInternship({ id: "vansh-tagged", jobId: null, applicationUrl: taggedUrl, postingUrl: taggedUrl, sourceUrl: vansh, sources: [vansh] });
    const initial = new InternshipDatabase(settings.databasePath);
    initial.persistRun(initial.startRun(options), crawl(tagged), 2);
    initial.recordListingAction("internship", tagged.id, "applied", tagged.company, tagged.title);
    initial.close();
    // A row written before the tag was ignored kept it in every canonical column.
    const legacy = new DatabaseSync(settings.databasePath);
    legacy.prepare("UPDATE internships SET canonical_url = ?, canonical_application_url = ?, canonical_posting_url = ? WHERE id = ?")
      .run(taggedUrl, taggedUrl, taggedUrl, tagged.id);
    legacy.close();

    const database = new InternshipDatabase(settings.databasePath);
    try {
      const check = new DatabaseSync(settings.databasePath, { readOnly: true });
      expect(check.prepare("SELECT canonical_url, canonical_application_url, canonical_posting_url FROM internships WHERE id = ?").get(tagged.id))
        .toEqual({ canonical_url: "https://go.vansh.nyc/1Ra", canonical_application_url: "https://go.vansh.nyc/1Ra", canonical_posting_url: "https://go.vansh.nyc/1Ra" });
      check.close();
      const surya = "https://github.com/SuryaHarikrishnan/2027-internship-tracker";
      const untagged = makeInternship({
        id: "vansh-untagged", jobId: null, applicationUrl: "https://go.vansh.nyc/1Ra", postingUrl: "https://go.vansh.nyc/1Ra",
        sourceUrl: surya, sources: [surya], lastVerifiedAt: "2027-01-02T00:00:00.000Z",
      });
      const result = database.persistRun(database.startRun(options), crawl(untagged), 2);
      expect(result.counts.NEW).toBe(0);
      expect(result.internships).toHaveLength(1);
      expect(result.internships[0]).toMatchObject({ id: tagged.id });
      expect(result.internships[0]?.sources).toEqual(expect.arrayContaining([vansh, surya]));
      expect(database.getListingActions()).toHaveLength(1);
    } finally { database.close(); }
  });

  it("refreshes legacy Workday identities and reuses the original listing across later crawls", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-workday-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const first = makeManulifeInternship();
    const initial = new InternshipDatabase(settings.databasePath);
    initial.persistRun(initial.startRun(options), crawl(first), 2);
    initial.recordListingAction("internship", first.id, "applied", first.company, first.title);
    initial.close();
    const legacy = new DatabaseSync(settings.databasePath);
    legacy.prepare("UPDATE internships SET provider_identity = 'provider-job:manulife|job_old_radar_id' WHERE id = ?").run(first.id);
    legacy.close();
    const copy = makeManulifeInternship({
      id: "manulife-new-source-id", company: "Manulife Financial", title: "Software Engineer Intern", jobId: "job_1ce073612c554f73",
      applicationUrl: "https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs/job/Waterloo-Ontario/Summer-Intern-2027---Software-Engineering_JR26081686-1",
      postingUrl: "https://earlycareerradar.com/jobs/job_1ce073612c554f73",
      sourceUrl: "https://tracker.example/internships", sources: ["https://tracker.example/internships"],
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const database = new InternshipDatabase(settings.databasePath);
    const result = database.persistRun(database.startRun(options), crawl(copy), 2);
    expect(result.counts.NEW).toBe(0);
    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]).toMatchObject({ id: first.id, discoveredAt: first.discoveredAt });
    expect(result.internships[0]?.sources).toEqual(expect.arrayContaining([...first.sources, ...copy.sources]));
    expect(database.getListingActions()).toHaveLength(1);
    const check = new DatabaseSync(settings.databasePath, { readOnly: true });
    expect(check.prepare("SELECT provider_identity FROM internships WHERE id = ?").get(first.id))
      .toEqual({ provider_identity: "workday-job:manulife|jr26081686" });
    expect(compileListingActionMatcher(readListingActionIdentities(check)).matches(copy)).toBe(true);
    check.close();
    const different = makeManulifeInternship({
      id: "manulife-different", jobId: first.jobId,
      applicationUrl: first.applicationUrl.replace("JR26081686", "JR26081684"),
      postingUrl: "https://jobright.ai/jobs/info/other-source-copy",
    });
    const later = database.persistRun(database.startRun(options), crawl(different), 2);
    expect(later.counts.NEW).toBe(1);
    const retained = new DatabaseSync(settings.databasePath, { readOnly: true });
    expect(retained.prepare("SELECT id FROM internships ORDER BY id").all())
      .toEqual([{ id: different.id }, { id: first.id }]);
    retained.close();
    database.close();
  });

  it("serializes concurrent constructor migrations and remains idempotent", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-constructors-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "concurrent.db");
    const childSource = `
      import { InternshipDatabase } from "./src/database/db.ts";
      const database = new InternshipDatabase(${JSON.stringify(databasePath)});
      database.close();
    `;
    const runChild = (): Promise<{ status: number | null; error: string }> => new Promise((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", childSource], {
        cwd: process.cwd(),
        stdio: ["ignore", "ignore", "pipe"],
      });
      let error = "";
      child.stderr.on("data", (chunk: Buffer) => { error += chunk.toString("utf8"); });
      child.on("close", (status) => resolve({ status, error }));
      child.on("error", (spawnError) => resolve({ status: null, error: spawnError.message }));
    });
    const results = await Promise.all(Array.from({ length: 4 }, runChild));
    expect(results.map((result) => result.status), results.map((result) => result.error).join("\n")).toEqual([0, 0, 0, 0]);

    const reopened = new InternshipDatabase(databasePath);
    reopened.close();
    const check = new DatabaseSync(databasePath);
    expect(check.prepare("SELECT name FROM sqlite_master WHERE name IN ('crawl_runs', 'listing_actions', 'listing_action_identities') ORDER BY name").all()).toHaveLength(3);
    check.close();
  });

  it("records actions against the deployed user-scoped action schema", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-legacy-actions-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "legacy-actions.db");

    const bootstrap = new InternshipDatabase(databasePath);
    bootstrap.close();

    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      DROP TABLE listing_action_identities;
      DROP TABLE listing_actions;
      CREATE TABLE listing_actions (
        user_id TEXT NOT NULL DEFAULT '__legacy__',
        listing_key TEXT NOT NULL,
        listing_type TEXT NOT NULL CHECK (listing_type IN ('internship', 'grind')),
        listing_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('applied', 'cant_fit')),
        application_status TEXT NOT NULL DEFAULT 'pending' CHECK (application_status IN ('pending', 'accepted', 'rejected')),
        application_stage TEXT NOT NULL DEFAULT 'applied' CHECK (application_stage IN ('applied', 'oa', 'recruiter', 'interview', 'final', 'offer', 'rejected')),
        company TEXT NOT NULL,
        normalized_company TEXT NOT NULL,
        title TEXT NOT NULL,
        application_url TEXT,
        posting_url TEXT,
        job_id TEXT,
        location TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, listing_key)
      );
      CREATE TABLE listing_action_identities (
        user_id TEXT NOT NULL DEFAULT '__legacy__',
        listing_key TEXT NOT NULL,
        identity_key TEXT NOT NULL,
        direct_job_ids_json TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (user_id, listing_key, identity_key)
      );
    `);
    legacy.close();

    const database = new InternshipDatabase(databasePath);
    const action = database.recordListingAction(
      "internship",
      "legacy-role",
      "applied",
      "Legacy Labs",
      "Software Engineering Intern",
    );
    database.close();

    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(action.listingKey).toBe("internship:legacy-role");
      expect(check.prepare("SELECT user_id, listing_key, action FROM listing_actions").all()).toEqual([{
        user_id: "__legacy__",
        listing_key: "internship:legacy-role",
        action: "applied",
      }]);
    } finally {
      check.close();
    }
  });

  it("cooperatively matches every action row when legacy user keys repeat", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-cooperative-actions-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "cooperative-actions.db");
    const firstRole = makeInternship({
      id: "legacy-first-role",
      company: "First Legacy Labs",
      applicationUrl: "https://boards.greenhouse.io/firstlegacy/jobs/100/apply",
      postingUrl: "https://boards.greenhouse.io/firstlegacy/jobs/100",
      jobId: "REQ-100",
    });
    const secondRole = makeInternship({
      id: "legacy-second-role",
      company: "Second Legacy Labs",
      applicationUrl: "https://boards.greenhouse.io/secondlegacy/jobs/200/apply",
      postingUrl: "https://boards.greenhouse.io/secondlegacy/jobs/200",
      jobId: "REQ-200",
    });
    const bootstrap = new InternshipDatabase(databasePath);
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings: resolveSettings({ databasePath, outputDirectory: join(directory, "output") }),
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    bootstrap.persistRun(bootstrap.startRun(options), crawlJobs([firstRole, secondRole]), 1);
    bootstrap.close();

    const database = new DatabaseSync(databasePath);
    try {
      database.exec(`
        DROP TABLE listing_action_identities;
        DROP TABLE listing_actions;
        CREATE TABLE listing_actions (
          user_id TEXT NOT NULL DEFAULT '__legacy__',
          listing_key TEXT NOT NULL,
          listing_type TEXT NOT NULL,
          listing_id TEXT NOT NULL,
          action TEXT NOT NULL,
          application_status TEXT NOT NULL DEFAULT 'pending',
          application_stage TEXT NOT NULL DEFAULT 'applied',
          company TEXT NOT NULL,
          normalized_company TEXT NOT NULL,
          title TEXT NOT NULL,
          application_url TEXT,
          posting_url TEXT,
          job_id TEXT,
          location TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (user_id, listing_key)
        );
        CREATE TABLE listing_action_identities (
          user_id TEXT NOT NULL DEFAULT '__legacy__',
          listing_key TEXT NOT NULL,
          identity_key TEXT NOT NULL,
          direct_job_ids_json TEXT NOT NULL DEFAULT '[]',
          PRIMARY KEY (user_id, listing_key, identity_key)
        );
      `);
      const insertAction = database.prepare(`
        INSERT INTO listing_actions (
          user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at
        ) VALUES (@userId, 'internship:shared-legacy-key', 'internship', @listingId,
                  'cant_fit', @company, @normalizedCompany, @title, @createdAt)
      `);
      for (const [userId, internship] of [["user-a", firstRole], ["user-b", secondRole]] as const) {
        insertAction.run({
          userId,
          createdAt: new Date().toISOString(),
          listingId: internship.id,
          company: internship.company,
          normalizedCompany: internship.company.toLocaleLowerCase(),
          title: internship.title,
        });
      }

      const persistedOnlyRole = makeInternship({
        id: "persisted-only-role",
        company: "Persisted Only Labs",
        jobId: "REQ-300",
        applicationUrl: "https://boards.greenhouse.io/persistedonly/jobs/300/apply",
        postingUrl: "https://boards.greenhouse.io/persistedonly/jobs/300",
      });
      const persistedRoleIdentity = internshipListingActionIdentities(persistedOnlyRole)
        .find(({ identityKey }) => identityKey.startsWith("role:"));
      if (!persistedRoleIdentity) throw new Error("Test role did not produce a role identity");
      const insertPersistedIdentity = database.prepare(`
        INSERT INTO listing_action_identities (user_id, listing_key, identity_key, direct_job_ids_json)
        VALUES (@userId, 'internship:persisted-only', @identityKey, @directJobIds)
      `);
      insertPersistedIdentity.run({
        userId: "user-z",
        identityKey: persistedRoleIdentity.identityKey,
        directJobIds: JSON.stringify(["REQ-999"]),
      });
      insertPersistedIdentity.run({
        userId: "user-a",
        identityKey: persistedRoleIdentity.identityKey,
        directJobIds: JSON.stringify(["REQ-300"]),
      });

      const expected = compileListingActionMatcher(readListingActionIdentities(database));
      const actual = await readListingActionMatcherCooperatively(database, 1);
      expect(expected.matches(firstRole)).toBe(true);
      expect(actual.matches(firstRole)).toBe(expected.matches(firstRole));
      expect(expected.matches(secondRole)).toBe(true);
      expect(actual.matches(secondRole)).toBe(expected.matches(secondRole));
      const unrelated = makeInternship({ company: "Unrelated Legacy Labs" });
      expect(actual.matches(unrelated)).toBe(expected.matches(unrelated));
      expect(expected.matches(persistedOnlyRole)).toBe(false);
      expect(actual.matches(persistedOnlyRole)).toBe(expected.matches(persistedOnlyRole));
      await expect(readListingActionMatcherCooperatively(database, 0)).rejects.toThrow(RangeError);
    } finally {
      database.close();
    }
  });

  it("does not allow overlapping crawl runs to share the database", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-lock-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const competingDatabase = new InternshipDatabase(settings.databasePath);

    expect(() => competingDatabase.startRun(options)).toThrow(/run .* is already running/);

    database.markRunFailed(firstRun, "test cleanup");
    competingDatabase.close();
    database.close();
  });

  it("keeps termination requests separate from the owning worker's final status", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-cancel-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const runId = database.startRun(options);
    const requestDatabase = new DatabaseSync(settings.databasePath);
    requestDatabase.prepare("UPDATE crawl_runs SET cancel_requested_at = @requestedAt WHERE id = @runId").run({
      requestedAt: new Date().toISOString(),
      runId,
    });
    requestDatabase.close();

    expect(database.isRunCancellationRequested(runId)).toBe(true);
    database.markRunCancelled(runId);
    const rowDatabase = new DatabaseSync(settings.databasePath);
    const row = rowDatabase.prepare("SELECT status, error_message FROM crawl_runs WHERE id = @runId").get({ runId }) as { status: string; error_message: string };
    rowDatabase.close();
    expect(row).toEqual({ status: "FAILED", error_message: "Terminated by user." });
    database.close();
  });

  it("keeps a long-running crawl active when its heartbeat is fresh", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-heartbeat-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const rawDatabase = new DatabaseSync(settings.databasePath);
    rawDatabase.prepare("UPDATE crawl_runs SET started_at = @startedAt WHERE id = @runId").run({
      startedAt: new Date(Date.now() - 30 * 60 * 1_000).toISOString(),
      runId: firstRun,
    });
    rawDatabase.close();
    const competingDatabase = new InternshipDatabase(settings.databasePath);

    expect(() => competingDatabase.startRun(options)).toThrow(/run .* is already running/);

    database.markRunFailed(firstRun, "test cleanup");
    competingDatabase.close();
    database.close();
  });

  it("allows a new crawl after five minutes without a heartbeat", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-stale-lease-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const staleAt = new Date(Date.now() - 21 * 60 * 1_000).toISOString();
    const rawDatabase = new DatabaseSync(settings.databasePath);
    rawDatabase.prepare("UPDATE crawl_runs SET started_at = @staleAt, heartbeat_at = @staleAt WHERE id = @runId").run({
      staleAt,
      runId: firstRun,
    });
    rawDatabase.close();
    const competingDatabase = new InternshipDatabase(settings.databasePath);
    const secondRun = competingDatabase.startRun(options);
    expect(secondRun).toBeGreaterThan(firstRun);
    competingDatabase.markRunFailed(secondRun, "test cleanup");
    competingDatabase.close();
    database.close();
  });

  it("keeps a one-minute-old heartbeat from being stolen by a second start", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-fresh-lease-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const recentAt = new Date(Date.now() - 60 * 1_000).toISOString();
    const rawDatabase = new DatabaseSync(settings.databasePath);
    rawDatabase.prepare("UPDATE crawl_runs SET heartbeat_at = @recentAt WHERE id = @runId").run({
      recentAt,
      runId: firstRun,
    });
    rawDatabase.close();
    const competingDatabase = new InternshipDatabase(settings.databasePath);
    expect(() => competingDatabase.startRun(options)).toThrow(/run .* is already running/);
    database.markRunFailed(firstRun, "test cleanup");
    competingDatabase.close();
    database.close();
  });

  it("prevents a stale process from persisting after ownership moves to a new run", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-ownership-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const rawDatabase = new DatabaseSync(settings.databasePath);
    rawDatabase.prepare(`
      UPDATE crawl_runs
      SET started_at = @startedAt, heartbeat_at = @heartbeatAt
      WHERE id = @runId
    `).run({
      startedAt: "2000-01-01T00:00:00.000Z",
      heartbeatAt: "2000-01-01T00:00:00.000Z",
      runId: firstRun,
    });
    rawDatabase.close();
    const competingDatabase = new InternshipDatabase(settings.databasePath);
    const secondRun = competingDatabase.startRun(options);

    expect(() => database.persistRun(firstRun, crawl(), 2)).toThrow(/no longer running|another crawl owns/);

    competingDatabase.markRunFailed(secondRun, "test cleanup");
    competingDatabase.close();
    database.close();
  });

  it("closes a stored aggregator URL even when the verification URL omits tracking parameters", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-closure-url-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const tracked = makeInternship({
      applicationUrl: "https://jobright.ai/jobs/info/abc123?visit=related-role",
      postingUrl: "https://jobright.ai/jobs/info/abc123?visit=related-role",
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(tracked), 2);

    const secondRun = database.startRun(options);
    const closure = crawl(tracked);
    closure.jobs = [];
    closure.closedPages = [{
      url: "https://jobright.ai/jobs/info/abc123",
      reason: "Aggregator marks job expired",
      statusCode: 200,
    }];
    const result = database.persistRun(secondRun, closure, 2);
    expect(result.counts.REMOVED_OR_CLOSED).toBe(1);
    expect(result.internships[0]?.availabilityStatus).toBe("closed");
    database.close();
  });

  it("does not close a listing when the same crawl rediscovers it", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-rediscovered-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const tracked = makeInternship();
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(tracked), 2);

    const secondRun = database.startRun(options);
    const rediscovered = crawl(tracked);
    rediscovered.closedPages = [{ url: tracked.postingUrl, reason: "Conflicting stale page signal", statusCode: 404 }];
    const result = database.persistRun(secondRun, rediscovered, 2);

    expect(result.internships[0]?.availabilityStatus).toBe("open");
    expect(result.counts.REMOVED_OR_CLOSED).toBe(0);
    database.close();
  });

  it("classifies repeat discoveries, updates, and explicit closure without deleting history", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);

    const firstRun = database.startRun(options);
    const firstCrawl = crawl();
    firstCrawl.failures.push({
      sourceUrl: "https://example.com/careers",
      url: "https://example.com/careers/broken",
      errorType: "navigation_error",
      message: "Fixture timeout",
      statusCode: null,
      retryCount: 2,
      occurredAt: "2027-01-01T00:00:00.000Z",
    });
    expect(database.persistRun(firstRun, firstCrawl, 2).counts.NEW).toBe(1);

    const secondRun = database.startRun(options);
    const repeated = makeInternship({ lastVerifiedAt: "2027-01-02T00:00:00.000Z" });
    expect(database.persistRun(secondRun, crawl(repeated), 2).counts.UNCHANGED).toBe(1);

    const thirdRun = database.startRun(options);
    const changed = makeInternship({
      description: "Develop, test, and maintain TypeScript and Python APIs for production distributed systems.",
      lastVerifiedAt: "2027-01-03T00:00:00.000Z",
    });
    expect(database.persistRun(thirdRun, crawl(changed), 2).counts.UPDATED).toBe(1);

    const fourthRun = database.startRun(options);
    const closedCrawl: CrawlResult = {
      ...crawl(changed),
      jobs: [],
      closedPages: [{ url: changed.postingUrl, reason: "HTTP 404", statusCode: 404 }],
    };
    const closed = database.persistRun(fourthRun, closedCrawl, 2);
    expect(closed.counts.REMOVED_OR_CLOSED).toBe(1);
    expect(closed.internships[0]?.availabilityStatus).toBe("closed");
    database.close();
  });

  it("refreshes stored CMPA alias keys and consolidates different Dreamwork IDs on recrawl", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-cmpa-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const first = makeCmpaInternship();
    const second = makeCmpaInternship({ applicationUrl: first.applicationUrl, id: "cmpa-copy", company: "Cmpa/Acpm", jobId: "7e531699-916d-480c-b208-b824dab0c658", sources: ["https://tracker.example/internships"] });
    const initial = new InternshipDatabase(settings.databasePath);
    initial.persistRun(initial.startRun(options), crawl(first), 2);
    initial.close();

    const legacy = new DatabaseSync(settings.databasePath);
    legacy.prepare("UPDATE internships SET normalized_company = 'carrieres cmpa acpm' WHERE id = @id").run({ id: first.id });
    legacy.close();

    const database = new InternshipDatabase(settings.databasePath);
    const result = database.persistRun(database.startRun(options), crawl(second), 2);
    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.id).toBe(first.id);
    expect(result.internships[0]?.sources).toEqual(expect.arrayContaining([...first.sources, ...second.sources]));
    database.close();
  });

  it("consolidates persisted provider URL variants and preserves discovery sources", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-dedup-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const first = makeInternship({
      id: "ibm-query",
      jobId: "first-slug",
      title: "Software Developer Intern 2027",
      applicationUrl: "https://careers.ibm.com/job/123?jobId=128497",
      postingUrl: "https://careers.ibm.com/job/123?jobId=128497",
      sources: ["https://example.com/careers"],
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(first), 2);

    const second = makeInternship({
      id: "ibm-path",
      jobId: "second-slug",
      title: "Software Development Internship",
      applicationUrl: "https://careers.ibm.com/job/toronto/software-developer-intern-2027/128497",
      postingUrl: "https://careers.ibm.com/job/toronto/software-developer-intern-2027/128497",
      sources: ["https://github.com/example/list"],
      sourceUrl: "https://github.com/example/list",
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(second), 2);
    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.id).toBe("ibm-query");
    expect(result.internships[0]?.sources).toEqual(expect.arrayContaining([
      "https://example.com/careers",
      "https://github.com/example/list",
    ]));
    database.close();
  });

  it("retains an official ATS destination when a later aggregator copy is merged", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-quality-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const official = makeInternship({
      id: "official-cambium",
      company: "Cambium Assessment",
      title: "Machine Learning Intern",
      applicationUrl: "https://cambiumlearning.wd1.myworkdayjobs.com/camb/job/Remote/Machine-Learning-Intern_REQ-4561",
      postingUrl: "https://www.applybolt.app/job/machine-learning-intern-at-cambium",
      sources: ["https://www.applybolt.app/jobs/internships"],
      sourceUrl: "https://www.applybolt.app/jobs/internships",
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(official), 2);

    const aggregator = makeInternship({
      id: "aggregator-cambium",
      company: "Cambium Assessment",
      title: "Machine Learning Intern",
      applicationUrl: "https://jobright.ai/jobs/info/123456",
      postingUrl: "https://jobright.ai/jobs/info/123456",
      sources: ["https://www.intern-list.com/"],
      sourceUrl: "https://www.intern-list.com/",
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    aggregator.applicationUrl = official.applicationUrl;
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(aggregator), 2);
    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.applicationUrl).toBe(official.applicationUrl);
    expect(result.internships[0]?.sources).toEqual(expect.arrayContaining([
      "https://www.applybolt.app/jobs/internships",
      "https://www.intern-list.com/",
    ]));
    database.close();
  });

  it("does not merge a specific posting into a generic company page", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-company-page-refresh-"));
    temporaryDirectories.push(directory);
    const sourceUrl = "https://github.com/dreamworkhq/Tech-Internships-2027";
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: [sourceUrl],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const companyPage = "https://www.dreamworkhq.com/c/southstatebank.com";
    const shared = makeInternship({
      id: "southstate-houston",
      company: "Southstatebank",
      title: "Summer 2027 Commercial Banking Intern Houston, TX",
      location: ["Houston, TX", "Richmond James Center", "Atlanta Midtown"],
      normalizedLocations: [{
        raw: "Houston, TX",
        country: "United States",
        provinceState: "Texas",
        city: "Houston",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: companyPage,
      postingUrl: companyPage,
      sourceUrl,
      sources: [sourceUrl],
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(shared), 2);

    const specificUrl = "https://www.dreamworkhq.com/job/613e0503-9132-4309-8b0e-aa660d1e7bf7";
    const specific = makeInternship({
      id: "southstate-houston-specific",
      company: shared.company,
      title: shared.title,
      location: ["Houston, TX"],
      normalizedLocations: [{
        raw: "Houston, TX",
        country: "United States",
        provinceState: "Texas",
        city: "Houston",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: specificUrl,
      postingUrl: specificUrl,
      sourceUrl,
      sources: [sourceUrl],
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(specific), 2);

    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.id).not.toBe(shared.id);
    expect(result.internships[0]?.applicationUrl).toBe(specificUrl);
    expect(result.internships[0]?.postingUrl).toBe(specificUrl);
    expect(result.internships[0]?.location).toEqual(["Houston, TX"]);
    database.close();
  });

  it("replaces stale extracted fields when the same posting is reprocessed", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-refresh-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const stale = makeInternship({
      requiredQualifications: ["Experience with Python.", "Equal opportunity boilerplate."],
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(stale), 2);
    const corrected = makeInternship({
      requiredQualifications: ["Experience with Python."],
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(corrected), 2);
    expect(result.internships[0]?.requiredQualifications).toEqual(["Experience with Python."]);
    database.close();
  });

  it("refreshes sponsorship policy from a newer listing when older duplicate data is merged", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-sponsorship-refresh-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstPostingUrl = "https://example.com/jobs/role-original?jobId=REQ-100";
    const priorDetails = makeInternship().qualificationDetails;
    const prior = makeInternship({
      jobId: "REQ-100",
      postingUrl: firstPostingUrl,
      applicationUrl: firstPostingUrl,
      description: "Develop production software using Python and TypeScript. The employer states that sponsorship is available to eligible candidates.",
      sponsorshipInformation: "Employer sponsorship is available.",
      qualificationDetails: { ...priorDetails, sponsorship: "available" },
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(prior), 2);

    const updatedDescription = "Develop production software using Python and TypeScript. No visa sponsorship is available for this role. Applicants must be enrolled in a Computer Science degree program.";
    const refreshedUrl = "https://example.com/jobs/role-refreshed?jobId=REQ-100";
    const refreshed = makeInternship({
      jobId: "REQ-100",
      postingUrl: refreshedUrl,
      applicationUrl: refreshedUrl,
      description: updatedDescription,
      sponsorshipInformation: "No visa sponsorship is available for this role.",
      qualificationDetails: {
        ...extractQualificationDetails(updatedDescription),
        applicationUrl: refreshedUrl,
        sponsorship: "unavailable",
      },
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(refreshed), 2);

    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.qualificationDetails.sponsorship).toBe("unavailable");
    expect(result.internships[0]?.sponsorshipInformation).toContain("No visa sponsorship is available");
    expect(result.internships[0]?.lifecycleStatus).toBe("UPDATED");
    database.close();
  });

  it("keeps direct sponsorship evidence over a newer sparse aggregator duplicate", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-sponsorship-aggregator-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const directUrl = "https://boards.greenhouse.io/northstar/jobs/100";
    const direct = makeInternship({
      jobId: "REQ-100",
      postingUrl: directUrl,
      applicationUrl: directUrl,
      description: "Develop production software using Python and TypeScript. Visa sponsorship is available for this position.",
      sponsorshipInformation: "Visa sponsorship is available for this position.",
      qualificationDetails: { ...makeInternship().qualificationDetails, sponsorship: "available" },
      lastVerifiedAt: "2027-01-01T00:00:00.000Z",
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(direct), 2);

    const aggregatorUrl = "https://jobright.ai/jobs/info/role-100";
    const sparseAggregator = makeInternship({
      id: "aggregator-copy",
      jobId: "REQ-100",
      postingUrl: aggregatorUrl,
      applicationUrl: directUrl,
      sourceUrl: aggregatorUrl,
      sources: [aggregatorUrl],
      description: "Software engineering internship for students.",
      requiredQualifications: Array.from({ length: 90 }, (_, index) => `Relevant engineering qualification ${index + 1}.`),
      sponsorshipInformation: null,
      qualificationDetails: { ...makeInternship().qualificationDetails, sponsorship: "unknown" },
      lastVerifiedAt: "2027-01-03T00:00:00.000Z",
    });
    expect(sparseAggregator.description.length).toBeLessThan(100);
    expect(internshipQuality(sparseAggregator)).toBeGreaterThan(internshipQuality(direct));
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(sparseAggregator), 2);

    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.postingUrl).toBe(aggregatorUrl);
    expect(result.internships[0]?.description).toContain("Visa sponsorship is available");
    expect(result.internships[0]?.qualificationDetails.sponsorship).toBe("available");
    expect(result.internships[0]?.sponsorshipInformation).toContain("Visa sponsorship is available");
    database.close();
  });

  it("treats an original company page as authoritative over its aggregator copy", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-original-refresh-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const applicationUrl = "https://company.example/jobs/100";
    const aggregator = makeInternship({
      applicationUrl,
      postingUrl: "https://jobright.ai/jobs/info/aggregated-100",
      description: "Aggregator summary with enough software internship detail to be accepted.",
      requiredQualifications: ["Aggregator-combined requirement."],
    });
    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawl(aggregator), 2);
    const original = makeInternship({
      applicationUrl,
      postingUrl: applicationUrl,
      description: "Original employer description for production TypeScript software engineering work.",
      requiredQualifications: ["Pursuing Computer Science."],
      lastVerifiedAt: "2027-01-02T00:00:00.000Z",
    });
    const secondRun = database.startRun(options);
    const result = database.persistRun(secondRun, crawl(original), 2);
    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.postingUrl).toBe(applicationUrl);
    expect(result.internships[0]?.description).toBe(original.description);
    expect(result.internships[0]?.requiredQualifications).toEqual(["Pursuing Computer Science."]);
    database.close();
  });

  it("persists decisions per listing without removing handled roles from future raw runs", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-actions-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const appliedNorthstar = makeInternship({
      id: "northstar-applied",
      jobId: "REQ-100",
      title: "Software Engineering Intern",
    });
    const otherNorthstar = makeInternship({
      id: "northstar-other",
      jobId: "REQ-101",
      title: "Backend Engineering Intern",
      applicationUrl: "https://boards.greenhouse.io/northstar/jobs/101/apply",
      postingUrl: "https://boards.greenhouse.io/northstar/jobs/101",
    });
    const appliedAcme = makeInternship({
      id: "acme-applied",
      jobId: "REQ-200",
      company: appliedNorthstar.company,
      applicationUrl: "https://boards.greenhouse.io/acme/jobs/200/apply",
      postingUrl: "https://boards.greenhouse.io/acme/jobs/200",
    });

    const firstRun = database.startRun(options);
    database.persistRun(firstRun, crawlJobs([appliedNorthstar, otherNorthstar, appliedAcme]), 2);
    database.recordListingAction("internship", appliedNorthstar.id, "applied", appliedNorthstar.company, appliedNorthstar.title);
    database.recordListingAction("internship", appliedAcme.id, "applied", appliedAcme.company, appliedAcme.title);

    const actionDatabase = new DatabaseSync(settings.databasePath, { readOnly: true });
    const actionContext = actionDatabase.prepare("SELECT application_url, posting_url, job_id, location FROM listing_actions WHERE listing_key = @listingKey")
      .get({ listingKey: `internship:${appliedNorthstar.id}` });
    actionDatabase.close();
    expect(actionContext).toEqual({
      application_url: appliedNorthstar.applicationUrl,
      posting_url: appliedNorthstar.postingUrl,
      job_id: appliedNorthstar.jobId,
      location: appliedNorthstar.location.join(" · "),
    });

    expect(database.getAppliedRoleCount()).toBe(2);
    const knownUrls = database.getKnownUrlsBySource(options.sources).get(options.sources[0] ?? "") ?? [];
    expect(knownUrls).toContain(appliedNorthstar.applicationUrl);
    expect(knownUrls).toContain(otherNorthstar.applicationUrl);
    const secondRun = database.startRun(options);
    const secondResult = database.persistRun(secondRun, crawlJobs([appliedNorthstar, otherNorthstar, appliedAcme]), 2);
    expect(secondResult.internships).toHaveLength(3);
    expect(secondResult.internships.map(({ id }) => id)).toEqual(expect.arrayContaining([
      appliedNorthstar.id,
      otherNorthstar.id,
      appliedAcme.id,
    ]));

    database.recordListingAction("internship", otherNorthstar.id, "cant_fit", otherNorthstar.company, otherNorthstar.title);
    const thirdRun = database.startRun(options);
    const thirdResult = database.persistRun(thirdRun, crawlJobs([appliedNorthstar, otherNorthstar, appliedAcme]), 2);
    expect(thirdResult.internships).toHaveLength(3);
    expect(thirdResult.internships.map(({ id }) => id)).toEqual(expect.arrayContaining([
      appliedNorthstar.id,
      otherNorthstar.id,
      appliedAcme.id,
    ]));
    expect(database.getListingActions()).toHaveLength(3);
    database.close();
  });

  it.each(["cant_fit", "applied"] as const)("retains a crawler copy after the same role was marked %s on another source", (action) => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-cross-source-action-"));
    temporaryDirectories.push(directory);
    const source = "https://tracker.example/internships";
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: [source],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    database.recordListingAction(
      "grind",
      "board-role-100",
      action,
      "Northstar Labs",
      "Software Engineering Intern",
      {
        applicationUrl: "https://boards.greenhouse.io/northstar/jobs/100",
        postingUrl: "https://boards.greenhouse.io/northstar/jobs/100",
        jobId: "REQ-100",
        location: "Toronto, ON, Canada",
      },
    );
    const crawlerCopy = makeInternship({
      id: "northstar-career-copy",
      jobId: null,
      applicationUrl: "https://northstar.example/roles/software-engineering-intern",
      postingUrl: "https://northstar.example/roles/software-engineering-intern",
      sourceUrl: source,
      sources: [source],
    });
    const result = database.persistRun(database.startRun(options), {
      ...crawl(crawlerCopy),
      completedSourceUrls: [source],
      sourceResults: crawl(crawlerCopy).sourceResults.map((sourceResult) => ({ ...sourceResult, sourceUrl: source })),
    }, 2);

    expect(result.internships).toHaveLength(1);
    expect(result.internships[0]?.id).toBe(crawlerCopy.id);
    expect(database.getKnownUrlsBySource([source]).get(source)).toContain(crawlerCopy.applicationUrl);
    database.close();
  });

  it("retains URL context as the permanent decision key when identity aliases are rebuilt", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-action-context-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const ashby = makeInternship({
      id: "ashby-original",
      jobId: null,
      company: "Ellipsis Labs",
      title: "Software Engineer Intern (Summer 2027)",
      location: ["New York, NY"],
      normalizedLocations: [{
        raw: "New York, NY",
        country: "United States",
        provinceState: "New York",
        city: "New York",
        remote: false,
        remoteScope: null,
      }],
      applicationUrl: "https://jobs.ashbyhq.com/ellipsislabs/02136b22-35b1-4b3d-8bef-567c3380a849/application",
      postingUrl: "https://jobs.ashbyhq.com/ellipsislabs/02136b22-35b1-4b3d-8bef-567c3380a849",
    });
    const database = new InternshipDatabase(settings.databasePath);
    database.persistRun(database.startRun(options), crawl(ashby), 2);
    database.recordListingAction("internship", ashby.id, "applied", ashby.company, ashby.title, {
      applicationUrl: ashby.applicationUrl,
      postingUrl: ashby.postingUrl,
      location: ashby.location.join(" · "),
    });
    const rawDatabase = new DatabaseSync(settings.databasePath);
    rawDatabase.prepare("DELETE FROM listing_action_identities").run();
    rawDatabase.prepare(`
      UPDATE listing_actions
      SET listing_key = 'internship:legacy-action', listing_id = 'legacy-action'
      WHERE listing_key = 'internship:ashby-original'
    `).run();
    const storedIdentities = readListingActionIdentities(rawDatabase);
    rawDatabase.close();

    const refreshedCopy = makeInternship({
      ...ashby,
      id: "ashby-refreshed-id",
      applicationUrl: "https://jobs.ashbyhq.com/ellipsislabs/02136b22-35b1-4b3d-8bef-567c3380a849",
      postingUrl: "https://jobs.ashbyhq.com/ellipsislabs/02136b22-35b1-4b3d-8bef-567c3380a849",
    });
    expect(listingActionIdentityMatches(refreshedCopy, storedIdentities)).toBe(true);
    database.close();
  });

  it("persists each successful source before the batch is finalized without double-counting it", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-incremental-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const firstRun = database.startRun(options);
    const batch = crawl();
    database.persistSourceResult(firstRun, {
      ...batch.sourceResults[0]!,
      status: "success",
      retrievalMethod: "test HTTP",
      attempts: 1,
      directApplicationLinks: 1,
    });
    const rawDatabase = new DatabaseSync(settings.databasePath);
    expect(rawDatabase.prepare("SELECT COUNT(*) AS count FROM internships").get()).toEqual({ count: 1 });
    expect(rawDatabase.prepare("SELECT status, retrieval_method, duration_ms FROM source_run_results WHERE run_id = @runId").get({ runId: firstRun })).toEqual({ status: "success", retrieval_method: "test HTTP", duration_ms: 1_250 });
    rawDatabase.close();

    const persisted = database.persistRun(firstRun, batch, 2);
    expect(persisted.counts.NEW).toBe(1);
    expect(persisted.internships).toHaveLength(1);
    database.close();
  });

  it("notifies read-side observers only after the completion commit is durable", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-db-commit-observer-"));
    temporaryDirectories.push(directory);
    const settings = resolveSettings({
      databasePath: join(directory, "test.db"),
      outputDirectory: join(directory, "output"),
    });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(settings.databasePath);
    const runId = database.startRun(options);
    let observed: { status: string; roleCount: number } | null = null;
    const persisted = database.persistRun(runId, crawl(), 2, () => {
      const observer = new DatabaseSync(settings.databasePath, { readOnly: true });
      try {
        observed = {
          status: (observer.prepare("SELECT status FROM crawl_runs WHERE id = @runId").get({ runId }) as { status: string }).status,
          roleCount: Number((observer.prepare("SELECT COUNT(*) AS count FROM internships").get() as { count: number | bigint }).count),
        };
      } finally {
        observer.close();
      }
    });

    expect(persisted.runId).toBe(runId);
    expect(observed).toEqual({ status: "COMPLETED", roleCount: 1 });
    database.close();
  });
});
