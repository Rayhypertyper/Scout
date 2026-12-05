import * as listingDestinations from "../src/deduplication/destinations.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { GRIND_CANADA_RAW_README_URL } from "../src/config/grindCanadaSource.js";
import { GRIND_FYI_USA_INTERNSHIPS_PAGE, GRIND_FYI_USA_INTERNSHIPS_URL, GRIND_FYI_USA_README_URL, isGrindFyiUsaSource } from "../src/config/grindFyiUsaSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { SOURCES } from "../src/config/sources.js";
import { SourceAdapterRouter } from "../src/crawler/adapters/router.js";
import { BrowserManager } from "../src/crawler/browser.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { snapshotFromHttp } from "../src/crawler/staticAdapters.js";
import { HttpClient } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import type { PageSnapshot, ScoutRunOptions } from "../src/domain/types.js";
import { extractGrindFyiUsaInventory } from "../src/extractors/grindFyiUsa.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";
import { runScout } from "../src/scout.js";
import { analyzed, makeInternship } from "./helpers.js";

const sourceUrl = GRIND_FYI_USA_INTERNSHIPS_URL;
const generatedAt = "2026-10-15T23:49:50+00:00";
const aliases = [sourceUrl, `${sourceUrl}/?utm_source=chatgpt.com`, sourceUrl.replace("https://", "https://www.")];
const directories: string[] = [];

const row = {
  t: "acme_ONE-123", company: "Acme", title: "Software Engineering Intern - Summer 2027",
  ats: "greenhouse", tier: "t3", role: "software-engineer", level: "intern",
  location: "San Jose, California, United States; Toronto, Ontario, Canada", workplace: "hybrid", sponsorship: "unstated",
  salary_min: 38, salary_max: 41, salary_currency: "USD", salary_period: "hour", logo: null,
  first_seen_utc: "2026-10-15T23:49:45+00:00", extracted_at_utc: generatedAt, degraded: false,
};
const rows = [row, { ...row, t: "acme_TWO-456" }, { ...row, t: "maple_THREE-789", company: "Maple Labs", title: 'Backend Developer Co-op "Platform [A]" - Winter 2027' }];

/** Mirrors the public page, including unrelated initialGlobal data and promotions. */
function page(items: unknown[] = rows, splitAt?: number, pageId = GRIND_FYI_USA_INTERNSHIPS_PAGE): string {
  const payload = `b:${JSON.stringify(["$", "$L1f", null, {
    field: "software", country: "usa", level: "internships",
    initialDocs: [
      { page: pageId, generated_at_utc: generatedAt, items },
      { page: "software-canada-all", items: [{ ...row, t: "unrelated_OTHER-999", level: "senior" }] },
    ],
    initialGlobal: { items: [{ ...row, t: "unrelated_GLOBAL-999", level: "senior", location: "United Kingdom" }] },
  }])}\n`;
  const chunks = splitAt === undefined ? [payload] : [payload.slice(0, splitAt), payload.slice(splitAt)];
  const scripts = chunks.map((chunk) => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}]);</script>`).join("");
  return `<html><head><title>Software engineering internships in the US — Live Feed · grind.fyi</title></head><body>
    <main><h1>Software engineering internships in the US</h1>
    <a href="/signup">Get started</a><a href="/jobs/software/usa/newgrad">New grad</a>
    <a href="/j?t=unrelated_PROMO-999">Software Intern promotion</a>
    <table><tr role="button"><td>Acme</td><td>Software Engineering Intern</td></tr></table>
    showing the 100 newest — the list refreshes itself as new postings are detected</main>${scripts}</body></html>`;
}

function snapshot(html = page()): PageSnapshot {
  return snapshotFromHttp({ requestedUrl: sourceUrl, url: sourceUrl, status: 200, contentType: "text/html", body: html, headers: {}, attempts: 1, fromCache: false });
}

function readme(items = rows): string {
  return [
    "# 🇺🇸 Software Engineering Internships in the US",
    `Source feed updated: ${generatedAt} (UTC).`,
    "",
    "## 🔥 Top Companies",
    "",
    "| | Company | Role | Location | Extracted |",
    "|:-:|---------|------|----------|-----------|",
    ...items.map(({ company, title, location, t }) =>
      `| 🔥 | ${company} | [${title}](https://grind.fyi/j?t=${t}&utm_source=github) | ${location} | 2026-10-15 |`),
    "",
    "## All Postings",
  ].join("\n");
}

