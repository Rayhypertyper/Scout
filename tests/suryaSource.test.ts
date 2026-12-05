import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath, STATIC_CONFIGURED_SOURCES } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { isSuryaSource, SURYA_JOBS_URL, SURYA_LISTING_CATEGORIES, SURYA_RAW_BASE_URL, SURYA_README_URL, SURYA_REPOSITORY_URL } from "../src/config/suryaSource.js";
import { snapshotFromStructuredJson } from "../src/crawler/adapters/static.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { extractJobs } from "../src/extractors/index.js";
import { extractSuryaInventory } from "../src/extractors/surya.js";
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
    id: "surya-123", company_name: "Acme", title: "Software Engineering Intern",
    active: true, is_visible: true, category: "Software", terms: ["Summer 2027"],
    date_posted: 1792017807, date_updated: 1792018002,
    url: "https://job-boards.greenhouse.io/acme/jobs/123?utm_source=tracker",
    locations: ["Toronto, ON, Canada", "New York, NY, USA"],
    company_url: "https://simplify.jobs/c/Acme", sponsorship: "Other",
    degrees: ["Bachelor's", "Master's"], _sources: ["simplify-2026"],
    ...overrides,
  };
}

function feed(rows: unknown = [listing()]) {
  return snapshotFromStructuredJson(response(SURYA_JOBS_URL, ""), rows, SURYA_JOBS_URL);
}

describe("Surya tracker inventory", () => {
  it("preserves active requisitions, all locations, direct employer URLs, and epoch posting dates", () => {
    const inventory = extractSuryaInventory(feed([
      listing(), listing({ id: "surya-124", url: "https://job-boards.greenhouse.io/acme/jobs/124" }),
      listing({ active: false }), listing({ is_visible: false }),
    ]));
    expect(inventory.valid).toBe(true);
    expect(inventory.jobs.map(({ jobId }) => jobId)).toEqual(["surya-123", "surya-124"]);
    expect(inventory.jobs[0]).toMatchObject({
      company: "Acme", title: "Software Engineering Intern",
      locations: ["Toronto, ON, Canada", "New York, NY, USA"],
      applicationUrl: "https://job-boards.greenhouse.io/acme/jobs/123",
      postingUrl: "https://job-boards.greenhouse.io/acme/jobs/123",
      postingDate: new Date(1792017807 * 1_000).toISOString(), sourceProvider: "surya-json",
    });
    expect(inventory.jobs[0]?.description).toContain("List section: Summer 2027");
    expect(inventory.jobs[0]?.description).toContain("Listed degree levels: Bachelor's, Master's");
    expect(extractJobs(feed([listing(), listing({ active: false })]))).toHaveLength(1);
  });

  it("does not infer a year from the repository name, upstream list name, or posting date", () => {
    const job = extractJobs(feed([listing({ terms: ["N/A"], season: "null" })]))[0]!;
    expect(job.description).not.toMatch(/202[67]|List section|sponsorship/i);
    expect(extractJobs(feed([listing({ terms: [], season: "Winter" })]))[0]?.description).toContain("List section: Winter.");
    expect(extractJobs(feed([listing({ terms: ["Spring 2027", "Summer 2027"] })]))[0]?.description).toContain("Spring 2027, Summer 2027");
  });

  it.each([
    ["U.S. Citizenship is Required", "Requires U.S. citizenship."],
    ["Does Not Offer Sponsorship", "Work visa sponsorship is not available."],
    ["Offers Sponsorship", "visa sponsorship is offered"],
  ])("preserves explicit work authorization evidence: %s", (sponsorship, expected) => {
    expect(extractJobs(feed([listing({ sponsorship })]))[0]?.description).toContain(expected);
  });

  it.each([
    null, {}, [null], [listing({ company_name: "" })], [listing({ id: "" })],
    [listing({ url: "javascript:alert(1)" })],
    [listing({ locations: "Toronto" })], [listing({ locations: [42] })],
    [listing({ active: "false" })], [listing({ is_visible: null })], [listing(), listing()],
  ])("rejects malformed inventories and duplicate identities (%#)", (rows) => {
    expect(extractSuryaInventory(feed(rows)).valid).toBe(false);
  });

  it("accepts an empty active inventory, handles optional flags, and ignores invalid optional dates", () => {
    expect(extractSuryaInventory(feed([]))).toEqual({ jobs: [], valid: true });
    expect(extractJobs(feed([listing({ active: false }), listing({ is_visible: false })]))).toEqual([]);
    expect(extractSuryaInventory(feed([listing({ active: undefined, is_visible: undefined, date_posted: 1e100 })])).valid).toBe(true);
    expect(extractJobs(feed([listing({ date_posted: "unknown" })]))[0]).not.toHaveProperty("postingDate");
    expect(extractSuryaInventory({ ...feed(), text: "truncated JSON" }).valid).toBe(false);
  });
});

