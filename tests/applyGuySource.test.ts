import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { APPLY_GUY_JOBS_URL, APPLY_GUY_RAW_README_URL, APPLY_GUY_README_URL, APPLY_GUY_REPOSITORY_URL, isApplyGuySource } from "../src/config/applyGuySource.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { snapshotFromStructuredJson } from "../src/crawler/adapters/static.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { extractApplyGuyInventory } from "../src/extractors/applyGuy.js";
import { extractJobs } from "../src/extractors/index.js";
import { applicationLink } from "../public/app/link-url.js";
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
    id: "5c9752c1-7c25-48c1-83d3-c3f975fa8406", company: "Icf",
    title: "2027 Summer Intern, Software Engineer (Reston, VA)", category: "Software Engineering",
    location: "Reston, VA", season: "Summer 2027", posted: "2026-10-15", age: "Today",
    url: "https://applyguy.ai/jobs?company=Icf&job=5c9752c1-7c25-48c1-83d3-c3f975fa8406&utm_source=github",
    listingUrl: "https://icf.wd5.myworkdayjobs.com/icfexternal_career_site/job/Reston-VA/XMLNAME-2027-Summer-Intern--Software-Engineer--Reston--VA-_R2603522",
    ...overrides,
  };
}

function feed(jobs: unknown[] = [listing()]) {
  return snapshotFromStructuredJson(response(APPLY_GUY_JOBS_URL, ""), { updatedAt: "2026-10-15T05:15:25.933Z", jobs });
}

const markdown = [
  "# 2027 SWE Internships & Product Management Internships",
  "## Software Engineering Internships",
  "| Company | Role | Location | Season | Posted | Actions |",
  "| --- | --- | --- | --- | --- | --- |",
  '| Icf | Software Engineering Intern | Reston, VA | Summer 2027 | Today | <a href="https://applyguy.ai/jobs?job=one"><img alt="Apply with Apply Guy" src="assets/apply.svg"></a> <a href="https://jobs.example.com/icf/123"><img alt="View original listing" src="assets/view.svg"></a> |',
  '| Amazon | Software Development Engineer Intern | Seattle, WA | Summer 2027 | 1d | <a href="https://www.amazon.jobs/en/jobs/10552937/software-development-engineer-intern-summer-2027-usa"><img alt="View original listing" src="assets/view.svg"></a> |',
  "",
  "## Product Management Internships",
  "| Company | Role | Location | Season | Posted | Actions |",
  "| --- | --- | --- | --- | --- | --- |",
  "| Example | Product Manager Intern | New York, NY | Winter 2027 | 2d | [Apply Guy](https://applyguy.ai/jobs?job=three) [View](https://jobs.example.com/product/456) |",
].join("\n");