function setup(overrides: Parameters<typeof resolveSettings>[0] = {}) {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-grind-fyi-"));
  directories.push(directory);
  const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false, perHostDelayMs: 0, retryCount: 0, cacheTtlMs: 0, ...overrides });
  const logger = new Logger("error");
  return { settings, logger, router: new SourceAdapterRouter(settings, logger, new HttpClient(settings, logger)) };
}

// Fixture redirect tokens are not live public application links.
beforeEach(() => { vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect").mockImplementation(async (url) => url); });

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Grind.fyi USA software internships", () => {
  it("registers one recurring identity without conflating the Canada README or other feeds", () => {
    expect(SOURCES).toContain(sourceUrl);
    const { settings, router } = setup();
    const database = new InternshipDatabase(settings.databasePath);
    try {
      aliases.forEach((alias, index) => {
        expect(normalizeCatalogSourceUrl(alias)).toBe(sourceUrl);
        expect(router.route(alias)?.name).toBe("Grind.fyi USA");
        expect(database.configureSource(alias)).toMatchObject({ url: sourceUrl, created: index === 0 });
      });
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(settings.databasePath).filter(isGrindFyiUsaSource)).toEqual([sourceUrl]);
    for (const other of [GRIND_CANADA_RAW_README_URL, "https://didtheboysgrindleetcodetoday.com/jobs", "https://grind.fyi/jobs/software/canada/internships", "https://grind.fyi/jobs/software/usa/newgrad", "https://grind.fyi.evil.example/jobs/software/usa/internships", "ftp://grind.fyi/jobs/software/usa/internships", "invalid URL"]) expect(isGrindFyiUsaSource(other)).toBe(false);
  });

  it("selects only initialDocs and retains source metadata, multiple locations and redirect identities", () => {
    const inventory = extractGrindFyiUsaInventory(snapshot());
    expect(inventory.generatedAt).toBe(generatedAt);
    expect(inventory.jobs).toHaveLength(3);
    expect(inventory.jobs.map(({ applicationUrl }) => applicationUrl)).toEqual([
      "https://grind.fyi/j?t=acme_ONE-123", "https://grind.fyi/j?t=acme_TWO-456", "https://grind.fyi/j?t=maple_THREE-789",
    ]);
    expect(inventory.jobs[0]).toMatchObject({ company: "Acme", locations: ["San Jose, California, United States", "Toronto, Ontario, Canada"], salary: "USD 38–41/hour", sourceProvider: "grind-fyi-usa" });
    expect(inventory.jobs[2]?.title).toBe('Backend Developer Co-op "Platform [A]" - Winter 2027');
    for (const job of inventory.jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.postingDate).toBeUndefined();
      expect(job.description).toContain("Source first seen: 2026-10-15T23:49:45+00:00.");
      expect(job.description).toContain("Source extracted:");
      expect(job.description).toContain("does not include the employer description or qualifications");
      expect(job.jobId).toMatch(/^grind:[a-f0-9]{24}$/);
    }
    expect(inventory.jobs[0]?.jobId).not.toBe(inventory.jobs[1]?.jobId);
  });

  it("uses the same listing identity as the Canada README for the same redirect", () => {
    const markdown = `| | Company | Role | Location | Apply | Extracted |\n|:-:|---|---|---|---|---|\n| | Acme | Software Engineering Intern | Canada | [Apply](https://grind.fyi/j?t=${row.t}) | 2026-10-15 |`;
    const canada = extractJobs({ ...snapshot(), url: GRIND_CANADA_RAW_README_URL, html: "", text: markdown, contentType: "text/markdown" });
    expect(canada).toHaveLength(1);
    expect(extractJobs(snapshot())[0]?.jobId).toBe(canada[0]?.jobId);
  });

  it.each([25, 50, 220, 500])("handles Flight chunks split at character %s", (splitAt) => {
    expect(extractJobs(snapshot(page(rows, splitAt)))).toEqual(extractJobs(snapshot()));
  });

  it("treats an explicit empty selected inventory as empty", () => {
    expect(extractJobs(snapshot(page([])))).toEqual([]);
  });

  it.each([
    ["missing inventory", "<html><body>Software Engineering Intern Apply now</body></html>"],
    ["wrong feed", page(rows, undefined, "software-usa-newgrad")],
    ["missing redirect", page([{ ...row, t: "" }])],
    ["unsafe token", page([{ ...row, t: "abc&destination=other" }])],
    ["wrong level", page([{ ...row, level: "senior" }])],
    ["incomplete row", page([{ ...row, company: "" }])],
    ["truncated Flight", page().slice(0, page().indexOf("self.__next_f.push") + 100)],
    ["oversized inventory", page(Array.from({ length: 101 }, () => row))],
  ])("rejects %s instead of falling through to generic extraction", (_label, html) => {
    expect(() => extractJobs(snapshot(html))).toThrow(/Grind/);
  });

  it("retrieves the official README once and exposes capped coverage", async () => {
    const { router } = setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(readme(), { headers: { "content-type": "text/plain" } }));
    const result = await router.collect(aliases[1]!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(GRIND_FYI_USA_README_URL);
    expect(result).toMatchObject({ inventoryComplete: false, inventoryCount: 3, failures: [], detailPagesFetched: 0 });
    const snapshot = result.snapshots[0]!;
    expect(snapshot).toMatchObject({ links: [], requestedUrl: aliases[1], url: GRIND_FYI_USA_README_URL });
    expect(extractJobs(snapshot)[2]?.title).toBe(rows[2]?.title);
    expect(extractJobs(snapshot).map(({ jobId }) => jobId)).toEqual(extractJobs({ ...snapshot, url: sourceUrl, html: page() }).map(({ jobId }) => jobId));
    expect(result.inventoryParts?.[0]).toMatchObject({ country: "us", retrievedCount: 3, complete: true });
    expect(result.notes.join(" ")).toContain("up to 100 recent");
  });

  it("imports distinct redirects, merges repeats and retains historical jobs after the feed empties", async () => {
    const { settings, logger } = setup();
    const options: ScoutRunOptions = { sources: [sourceUrl], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
    let markdown = readme([...rows, row]);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(markdown, { headers: { "content-type": "text/plain" } }));
    const browserMock = vi.spyOn(BrowserManager.prototype, "fetchPage").mockRejectedValue(new Error("Unexpected browser navigation"));
    const database = new InternshipDatabase(settings.databasePath);
    try {
      const runId = database.startRun(options);
      const first = await new InternshipCrawler(settings, logger).crawl(options.sources);
      expect(first.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 4, inventoryCount: 4, directApplicationLinks: 0, trustedInventory: false });
      expect(first.jobs).toHaveLength(3);
      expect(new Set(first.jobs.map(({ internship }) => internship.id)).size).toBe(3);
      expect(first.completedSourceUrls).toEqual([]);
      expect(first.failures).toEqual([]);
      expect(first.jobs.every(({ internship }) => internship.postingDate === null && internship.sourceUrl === sourceUrl && internship.availabilityStatus === "unknown")).toBe(true);
      database.persistRun(runId, first, 1);

      markdown = readme([]);
      for (let index = 0; index < 3; index += 1) {
        const nextRun = database.startRun(options);
        const empty = await new InternshipCrawler(settings, logger).crawl(options.sources);
        expect(empty.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "no_internships_found", potentialPostingsInspected: 0 });
        expect(empty.jobs).toEqual([]);
        database.persistRun(nextRun, empty, 1);
      }
      const stored = database.getCrawlState(sourceUrl);
      expect(stored).toHaveLength(3);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus !== "closed" && missCount === 0)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(browserMock).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it.each([403, 429, 503])("reports HTTP %s without a browser or alternate-source crawl", async (status) => {
    const { settings, logger } = setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unavailable", { status }));
    const browserMock = vi.spyOn(BrowserManager.prototype, "fetchPage").mockRejectedValue(new Error("Unexpected browser navigation"));
    const result = await new InternshipCrawler(settings, logger).crawl([sourceUrl]);
    expect(result.sourceResults[0]).toMatchObject({ completed: false, coverageComplete: false, httpStatus: status, jobs: [] });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ sourceUrl, statusCode: status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(browserMock).not.toHaveBeenCalled();
  });

  it("reports a parser failure when HTTP 200 lacks usable inventory", async () => {
    const { settings, logger } = setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<main>Software Engineering Intern Apply now</main>", { headers: { "content-type": "text/html" } }));
    const result = await new InternshipCrawler(settings, logger).crawl([sourceUrl]);
    expect(result.sourceResults[0]).toMatchObject({ completed: false, coverageComplete: false, status: "parse_error", jobs: [] });
    expect(result.failures[0]?.errorType).toBe("parse_error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("publishes the README with robots enforcement and reuses a cached employer link without probing Grind", async () => {
    const { settings } = setup({ respectRobotsTxt: true });
    const employerUrl = "https://job-boards.greenhouse.io/acme/jobs/1234567";
    const verifiedAt = new Date(Date.now() - 3_600_000).toISOString();
    const original = makeInternship({
      company: row.company, title: row.title, jobId: "1234567",
      applicationUrl: employerUrl, postingUrl: employerUrl, sourceUrl: employerUrl, sources: [employerUrl],
      discoveredAt: verifiedAt, lastVerifiedAt: verifiedAt, salary: "USD 38–41/hour",
    });
    const initialDatabase = new InternshipDatabase(settings.databasePath);
    try {
      const seed = initialDatabase.startRun({ sources: [employerUrl], settings, filters: { categories: [], newOnly: false, minScore: 0 } });
      initialDatabase.persistReadyJobs(seed, [analyzed(original)]);
      initialDatabase.markRunFailed(seed, "Fixture seed complete");
    } finally { initialDatabase.close(); }
    const connection = new DatabaseSync(settings.databasePath);
    try {
      listingDestinations.saveListingDestination(connection, `https://grind.fyi/j?t=${row.t}`, employerUrl);
    } finally { connection.close(); }
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const requestedUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (requestedUrl === GRIND_FYI_USA_README_URL) return new Response(readme(), { headers: { "content-type": "text/plain" } });
      if (requestedUrl === "https://raw.githubusercontent.com/robots.txt") return new Response("User-agent: *\nAllow: /");
      throw new Error(`Unexpected request: ${requestedUrl}`);
    });
    const browserMock = vi.spyOn(BrowserManager.prototype, "fetchPage").mockRejectedValue(new Error("Unexpected browser navigation"));
    const result = await runScout({ sources: [aliases[1]!], settings, filters: { categories: [], newOnly: false, minScore: settings.minRelevanceScore } });
    expect(settings.respectRobotsTxt).toBe(true);
    expect(result.crawl.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", inventoryCount: 3, pagesVisited: 1, directApplicationLinks: 1, failures: [] });
    expect(result.persisted.internships).toHaveLength(3);
    expect(result.displayed).toHaveLength(3);
    const database = new InternshipDatabase(settings.databasePath);
    try {
      const stored = database.getCrawlState(sourceUrl);
      expect(stored).toHaveLength(3);
      expect(stored.find(({ internship }) => internship?.applicationUrl === employerUrl)?.internship).toMatchObject({
        description: original.description, salary: original.salary, availabilityStatus: "open", lastVerifiedAt: verifiedAt,
      });
      expect(stored.find(({ internship }) => internship?.applicationUrl === employerUrl)?.internship?.sources)
        .toEqual(expect.arrayContaining([sourceUrl, employerUrl]));
    } finally { database.close(); }
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://raw.githubusercontent.com/robots.txt", GRIND_FYI_USA_README_URL]);
    expect(listingDestinations.resolveOpaqueApplicationRedirect).not.toHaveBeenCalled();
    expect(browserMock).not.toHaveBeenCalled();
  });

  it.each(["https://grind.fyi/jobs/software/usa/newgrad", "https://grind.fyi/j?t=not-a-feed"])("keeps robots enforcement for unrelated route %s", async (otherUrl) => {
    const { settings, logger } = setup({ respectRobotsTxt: true });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("User-agent: *\nAllow: /\nDisallow: /j", { headers: { "content-type": "text/plain" } }));
    const result = await new InternshipCrawler(settings, logger).crawl([otherUrl]);
    expect(result.jobs).toEqual([]);
    expect(result.failures[0]?.errorType).toBe("robots_disallowed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://grind.fyi/robots.txt");
  });

  it.each(["https://grind.fyi/j?t=not-a-feed", "https://grind.fyi/jobs/software/usa/newgrad", "https://example.com/jobs"])("does not follow a README redirect to %s", async (location) => {
    const { settings, logger } = setup({ respectRobotsTxt: true });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      url === "https://raw.githubusercontent.com/robots.txt"
        ? new Response("User-agent: *\nAllow: /")
        : new Response(null, { status: 302, headers: { location } }));
    const result = await new InternshipCrawler(settings, logger).crawl([sourceUrl]);
    expect(result.jobs).toEqual([]);
    expect(result.failures[0]?.errorType).toBe("redirect_error");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://raw.githubusercontent.com/robots.txt", GRIND_FYI_USA_README_URL]);
  });
});
