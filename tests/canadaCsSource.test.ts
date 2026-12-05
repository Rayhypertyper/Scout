import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CANADA_CS_RAW_README_URL, CANADA_CS_README_URL, CANADA_CS_REPOSITORY_URL, isCanadaCsSource } from "../src/config/canadaCsSource.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { SourceAdapterRouter } from "../src/crawler/adapters/router.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import type { PageSnapshot } from "../src/domain/types.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";
import { extractJobId } from "../src/utils/url.js";

const markdown = readFileSync(new URL("./fixtures/canada-cs-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/mazentalsam/Canada-CS-Internships-New-Grad";
const aliases = [CANADA_CS_REPOSITORY_URL, CANADA_CS_README_URL, CANADA_CS_RAW_README_URL,
  `${CANADA_CS_REPOSITORY_URL}/?utm_source=chatgpt.com`];
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

async function repositoryGet(url: string): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return response(url, JSON.stringify({ default_branch: "main" }));
  if (url === `${apiBase}/contents/README.md?ref=main`) {
    return response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(markdown).toString("base64") }));
  }
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(text = markdown): PageSnapshot {
  return {
    requestedUrl: CANADA_CS_RAW_README_URL, url: CANADA_CS_RAW_README_URL, status: 200,
    contentType: "text/markdown", title: "Canada Tech Internships 2027 & New Grad Jobs",
    html: `<pre>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>`, text,
    links: [], fetchedAt: "2026-10-15T05:00:00Z",
  };
}

describe("Canada CS GitHub source", () => {
  it("registers one default and recurring source across repository and README aliases", () => {
    expect(SOURCES.filter(isCanadaCsSource)).toEqual([CANADA_CS_REPOSITORY_URL]);
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-canada-cs-catalog-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of aliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(CANADA_CS_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: CANADA_CS_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter(isCanadaCsSource)).toEqual([CANADA_CS_REPOSITORY_URL]);
    expect(isCanadaCsSource(`${CANADA_CS_REPOSITORY_URL}/blob/main/CONTRIBUTING.md`)).toBe(false);
    expect(isCanadaCsSource(`${CANADA_CS_REPOSITORY_URL}/blob/dev/README.md`)).toBe(false);
    expect(isCanadaCsSource(`${CANADA_CS_README_URL}?ref=dev`)).toBe(false);
    expect(isCanadaCsSource("https://github.com/other/Canada-CS-Internships-New-Grad")).toBe(false);
    expect(isCanadaCsSource("invalid URL")).toBe(false);
  });

  it.each(aliases)("routes %s through GitHub and fetches only the current README", async (sourceUrl) => {
    const get = vi.fn(repositoryGet);
    const logger = new Logger("error");
    const router = new SourceAdapterRouter(resolveSettings(), logger, { get } as unknown as HttpClient);
    expect(router.route(sourceUrl)?.name).toBe("GitHub");
    const result = await router.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [CANADA_CS_RAW_README_URL], failures: [] });
    expect(result.snapshots).toHaveLength(1);
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(5);
  });

  it("parses both tables, grouped companies, posting dates and Pro destinations", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs).toHaveLength(5);
    expect(jobs.map(({ company }) => company)).toEqual(["Acme", "Acme", "Maple Labs", "Acme", "Acme"]);
    expect(jobs.map(({ title }) => title)).toEqual([
      "Software Engineering Intern (Summer 2027)", "Software Engineering Intern (Summer 2027)",
      "Data Science Co-op", "Software Engineer - New Grad", "Junior Software Developer",
    ]);
    expect(jobs.map(({ jobId }) => jobId)).toEqual(["475152", "475153", "462921", "475161", "475162"]);
    expect(jobs[0]).toMatchObject({ postingDate: "Oct 14", applicationUrl: "https://csjobs.ca/jobs/475152/software-engineering-intern-at-acme" });
    expect(jobs[2]).toMatchObject({ locations: ["Vancouver, BC / Toronto, ON"], postingDate: "Oct 13", applicationUrl: "https://csjobs.ca/jobs/462921/data-science-co-op-at-maple-labs" });
    expect(jobs[2]?.description).toContain("List section: 🎓 Internships & Co-ops.");
    expect(jobs[3]?.description).toContain("List section: 🚀 New Grad & Junior Roles.");
    for (const job of jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.applicationUrl).not.toMatch(/companies|utm_/);
      expect(job.description).not.toMatch(/sponsor|visa/);
    }
  });

  it("uses the stable csjobs.ca ID for slugged and un-slugged listing aliases", () => {
    expect(extractJobId("https://csjobs.ca/jobs/475152/software-engineering-intern-at-acme")).toBe("475152");
    expect(extractJobId("https://csjobs.ca/jobs/475152")).toBe("475152");
    expect(extractJobId("https://csjobs.ca/jobs/475153/software-engineering-intern-at-acme?utm_source=github")).toBe("475153");
  });

  it("does not reinterpret an empty or removed table as a generic job", () => {
    expect(extractJobs(snapshot("# Canada Tech Internships\nNo open roles."))).toEqual([]);
    expect(extractJobs(snapshot(markdown.split("## 🚀")[0]!.replaceAll(/\[Apply\]\([^)]*\)|\[✨ Pro\]\([^)]*\)/g, "Closed")))).toEqual([]);
  });

  it("recovers from API rate limits through the raw README without crawling csjobs.ca", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === CANADA_CS_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(CANADA_CS_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, CANADA_CS_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(5);
  });

  it("attributes retrieval failures to the configured source", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(CANADA_CS_REPOSITORY_URL);
    expect(result).toMatchObject({ snapshots: [], inventoryComplete: false, failures: [{ sourceUrl: CANADA_CS_REPOSITORY_URL, url: CANADA_CS_RAW_README_URL }] });
  });

  it("propagates cancellation without attempting alternate requests", async () => {
    const get = vi.fn(async () => { throw new CrawlCancelledError(); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    await expect(adapter.collect(CANADA_CS_REPOSITORY_URL)).rejects.toBeInstanceOf(CrawlCancelledError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("ingests distinct internship requisitions while preserving existing eligibility and lifecycle rules", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-canada-cs-crawl-"));
    temporaryDirectories.push(directory);
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(repositoryGet);
    const crawler = new InternshipCrawler(resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false }), new Logger("error"));
    const result = await crawler.crawl([CANADA_CS_REPOSITORY_URL]);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 5 });
    expect(result.completedSourceUrls).toEqual([]);
    const jobs = result.sourceResults[0]!.jobs.map(({ internship }) => internship);
    expect(jobs.map(({ jobId }) => jobId)).toEqual(["475152", "475153", "462921"]);
    expect(new Set(jobs.map(({ id }) => id)).size).toBe(3);
    expect(jobs.every(({ sourceUrl }) => sourceUrl === CANADA_CS_REPOSITORY_URL)).toBe(true);
    expect(jobs.every(({ sponsorshipInformation }) => sponsorshipInformation === null)).toBe(true);
  });
});
