import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { INTERN_ATLAS_JOBS_URL, INTERN_ATLAS_README_URL, INTERN_ATLAS_REPOSITORY_URL, isInternAtlasSource } from "../src/config/internAtlasSource.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import { snapshotFromStructuredJson } from "../src/crawler/adapters/static.js";
import { SourceAdapterRouter } from "../src/crawler/adapters/router.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { extractInternAtlasInventory } from "../src/extractors/internAtlas.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {}, body };
}

function listing(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "1.0", id: "acme-software-engineering-intern-2027",
    company: { name: "Acme", slug: "acme" }, role: "Software Engineering Intern",
    category: "software-engineering", status: "open", season: "summer", year: 2027,
    apply_url: "https://boards.greenhouse.io/acme/jobs/123?utm_source=internatlas",
    work_mode: "hybrid", locations: [{ city: "San Francisco", state: "CA", country: "USA" }],
    compensation: { currency: "USD", hourly_min: 40, hourly_max: 55 },
    eligibility: { graduation_years: [2028, 2029], degree_levels: ["sophomore", "junior"], visa_sponsorship: "yes" },
    tech: { required_skills: ["Experience with TypeScript."], preferred_skills: ["Experience with React."], languages: ["TypeScript"] },
    dates: { posted: "2026-10-12", discovered: "2026-10-13", last_verified: "2026-10-15", deadline: "2026-12-01" },
    length_weeks: 12,
    ...overrides,
  };
}

function feed(rows: unknown[] = [listing()], count = rows.length) {
  return snapshotFromStructuredJson(response(INTERN_ATLAS_JOBS_URL, ""), { generated: "2026-10-15", count, internships: rows });
}

const aliases = [INTERN_ATLAS_REPOSITORY_URL, INTERN_ATLAS_README_URL, INTERN_ATLAS_JOBS_URL,
  `${INTERN_ATLAS_REPOSITORY_URL}/blob/main/generated/exports/internships.json`,
  "https://raw.githubusercontent.com/sonak11/internatlas/main/README.md"];

