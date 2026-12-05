import * as listingDestinations from "../src/deduplication/destinations.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { SourceAdapterRouter } from "../src/crawler/adapters/router.js";
import { BrowserManager } from "../src/crawler/browser.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import type { PageSnapshot, ScoutRunOptions } from "../src/domain/types.js";
import { InternshipSchema } from "../src/domain/schemas.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";
import { runScout } from "../src/scout.js";
import { analyzed, makeInternship } from "./helpers.js";

const sourceUrl = "https://grind.fyi/jobs/software/canada/internships";
const usaUrl = "https://grind.fyi/jobs/software/usa/internships";
const directories: string[] = [];
const row = {
  t: "maple_ONE-123", company: "Maple Labs", title: 'Software Engineer Intern [Platform "Tools"]',
  location: "Toronto, Ontario, Canada; United States", level: "intern", role: "software-engineer",
  workplace: "mixed", sponsorship: "no", first_seen_utc: "2026-10-14T18:41:50+00:00",
  extracted_at_utc: "2026-10-14T18:41:56+00:00", salary_currency: "CAD", salary_min: 30, salary_max: 45, salary_period: "hour",
};

function html(items: unknown[] = [row], split = false): string {
  const docs = [
    { page: "software-usa-all", items: [{ ...row, t: "unrelated_OTHER", level: "senior" }] },
    { page: "software-canada-internships", generated_at_utc: "2026-10-14T18:41:56+00:00", items },
  ];
  const flight = `b:${JSON.stringify(["$", "$L1f", null, { field: "software", country: "canada", level: "internships", initialDocs: docs }])}\n`;
  const offset = flight.indexOf("maple_ONE") + 4;
  const chunks = split ? [flight.slice(0, offset), flight.slice(offset)] : [flight];
  return `<html><head><title>Software engineering internships in Canada</title></head><body>
    <a href="/jobs/software/usa/all">Other jobs</a><a href="/signup">Sign up</a>
    <a href="/j?t=promo">Software Engineer Intern promotion</a><button>Load more jobs</button>
    ${chunks.map((chunk) => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join("")}
    </body></html>`;
}

function snapshot(body = html()): PageSnapshot {
  return { requestedUrl: sourceUrl, url: sourceUrl, status: 200, contentType: "text/html", title: "Grind Canada",
    html: body, text: "Software engineering internships in Canada", links: [], fetchedAt: "2026-10-15T18:00:00Z" };
}

function response(body = html()): HttpResponseSnapshot {
  return { requestedUrl: sourceUrl, url: sourceUrl, status: 200, contentType: "text/html", body, headers: {}, attempts: 1, fromCache: false };
}

function settings() {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-grind-fyi-canada-"));
  directories.push(directory);
  return resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"),
    respectRobotsTxt: false, perHostDelayMs: 0, retryCount: 0, cacheTtlMs: 0 });
}