describe("Apply Guy internship source", () => {
  it("is included in default and recurring catalogs without the tracking query", () => {
    expect(SOURCES).toContain(APPLY_GUY_REPOSITORY_URL);
    expect(readConfiguredSourcesAtPath("/nonexistent/applyguy-test.db")).toContain(APPLY_GUY_REPOSITORY_URL);
    expect(normalizeCatalogSourceUrl(`${APPLY_GUY_REPOSITORY_URL}?utm_source=chatgpt.com`)).toBe(APPLY_GUY_REPOSITORY_URL);
  });

  it.each([APPLY_GUY_REPOSITORY_URL, APPLY_GUY_README_URL, APPLY_GUY_RAW_README_URL, APPLY_GUY_JOBS_URL,
    `${APPLY_GUY_REPOSITORY_URL}/blob/main/data/internships.json`,
  ])("reads only the published JSON feed for %s", async (sourceUrl) => {
    const get = vi.fn(async (url: string) => response(url, feed().text));
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    expect(adapter.canHandle(sourceUrl)).toBe(true);
    expect(normalizeCatalogSourceUrl(sourceUrl)).toBe(APPLY_GUY_REPOSITORY_URL);
    const result = await adapter.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([APPLY_GUY_JOBS_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalUrls: [APPLY_GUY_JOBS_URL], attempts: 1 });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
  });

  it("leaves other repositories and explicitly selected branches on the generic adapter", () => {
    expect(isApplyGuySource("https://github.com/ApplyGuy/2027-New-Grad-Jobs")).toBe(false);
    expect(isApplyGuySource(`${APPLY_GUY_REPOSITORY_URL}/blob/dev/README.md`)).toBe(false);
    expect(isApplyGuySource("invalid URL")).toBe(false);
  });

  it("preserves IDs, employer destinations, dates, categories, and stated seasons", () => {
    const jobs = extractJobs(feed([
      listing(),
      listing({ id: "second", company: "Lnw", title: "Intern Software Engineering", season: "Not specified", listingUrl: "https://jobs.example.com/lnw/2" }),
      listing({ id: "third", title: "Product Manager Intern", category: "Product", season: "Winter 2027", listingUrl: "https://jobs.example.com/product/3", applySupported: false }),
    ]));
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      company: "Icf", locations: ["Reston, VA"], jobId: listing().id,
      applicationUrl: listing().listingUrl, postingUrl: listing().listingUrl,
      postingDate: "2026-10-15", sourceProvider: "applyguy-json",
    });
    expect(jobs[0]?.description).toContain("List section: Summer 2027");
    expect(jobs[1]?.description).not.toContain("2027");
    expect(jobs[2]?.description).toContain("List category: Product");
    expect(jobs[2]?.description).toContain("List section: Winter 2027");
    expect(jobs.every((job) => !job.applicationUrl?.includes("applyguy.ai"))).toBe(true);
  });

  it("uses a direct url when listingUrl is absent and decodes source text", () => {
    const [job] = extractJobs(feed([listing({ listingUrl: undefined, url: "https://www.amazon.jobs/en/jobs/123", title: "Software &amp; Data Intern" })]));
    expect(job).toMatchObject({ title: "Software & Data Intern", applicationUrl: "https://www.amazon.jobs/en/jobs/123" });
  });

  it.each([
    listing({ company: "" }), listing({ title: "" }), listing({ id: "" }), null,
  ])("does not accept malformed role identities: %j", (row) => {
    expect(extractApplyGuyInventory(feed([row]))).toEqual({ jobs: [], valid: false });
  });

  it("validates the feed shape and accepts an empty rolling window", () => {
    expect(extractApplyGuyInventory(feed([]))).toEqual({ jobs: [], valid: true });
    for (const text of ["not JSON", "null", "[]", "{}", '{"jobs":{}}']) {
      expect(extractApplyGuyInventory({ ...feed(), text })).toEqual({ jobs: [], valid: false });
    }
  });

  it("parses both README tables using original employer links from Actions", () => {
    const snapshot = { ...feed(), url: APPLY_GUY_RAW_README_URL, text: markdown, contentType: "text/markdown" };
    const jobs = extractJobs(snapshot);
    expect(jobs).toHaveLength(3);
    expect(jobs.map(({ applicationUrl }) => applicationUrl)).toEqual([
      "https://jobs.example.com/icf/123",
      "https://www.amazon.jobs/en/jobs/10552937/software-development-engineer-intern-summer-2027-usa",
      "https://jobs.example.com/product/456",
    ]);
    expect(jobs[0]?.postingUrl).toBe("https://jobs.example.com/icf/123");
    expect(jobs[2]?.description).toContain("Winter 2027");
  });

  it("retains README rows for search when their only action requires Apply Guy", () => {
    const text = [
      "| Company | Role | Location | Actions |",
      "| --- | --- | --- | --- |",
      "| Example | Software Engineer Intern | New York, NY | [Apply Guy](https://applyguy.ai/jobs?job=one) |",
    ].join("\n");
    const jobs = extractJobs({ ...feed(), url: APPLY_GUY_RAW_README_URL, text });
    expect(jobs).toHaveLength(1);
    expect(applicationLink(jobs[0]!).isSearch).toBe(true);
  });

  it.each(["unavailable", "malformed"])("falls back only to README.md when the feed is %s", async (failureMode) => {
    const apiBase = APPLY_GUY_REPOSITORY_URL.replace("https://github.com/", "https://api.github.com/repos/");
    const get = vi.fn(async (url: string) => {
      if (url === APPLY_GUY_JOBS_URL) {
        if (failureMode === "unavailable") throw new HttpRequestError("network failure", null, 0, "network_error");
        return response(url, "{}");
      }
      if (url === apiBase) return response(url, JSON.stringify({ default_branch: "main" }));
      if (url === `${apiBase}/contents/README.md?ref=main`) {
        return response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(markdown).toString("base64") }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(APPLY_GUY_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([APPLY_GUY_JOBS_URL, apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, attempts: 3 });
    expect(result.failures).toMatchObject([{ sourceUrl: APPLY_GUY_REPOSITORY_URL, url: APPLY_GUY_JOBS_URL, errorType: failureMode === "unavailable" ? "network_error" : "parse_error" }]);
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(3);
  });

  it("crawls through HTTP and classification without making aged-out listings eligible for closure", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-applyguy-test-"));
    temporaryDirectories.push(directory);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(feed().text, { headers: { "content-type": "application/json" } }));
    const crawler = new InternshipCrawler(resolveSettings({ outputDirectory: directory, databasePath: join(directory, "test.db"), respectRobotsTxt: false, retryCount: 0 }), new Logger("error"));
    const result = await crawler.crawl([APPLY_GUY_REPOSITORY_URL]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 1, directApplicationLinks: 1 });
    expect(result.sourceResults[0]?.jobs[0]?.internship).toMatchObject({ company: "Icf", applicationUrl: listing().listingUrl });
    expect(result.completedSourceUrls).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports total transport failure without treating the source as empty", async () => {
    const get = vi.fn(async (): Promise<HttpResponseSnapshot> => { throw new HttpRequestError("network failure", null, 0, "network_error"); });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(APPLY_GUY_REPOSITORY_URL);
    expect(result).toMatchObject({ snapshots: [], inventoryComplete: false, attempts: 3 });
    expect(result.failures).toMatchObject([
      { sourceUrl: APPLY_GUY_REPOSITORY_URL, url: APPLY_GUY_JOBS_URL, errorType: "network_error" },
      { sourceUrl: APPLY_GUY_REPOSITORY_URL, url: APPLY_GUY_RAW_README_URL, errorType: "network_error" },
    ]);
  });
});