describe("InternAtlas source", () => {
  it("includes one recurring source for the repository, README and export aliases", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-internatlas-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "test.db");
    const database = new InternshipDatabase(path);
    try {
      for (const [index, url] of aliases.entries()) {
        expect(database.configureSource(`${url}?utm_source=chatgpt.com`)).toMatchObject({ url: INTERN_ATLAS_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    expect(SOURCES).toContain(INTERN_ATLAS_REPOSITORY_URL);
    expect(readConfiguredSourcesAtPath(path).filter((url) => url.includes("/sonak11/internatlas"))).toEqual([INTERN_ATLAS_REPOSITORY_URL]);
  });

  it.each(aliases)("reads only the complete JSON export for %s", async (sourceUrl) => {
    const get = vi.fn(async (url: string) => response(url, feed().text));
    const logger = new Logger("error");
    const http = { get } as unknown as HttpClient;
    const router = new SourceAdapterRouter(resolveSettings(), logger, http);
    expect(normalizeCatalogSourceUrl(sourceUrl)).toBe(INTERN_ATLAS_REPOSITORY_URL);
    expect(router.route(sourceUrl)?.name).toBe("GitHub");
    const result = await router.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([INTERN_ATLAS_JOBS_URL]);
    expect(result).toMatchObject({ inventoryComplete: true, failures: [], retrievalUrls: [INTERN_ATLAS_JOBS_URL], attempts: 1 });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
  });

  it("leaves other repositories and explicitly selected branches on the generic adapter", () => {
    expect(isInternAtlasSource("https://github.com/other/internatlas")).toBe(false);
    expect(isInternAtlasSource(`${INTERN_ATLAS_REPOSITORY_URL}/blob/dev/README.md`)).toBe(false);
    expect(isInternAtlasSource(`${INTERN_ATLAS_README_URL}?ref=dev`)).toBe(false);
    expect(isInternAtlasSource("invalid URL")).toBe(false);
  });

  it("preserves separate requisitions, full locations, compensation and eligibility evidence", () => {
    const snapshot = feed([listing(), listing({ id: "acme-software-engineering-intern-2027-two", apply_url: "https://boards.greenhouse.io/acme/jobs/124" })]);
    const inventory = extractInternAtlasInventory(snapshot);
    expect(inventory.complete).toBe(true);
    expect(inventory.jobs).toHaveLength(2);
    expect(new Set(inventory.jobs.map((job) => job.applicationUrl)).size).toBe(2);
    expect(inventory.jobs[0]).toMatchObject({
      company: "Acme", title: "Software Engineering Intern", jobId: "acme-software-engineering-intern-2027",
      applicationUrl: "https://boards.greenhouse.io/acme/jobs/123", locations: ["San Francisco, CA, USA"],
      postingDate: "2026-10-12", deadline: "2026-12-01", salary: "USD 40–55 per hour",
      internshipTerm: "Summer", internshipYear: "2027", duration: "12 weeks",
      preferredQualifications: ["Experience with React."], sourceProvider: "internatlas-json",
    });
    expect(inventory.jobs[0]?.description).toContain("Visa sponsorship is available.");
    expect(inventory.jobs[0]?.description).toContain("Graduation years: 2028, 2029.");
  });

  it("handles remote and unknown fields without inventing a country, sponsorship or posting date", () => {
    const [job] = extractJobs(feed([listing({
      work_mode: "remote", locations: [], eligibility: { visa_sponsorship: "unknown", citizenship_required: false },
      tech: {}, compensation: {}, dates: { discovered: "2026-10-13", last_verified: "2026-10-15" },
    })]));
    expect(job?.locations).toEqual(["Remote"]);
    expect(job?.postingDate).toBeUndefined();
    expect(job?.salary).toBeUndefined();
    expect(job?.description).not.toMatch(/citizenship|sponsorship|USA/);
  });

  it("counts inactive rows for coverage while excluding them from active extraction", () => {
    const snapshot = feed([listing(), listing({ id: "closed", status: "closed" }), listing({ id: "future", status: "not-yet-open" }), listing({ id: "unknown", status: "unverified" })]);
    expect(extractInternAtlasInventory(snapshot)).toMatchObject({ complete: true });
    expect(extractJobs(snapshot).map((job) => job.jobId)).toEqual(["acme-software-engineering-intern-2027", "unknown"]);
    expect(extractJobs(feed([listing({ status: "closed" })]))).toEqual([]);
    expect(extractJobs(feed([], 0))).toEqual([]);
    expect(extractInternAtlasInventory(feed([], 0)).complete).toBe(true);
  });

  it.each([
    { company: {} }, { role: "" }, { id: "" }, { apply_url: "/relative-job" }, { apply_url: "javascript:alert(1)" },
    { status: "unexpected" }, { work_mode: "unknown" }, { year: "2027" }, { season: "unknown" },
    { locations: [] }, { locations: [{ city: "San Francisco" }] },
  ])("keeps coverage incomplete for malformed rows: %j", (overrides) => {
    const inventory = extractInternAtlasInventory(feed([listing(), listing({ id: "other", ...overrides })]));
    expect(inventory.complete).toBe(false);
    expect(inventory.jobs).toHaveLength(1);
  });

  it("rejects truncated exports, duplicate IDs and invalid JSON", () => {
    expect(extractInternAtlasInventory(feed([listing()], 2)).complete).toBe(false);
    expect(extractInternAtlasInventory(feed([listing(), listing()])).complete).toBe(false);
    expect(extractInternAtlasInventory({ ...feed(), text: "not JSON" })).toEqual({ jobs: [], complete: false });
    expect(extractInternAtlasInventory({ ...feed(), text: '{"count":0,"jobs":[]}' })).toEqual({ jobs: [], complete: false });
  });

  it.each(["stale", "truncated"])("retains usable rows without closing unseen jobs for a %s export", async (mode) => {
    const get = vi.fn(async (url: string) => ({ ...response(url, feed([listing()], mode === "truncated" ? 2 : 1).text), stale: mode === "stale" }));
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(INTERN_ATLAS_REPOSITORY_URL);
    expect(result.inventoryComplete).toBe(false);
    expect(result.notes.join(" ")).toContain("incomplete");
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
    const crawler = new InternshipCrawler(resolveSettings({ respectRobotsTxt: false }), new Logger("error"));
    vi.spyOn((crawler as unknown as { github: GitHubSourceAdapter }).github, "collect").mockResolvedValue(result);
    const crawl = await crawler.crawl([INTERN_ATLAS_REPOSITORY_URL]);
    expect(crawl.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false });
    expect(crawl.jobs).toHaveLength(1);
    expect(crawl.completedSourceUrls).toEqual([]);
  });

  it("reports unavailable exports and preserves cancellation", async () => {
    const get = vi.fn().mockRejectedValue(new HttpRequestError("unavailable", 503, 2, "http_error"));
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(INTERN_ATLAS_REPOSITORY_URL);
    expect(result).toMatchObject({ snapshots: [], inventoryComplete: false, attempts: 3, httpStatus: 503 });
    expect(result.failures).toMatchObject([{ sourceUrl: INTERN_ATLAS_REPOSITORY_URL, url: INTERN_ATLAS_JOBS_URL, errorType: "http_error", retryCount: 2 }]);
    get.mockRejectedValue(new CrawlCancelledError());
    await expect(adapter.collect(INTERN_ATLAS_REPOSITORY_URL)).rejects.toBeInstanceOf(CrawlCancelledError);
  });
});