// Fixture redirect tokens are not live public application links.
beforeEach(() => { vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect").mockImplementation(async (url) => url); });

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Grind.fyi Canada live internship feed", () => {
  it("registers Canada as its own recurring source and normalizes its aliases", () => {
    expect(SOURCES).toContain(sourceUrl);
    expect(normalizeCatalogSourceUrl(usaUrl)).not.toBe(sourceUrl);
    const databasePath = settings().databasePath;
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of [sourceUrl, `${sourceUrl}/?utm_source=chatgpt.com#jobs`, sourceUrl.replace("grind.fyi", "www.grind.fyi")].entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(sourceUrl);
        expect(database.configureSource(alias)).toMatchObject({ url: sourceUrl, created: index === 0 });
      }
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter((url) => url === sourceUrl)).toEqual([sourceUrl]);
  });

  it("parses only the Canada internship document, including Flight chunks split inside a string", () => {
    const jobs = extractJobs(snapshot(html([row, { ...row, t: "maple_TWO-456" }, row], true)));
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({ company: row.company, title: row.title,
      locations: ["Toronto, Ontario, Canada", "United States"], applicationUrl: "https://grind.fyi/j?t=maple_ONE-123",
      postingUrl: "https://grind.fyi/j?t=maple_ONE-123", salary: "CAD 30–45 / hour", sourceProvider: "grind-canada" });
    expect(jobs[0]?.jobId).toMatch(/^grind:[a-f0-9]{24}$/);
    expect(jobs[0]?.jobId).not.toBe(jobs[1]?.jobId);
    expect(jobs[0]?.jobId).toBe(jobs[2]?.jobId);
    expect(jobs[0]?.postingDate).toBeUndefined();
    expect(jobs[0]?.description).toContain("First detected by Grind: 2026-10-14T18:41:50+00:00");
    expect(jobs[0]?.description).toContain("Visa sponsorship is not available.");
    expect(jobs[0]?.description).toContain("Workplace: hybrid.");
  });

  it("does not fabricate jobs for empty, missing, malformed or wrong-country inventories", () => {
    const wrongCountry = html().replaceAll("software-canada-internships", "software-usa-internships");
    for (const body of [html([]), "<html><h1>Software Engineer Intern</h1></html>", wrongCountry,
      '<script>self.__next_f.push([1,"broken initialDocs"])</script>']) {
      expect(extractJobs(snapshot(body))).toEqual([]);
    }
  });

  it("uses one HTTP request with no generic page or browser fallback for malformed feed data", async () => {
    const get = vi.fn(async () => response("<html>Software engineering internships</html>"));
    const router = new SourceAdapterRouter(settings(), new Logger("error"), { get } as unknown as HttpClient);
    expect(router.route(sourceUrl)?.name).toContain("Grind");
    const result = await router.collect(sourceUrl);
    expect(get).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ snapshots: [], inventoryComplete: false, httpStatus: 200,
      failures: [{ sourceUrl, errorType: "parse_error" }] });
  });

  it("keeps usable rows while reporting invalid records", async () => {
    const get = vi.fn(async () => response(html([row, { ...row, t: "https://evil.example/" }, { ...row, company: "" }])));
    const router = new SourceAdapterRouter(settings(), new Logger("error"), { get } as unknown as HttpClient);
    const result = await router.collect(sourceUrl);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalComplete: false, failures: [{ errorType: "parse_error" }] });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(get);
    const crawl = await new InternshipCrawler(settings(), new Logger("error")).crawl([sourceUrl]);
    expect(crawl.sourceResults[0]).toMatchObject({ status: "partial", completed: true, coverageComplete: false,
      failures: [{ errorType: "parse_error" }] });
  });

  it("persists a successful 100-row capped retrieval as 96 unique jobs and applies publication filters separately", async () => {
    const config = resolveSettings({ ...settings(), edition: "personal" });
    const rows = Array.from({ length: 96 }, (_, index) => ({ ...row, t: `maple_JOB-${index}`,
      title: index === 94 ? "PhD Software Engineer Intern" : index === 95 ? "Workforce Analyst Co-op" : `Software Engineer Intern ${index}` }));
    const items = [...rows, ...rows.slice(0, 4).map((item, index) => ({ ...item, t: `maple_DUPLICATE-${index}` }))];
    vi.mocked(listingDestinations.resolveOpaqueApplicationRedirect).mockImplementation(async (value) => {
      const token = new URL(value).searchParams.get("t")!;
      const index = Number(token.split("-").at(-1));
      return `https://jobs.ashbyhq.com/maple/00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    });
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (url !== sourceUrl) throw new Error(`Unexpected request: ${url}`);
      return response(html(items));
    });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const execution = await runScout({ sources: [sourceUrl], settings: config,
      filters: { categories: [], newOnly: false, minScore: 60 } });
    expect(execution.crawl.sourceResults[0]).toMatchObject({ status: "success", completed: true,
      coverageComplete: false, inventoryCount: 100, potentialPostingsInspected: 100, failures: [],
      metrics: { duplicateListingsSkipped: 4 } });
    // Streaming persistence releases the in-memory jobs after each source.
    expect(execution.crawl.jobsDiscovered).toBe(96);
    expect(execution.crawl.completedSourceUrls).toEqual([]);
    expect(execution.displayed).toHaveLength(95);
    expect(JSON.parse(readFileSync(execution.jsonPath, "utf8"))).toHaveLength(95);
    const database = new DatabaseSync(config.databasePath, { readOnly: true });
    try {
      const stored = database.prepare("SELECT status, completed, coverage_complete, inventory_count, jobs_discovered, failure_count, coverage_notes_json FROM source_run_results").get();
      expect(stored).toMatchObject({ status: "success", completed: 1, coverage_complete: 0,
        inventory_count: 100, jobs_discovered: 96, failure_count: 0 });
      expect(stored?.coverage_notes_json).toContain("4 duplicate listings merged; 96 unique jobs discovered before output and dashboard filters");
      expect(database.prepare("SELECT COUNT(*) AS count FROM internship_sources").get()).toMatchObject({ count: 96 });
      expect(database.prepare("SELECT COUNT(*) AS count FROM internships").get()).toMatchObject({ count: 96 });
    } finally { database.close(); }
  });

  it("retains richer employer facts and existing open verification when a metadata-only feed refresh resolves to that posting", async () => {
    const config = settings();
    const employerUrl = "https://jobs.ashbyhq.com/maple/c973029a-83fa-449e-b4a9-0a1514165430";
    const verifiedAt = new Date(Date.now() - 3_600_000).toISOString();
    const prior = makeInternship({ company: row.company, title: row.title,
      jobId: "c973029a-83fa-449e-b4a9-0a1514165430", applicationUrl: employerUrl, postingUrl: employerUrl,
      sourceUrl: employerUrl, sources: [employerUrl], discoveredAt: verifiedAt, lastVerifiedAt: verifiedAt,
      description: "Develop TypeScript software services and debug APIs for a production platform. This internship requires a Computer Science degree and AWS experience.",
      sponsorshipInformation: "Visa sponsorship is available.",
      qualificationDetails: { ...makeInternship().qualificationDetails, sponsorship: "available", applicationUrl: employerUrl },
    });
    const database = new InternshipDatabase(config.databasePath);
    try {
      const seed = database.startRun({ sources: [employerUrl], settings: config,
        filters: { categories: [], newOnly: false, minScore: 0 } });
      database.persistReadyJobs(seed, [analyzed(prior)]);
      database.markRunFailed(seed, "Fixture seed complete");
    } finally { database.close(); }
    vi.mocked(listingDestinations.resolveOpaqueApplicationRedirect).mockResolvedValue(employerUrl);
    vi.spyOn(HttpClient.prototype, "get").mockResolvedValue(response());
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await runScout({ sources: [sourceUrl], settings: config,
      filters: { categories: [], newOnly: false, minScore: 60 } });
    const storedDatabase = new DatabaseSync(config.databasePath, { readOnly: true });
    try {
      const stored = storedDatabase.prepare("SELECT payload_json, availability_status, last_verified_at FROM internships").get()!;
      expect(stored).toMatchObject({ availability_status: "open", last_verified_at: verifiedAt });
      const storedPayload = InternshipSchema.parse(JSON.parse(String(stored.payload_json)));
      expect(storedPayload).toMatchObject({ description: prior.description,
        relevanceScore: prior.relevanceScore, requiredQualifications: prior.requiredQualifications,
        sponsorshipInformation: prior.sponsorshipInformation, qualificationDetails: { sponsorship: "available" },
        lastVerifiedAt: verifiedAt });
      expect(storedPayload.sources).toContain(sourceUrl);
      expect(storedPayload.sources).toContain(employerUrl);
    } finally { storedDatabase.close(); }
  });

  it("resolves changing redirect tokens before deduplicating the same employer posting", async () => {
    const destination = "https://jobs.ashbyhq.com/maple/c973029a-83fa-449e-b4a9-0a1514165430";
    vi.mocked(listingDestinations.resolveOpaqueApplicationRedirect).mockResolvedValue(destination);
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (url !== sourceUrl) throw new Error(`Unexpected document request: ${url}`);
      return response(html([row, { ...row, t: "maple_TWO-456" }]));
    });
    const result = await new InternshipCrawler(settings(), new Logger("error")).crawl([sourceUrl]);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.internship.applicationUrl).toBe(destination);
    expect(listingDestinations.resolveOpaqueApplicationRedirect).toHaveBeenCalledTimes(2);
  });

  it("retains distinct unresolved redirects and retains jobs after the capped feed changes", async () => {
    const config = settings();
    const options: ScoutRunOptions = { sources: [sourceUrl], settings: config, filters: { categories: [], newOnly: false, minScore: 0 } };
    let body = html([row, { ...row, t: "maple_TWO-456" }, row]);
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (url !== sourceUrl) throw new Error(`Unexpected request: ${url}`);
      return response(body);
    });
    const browser = vi.spyOn(BrowserManager.prototype, "fetchPage").mockRejectedValue(new Error("Browser must not run"));
    const resolver = vi.spyOn(BrowserManager.prototype, "resolveApplicationUrl").mockRejectedValue(new Error("Redirects must not be followed"));
    const database = new InternshipDatabase(config.databasePath);
    try {
      const runId = database.startRun(options);
      const result = await new InternshipCrawler(config, new Logger("error")).crawl([sourceUrl]);
      expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success" });
      expect(result.jobs).toHaveLength(2);
      expect(new Set(result.jobs.map(({ internship }) => internship.id)).size).toBe(2);
      expect(result.jobs.every(({ internship }) => internship.sourceUrl === sourceUrl && internship.postingDate === null)).toBe(true);
      expect(result.completedSourceUrls).toEqual([]);
      database.persistRun(runId, result, 1);

      body = html([]);
      const secondRunId = database.startRun(options);
      const second = await new InternshipCrawler(config, new Logger("error")).crawl([sourceUrl]);
      expect(second.sourceResults[0]).toMatchObject({ jobs: [], completed: true, coverageComplete: false, status: "no_internships_found" });
      database.persistRun(secondRunId, second, 1);
      const stored = database.getCrawlState(sourceUrl);
      expect(stored).toHaveLength(2);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus !== "closed" && missCount === 0)).toBe(true);
      expect(get.mock.calls.map(([url]) => url)).toEqual([sourceUrl, sourceUrl]);
      expect(browser).not.toHaveBeenCalled();
      expect(resolver).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it("preserves HTTP failure classification and propagates cancellation", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Rate limited", 429, 0, "rate_limited"); });
    const router = new SourceAdapterRouter(settings(), new Logger("error"), { get } as unknown as HttpClient);
    expect(await router.collect(sourceUrl)).toMatchObject({ snapshots: [], httpStatus: 429,
      failures: [{ sourceUrl, errorType: "rate_limited", statusCode: 429 }] });
    get.mockImplementation(async () => { throw new CrawlCancelledError(); });
    await expect(router.collect(sourceUrl)).rejects.toBeInstanceOf(CrawlCancelledError);
  });

  it("uses the authorized exception only for the exact Canada feed with global robots enforcement enabled", async () => {
    const config = { ...settings(), respectRobotsTxt: true };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://grind.fyi/robots.txt") return new Response("User-agent: *\nAllow: /\nDisallow: /j", { headers: { "content-type": "text/plain" } });
      if (url === sourceUrl) return new Response(html(), { headers: { "content-type": "text/html" } });
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await new InternshipCrawler(config, new Logger("error")).crawl([sourceUrl]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success" });
    expect(result.jobs).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([sourceUrl]);

    fetchMock.mockClear();
    const other = await new InternshipCrawler(config, new Logger("error")).crawl(["https://grind.fyi/jobs/software/canada/newgrad"]);
    expect(other.sourceResults[0]).toMatchObject({ status: "robots_disallowed", coverageComplete: false, jobs: [] });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://grind.fyi/robots.txt"]);
    expect(config.respectRobotsTxt).toBe(true);
  });
});
