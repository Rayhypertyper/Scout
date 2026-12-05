import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveSettings } from "../src/config/settings.js";
import { InternshipDatabase } from "../src/database/db.js";
import { LISTING_DESTINATION_CACHE_MS } from "../src/deduplication/window.js";
import type { AnalyzedJob, CrawlResult, ScoutRunOptions, SourceCrawlResult } from "../src/domain/types.js";
import { analyzed, makeInternship } from "./helpers.js";

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "crawl-persistence-"));
  directories.push(directory);
  const settings = resolveSettings({ databasePath: join(directory, "crawl.db"), outputDirectory: directory });
  const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings,
    filters: { categories: [], newOnly: false, minScore: 0 } };
  const database = new InternshipDatabase(settings.databasePath);
  const raw = new DatabaseSync(settings.databasePath);
  raw.exec(`CREATE TABLE job_writes (id TEXT);
    CREATE TRIGGER count_job_inserts AFTER INSERT ON internships BEGIN INSERT INTO job_writes VALUES (NEW.id); END;
    CREATE TRIGGER count_job_updates AFTER UPDATE ON internships BEGIN INSERT INTO job_writes VALUES (NEW.id); END;`);
  return { database, raw, options };
}

function job(index = 0): AnalyzedJob {
  const now = new Date().toISOString();
  return analyzed(makeInternship({ id: `job-${index}`, jobId: `${index}`,
    applicationUrl: `https://jobs.example.com/jobs/${index}/apply`, postingUrl: `https://jobs.example.com/jobs/${index}`,
    lastVerifiedAt: now, discoveredAt: now }));
}

function source(jobs: AnalyzedJob[]): SourceCrawlResult {
  return { sourceUrl: "https://example.com/careers", jobs, pagesVisited: 1, potentialPostingsInspected: jobs.length,
    failures: [], closedPages: [], completed: true, coverageComplete: true, status: "success" };
}

function crawl(jobs: AnalyzedJob[]): CrawlResult {
  return { sourcesRequested: 1, sourcesCompleted: 1, sourcesSuccessful: 1, sourcesPartiallyCompleted: 0, sourcesFailed: 0,
    pagesVisited: 1, potentialPostingsInspected: jobs.length, jobs, failures: [], closedPages: [],
    completedSourceUrls: ["https://example.com/careers"], sourceResults: [source(jobs)] };
}

describe("large source persistence", () => {
  it("reuses the redirect index across individual publications and does not rewrite them on settlement", () => {
    const { database, raw, options } = fixture();
    try {
      const insert = raw.prepare("INSERT INTO listing_destinations VALUES (?, ?, ?)");
      raw.exec("BEGIN");
      for (let index = 0; index < 2_000; index += 1) {
        insert.run(`https://zapply.jobs/l/d/redirect-${index}`, `https://jobs.example.com/jobs/${index}`, new Date().toISOString());
      }
      raw.exec("COMMIT");
      const runId = database.startRun(options);
      const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
      const jobs = Array.from({ length: 64 }, (_, index) => job(index));
      for (const candidate of jobs) database.persistReadyJobs(runId, [candidate]);
      database.persistSourceResult(runId, source(structuredClone(jobs)));
      const result = database.persistRun(runId, crawl(jobs), 2);
      expect(result.counts.NEW).toBe(64);
      expect(raw.prepare("SELECT COUNT(*) count FROM job_writes").get()?.count).toBe(64);
      expect(prepare.mock.calls.filter(([sql]) => sql.startsWith("SELECT source_url, destination_url FROM listing_destinations"))).toHaveLength(1);
      expect(raw.prepare("SELECT settled FROM source_run_results WHERE run_id = ?").get(runId)?.settled).toBe(1);
    } finally { raw.close(); database.close(); }
  });

  it("persists enriched inputs and changed HTTP validators after early publication", () => {
    const { database, raw, options } = fixture();
    try {
      const runId = database.startRun(options);
      const candidate = job();
      database.persistReadyJobs(runId, [candidate]);
      const enriched = { ...candidate, internship: { ...candidate.internship, salary: "$42/hour" }, cacheMetadata: { etag: "new-etag" } };
      database.persistSourceResult(runId, source([enriched]));
      expect(database.persistRun(runId, crawl([enriched]), 2).internships[0]?.salary).toBe("$42/hour");
      expect(raw.prepare("SELECT etag FROM internships").get()?.etag).toBe("new-etag");
      expect(raw.prepare("SELECT COUNT(*) count FROM job_writes").get()?.count).toBe(2);
    } finally { raw.close(); database.close(); }
  });

  it("recovers every input after an early batch rolls back", () => {
    const { database, raw, options } = fixture();
    try {
      const runId = database.startRun(options);
      const jobs = [job(), job(1)];
      raw.exec("CREATE TRIGGER reject_second BEFORE INSERT ON internships WHEN NEW.id = 'job-1' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
      expect(() => database.persistReadyJobs(runId, jobs)).toThrow("test failure");
      raw.exec("DROP TRIGGER reject_second");
      database.persistSourceResult(runId, source(jobs));
      expect(database.persistRun(runId, crawl(jobs), 2).counts.NEW).toBe(2);
      expect(raw.prepare("SELECT COUNT(*) count FROM job_writes").get()?.count).toBe(2);
    } finally { raw.close(); database.close(); }
  });

  it("observes redirects resolved by another connection and merges the original unresolved copy", () => {
    const { database, raw, options } = fixture();
    try {
      const runId = database.startRun(options);
      const candidate = job();
      const redirect = "https://zapply.jobs/l/d/opaque-original";
      candidate.internship.applicationUrl = redirect;
      candidate.internship.postingUrl = redirect;
      database.persistReadyJobs(runId, [candidate]);
      const destination = "https://jobs.example.com/jobs/resolved";
      raw.prepare("INSERT INTO listing_destinations VALUES (?, ?, ?)").run(redirect, destination, new Date().toISOString());
      database.persistReadyJobs(runId, [candidate]);
      expect(raw.prepare("SELECT application_url FROM internships").all()).toEqual([{ application_url: destination }]);
      expect(raw.prepare("SELECT COUNT(*) count FROM job_writes").get()?.count).toBe(2);
    } finally { raw.close(); database.close(); }
  });

  it("expires redirect snapshots even when no external writer changes the database", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { database, raw, options } = fixture();
    try {
      const redirect = "https://zapply.jobs/l/d/expiring";
      raw.prepare("INSERT INTO listing_destinations VALUES (?, ?, ?)")
        .run(redirect, "https://jobs.example.com/jobs/old", new Date(Date.now() - LISTING_DESTINATION_CACHE_MS + 30_000).toISOString());
      const runId = database.startRun(options);
      database.persistReadyJobs(runId, [job()]);
      vi.setSystemTime(Date.now() + 60_001);
      const next = job(1);
      next.internship.applicationUrl = redirect;
      next.internship.postingUrl = redirect;
      database.persistReadyJobs(runId, [next]);
      expect(raw.prepare("SELECT application_url FROM internships WHERE id = ?").get(next.internship.id)?.application_url).toBe(redirect);
    } finally { raw.close(); database.close(); }
  });
});
