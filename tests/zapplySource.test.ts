import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { isZapplySource, ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_RAW_README_URL, ZAPPLY_README_URL, ZAPPLY_REPOSITORY_URL } from "../src/config/zapplySource.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { extractJobs } from "../src/extractors/index.js";
import type { PageSnapshot } from "../src/domain/types.js";
import { Logger } from "../src/utils/logger.js";
import * as listingDestinations from "../src/deduplication/destinations.js";

const markdown = readFileSync(new URL("./fixtures/zapply-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/zapplyjobs/Internships-2027";
const temporaryDirectories: string[] = [];
const sourceAliases = [ZAPPLY_REPOSITORY_URL, ZAPPLY_README_URL, ZAPPLY_RAW_README_URL, `${ZAPPLY_REPOSITORY_URL}?utm_source=chatgpt.com`];

beforeEach(() => {
  vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect").mockImplementation(async (url) => {
    const id = new URL(url).pathname.split("/").at(-1)!;
    return `https://careers.example.com/jobs/${id}`;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

function repositoryGet(url: string): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return Promise.resolve(response(url, JSON.stringify({ default_branch: "main" })));
  if (url === `${apiBase}/contents/README.md?ref=main`) {
    return Promise.resolve(response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(markdown).toString("base64") })));
  }
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(): PageSnapshot {
  return {
    requestedUrl: ZAPPLY_RAW_README_URL, url: ZAPPLY_RAW_README_URL, status: 200,
    contentType: "text/markdown", title: "Internships 2027", html: "", text: markdown,
    links: [], fetchedAt: "2026-10-15T05:00:00Z",
  };
}

describe("Zapply internship source", () => {
  it("registers one recurring source for repository and README aliases", () => {
    expect(SOURCES).toContain(ZAPPLY_REPOSITORY_URL);
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-zapply-catalog-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of sourceAliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(ZAPPLY_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: ZAPPLY_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter(isZapplySource)).toEqual([ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_REPOSITORY_URL]);
    expect(isZapplySource("https://github.com/zapplyjobs/New-Grad-Jobs-2027")).toBe(false);
    expect(isZapplySource("https://github.com/zapplyjobs/Internships-2027/blob/main/CONTRIBUTORS.md")).toBe(false);
    expect(isZapplySource("invalid URL")).toBe(false);
  });

  it.each(sourceAliases)("fetches only the published README for %s", async (sourceUrl) => {
    const get = vi.fn(repositoryGet);
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    expect(adapter.canHandle(sourceUrl)).toBe(true);
    const result = await adapter.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [ZAPPLY_RAW_README_URL], failures: [] });
    expect(result.snapshots).toHaveLength(1);
    expect(result.notes.join(" ")).toContain("rolling two-week");
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(3);
  });

  it("parses all collapsed tables, strips bold names, and retains each image-button destination", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs).toHaveLength(3);
    expect(jobs.map(({ company }) => company)).toEqual(["Acme", "Acme", "Maple Labs"]);
    expect(jobs.map(({ applicationUrl }) => applicationUrl)).toEqual([
      "https://zapply.jobs/l/d/greenhouse-acme-123?s=gh-internships-2027",
      "https://zapply.jobs/l/d/greenhouse-acme-124?s=gh-internships-2027",
      "https://zapply.jobs/l/d/ashby-maple-labs-892bb150-8c98-47f4-a8b6-93633ecb2ea7?s=gh-internships-2027",
    ]);
    expect(jobs[0]).toMatchObject({ locations: ["San Francisco, CA"], postingDate: "23m", sourceProvider: "zapply" });
    expect(jobs[0]?.description).toContain("List section: 💻 Software Engineering.");
    expect(jobs[2]?.description).toContain("List section: 📊 Data Science & AI.");
    for (const job of jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.description).toContain(`Listing data source: Zapply (${ZAPPLY_REPOSITORY_URL})`);
      expect(job.description).not.toMatch(/sponsor/i);
    }
  });

  it("uses the raw README when GitHub API access is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === ZAPPLY_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(ZAPPLY_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, ZAPPLY_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(3);
  });

  it("reports retrieval failures against the configured repository", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(ZAPPLY_REPOSITORY_URL);
    expect(result.snapshots).toEqual([]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [{ sourceUrl: ZAPPLY_REPOSITORY_URL, url: ZAPPLY_RAW_README_URL }] });
  });

  it("ingests distinct requisitions without closing jobs that age out of the rolling window", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-zapply-crawl-"));
    temporaryDirectories.push(directory);
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(repositoryGet);
    const crawler = new InternshipCrawler(resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false }), new Logger("error"));
    const result = await crawler.crawl([ZAPPLY_REPOSITORY_URL]);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 3 });
    expect(result.completedSourceUrls).toEqual([]);
    const jobs = result.sourceResults[0]!.jobs.map(({ internship }) => internship);
    expect(jobs).toHaveLength(3);
    expect(new Set(jobs.map(({ id }) => id)).size).toBe(3);
    expect(jobs.every(({ sourceUrl }) => sourceUrl === ZAPPLY_REPOSITORY_URL)).toBe(true);
    expect(jobs.every(({ sponsorshipInformation }) => sponsorshipInformation === null)).toBe(true);
    expect(jobs.every(({ applicationUrl, postingUrl, qualificationDetails }) => applicationUrl.startsWith("https://careers.example.com/jobs/")
      && postingUrl === applicationUrl && qualificationDetails.applicationUrl === applicationUrl)).toBe(true);
  });

  it("retains unresolved Zapply listings for the Apply search fallback without marking them closed", async () => {
    vi.mocked(listingDestinations.resolveOpaqueApplicationRedirect).mockImplementation(async (url) => url);
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-zapply-unresolved-"));
    temporaryDirectories.push(directory);
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(repositoryGet);
    const crawler = new InternshipCrawler(resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false }), new Logger("error"));
    const result = await crawler.crawl([ZAPPLY_REPOSITORY_URL]);
    expect(result.jobs.length).toBeGreaterThan(0);
    expect(result.jobs.every(({ internship }) => internship.availabilityStatus === "unknown"
      && internship.applicationUrl.startsWith("https://zapply.jobs/"))).toBe(true);
    expect(result.closedPages).toEqual([]);
  });
});