describe("Surya source acquisition", () => {
  it.each([SURYA_REPOSITORY_URL, `${SURYA_REPOSITORY_URL}?utm_source=chatgpt.com`, SURYA_README_URL, SURYA_JOBS_URL,
    `${SURYA_REPOSITORY_URL}/blob/master/listings/software-engineering.md`])("uses only the JSON feed for %s", async (sourceUrl) => {
    const get = vi.fn(async (url: string) => response(url, feed().text));
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    expect(adapter.canHandle(sourceUrl)).toBe(true);
    const result = await adapter.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([SURYA_JOBS_URL]);
    expect(result).toMatchObject({ failures: [], inventoryComplete: false, retrievalUrls: [SURYA_JOBS_URL], attempts: 1 });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
  });

  it.each(["network", "malformed"])("falls back to all six current categories after a %s failure", async (failureMode) => {
    const get = vi.fn(async (url: string) => {
      if (url === SURYA_JOBS_URL) {
        if (failureMode === "network") throw new HttpRequestError("feed unavailable", 503, 2, "http_error");
        return response(url, "{truncated");
      }
      return response(url, "| Company | Role | Location | Terms | Date Posted |\n|---|---|---|---|---|\n| [Acme](https://job-boards.greenhouse.io/acme/jobs/123) | Software Engineering Intern | Toronto, Canada | Summer 2027 | 2026-10-14 |");
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(SURYA_REPOSITORY_URL);
    const fallbackUrls = SURYA_LISTING_CATEGORIES.map((category) => `${SURYA_RAW_BASE_URL}/listings/${category}.md`);
    expect(get.mock.calls.map(([url]) => url)).toEqual([SURYA_JOBS_URL, ...fallbackUrls]);
    expect(result.snapshots).toHaveLength(6);
    expect(result.inventoryComplete).toBe(false);
    expect(result.attempts).toBe(failureMode === "network" ? 9 : 7);
    expect(result.failures).toMatchObject([{ sourceUrl: SURYA_REPOSITORY_URL, url: SURYA_JOBS_URL,
      errorType: failureMode === "network" ? "http_error" : "parse_error" }]);
    expect(extractJobs(result.snapshots[0]!)[0]?.applicationUrl).toBe("https://job-boards.greenhouse.io/acme/jobs/123");
  });

  it("retains successful fallback categories and reports individual failures", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === SURYA_JOBS_URL || url.endsWith("/hardware-engineering.md")) throw new HttpRequestError("unavailable", 503, 0, "http_error");
      return response(url, "# Current listings");
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(SURYA_REPOSITORY_URL);
    expect(result.snapshots).toHaveLength(5);
    expect(result.failures).toHaveLength(2);
    expect(result.attempts).toBe(7);
    expect(result.inventoryComplete).toBe(false);
  });

  it("marks a stale feed incomplete and explains its freshness", async () => {
    const get = vi.fn(async (url: string) => ({ ...response(url, feed().text), stale: true }));
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(SURYA_REPOSITORY_URL);
    expect(result.inventoryComplete).toBe(false);
    expect(result.notes.join(" ")).toContain("stale");
  });

  it("admits open jobs through the crawler without enabling disappearance-based closure", async () => {
    const get = vi.fn(async (url: string) => response(url, feed([listing(), listing({ active: false })]).text));
    const collected = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(SURYA_REPOSITORY_URL);
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-surya-crawl-"));
    temporaryDirectories.push(directory);
    const crawler = new InternshipCrawler(resolveSettings({ respectRobotsTxt: false, outputDirectory: directory, databasePath: join(directory, "test.db") }), new Logger("error"));
    vi.spyOn((crawler as unknown as { github: GitHubSourceAdapter }).github, "collect").mockResolvedValue(collected);
    const result = await crawler.crawl([SURYA_REPOSITORY_URL]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, status: "success", coverageComplete: false, potentialPostingsInspected: 1 });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.internship).toMatchObject({ company: "Acme", sourceUrl: SURYA_REPOSITORY_URL, jobId: "surya-123", internshipYear: "2027" });
    expect(result.completedSourceUrls).toEqual([]);
  });
});

describe("Surya recurring source identity", () => {
  it("configures one repository inventory and normalizes legacy exports", () => {
    expect(SOURCES.filter(isSuryaSource)).toEqual([SURYA_REPOSITORY_URL]);
    expect(STATIC_CONFIGURED_SOURCES.filter(isSuryaSource)).toEqual([SURYA_REPOSITORY_URL]);
    for (const category of SURYA_LISTING_CATEGORIES) {
      expect(normalizeCatalogSourceUrl(`${SURYA_REPOSITORY_URL}/blob/master/listings/${category}.md`)).toBe(SURYA_REPOSITORY_URL);
    }
    expect(normalizeCatalogSourceUrl(`${SURYA_REPOSITORY_URL}/?utm_source=chatgpt.com`)).toBe(SURYA_REPOSITORY_URL);
    expect(isSuryaSource(`${SURYA_REPOSITORY_URL}/blob/master/digests/2026-10-14.md`)).toBe(false);
    expect(isSuryaSource(`${SURYA_REPOSITORY_URL}/blob/master/listings/domestic-india.md`)).toBe(false);
    expect(isSuryaSource(`${SURYA_REPOSITORY_URL}/blob/custom/README.md`)).toBe(false);
    expect(isSuryaSource("not a URL")).toBe(false);
  });

  it("collapses saved category aliases into one scheduled source while preserving history", () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-surya-catalog-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "test.db");
    const database = new InternshipDatabase(databasePath);
    try {
      expect(database.configureSource(SURYA_README_URL)).toMatchObject({ url: SURYA_REPOSITORY_URL, created: true });
      expect(database.configureSource(SURYA_JOBS_URL)).toMatchObject({ url: SURYA_REPOSITORY_URL, created: false });
    } finally { database.close(); }
    const stored = new DatabaseSync(databasePath);
    try {
      for (const category of SURYA_LISTING_CATEGORIES) {
        stored.prepare("INSERT INTO sources (url, created_at, is_configured) VALUES (?, ?, 1)")
          .run(`${SURYA_REPOSITORY_URL}/blob/master/listings/${category}.md`, new Date().toISOString());
      }
      expect(readConfiguredSourcesAtPath(databasePath).filter(isSuryaSource)).toEqual([SURYA_REPOSITORY_URL]);
      expect(stored.prepare("SELECT COUNT(*) AS count FROM sources WHERE url LIKE '%SuryaHarikrishnan%' AND is_configured = 1").get()?.count).toBe(7);
    } finally { stored.close(); }
  });
});
