import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { PERSONAL_EDITION_CONFIG } from "../src/config/edition.js";
import { SOURCES } from "../src/config/sources.js";
import {
  getZapplySource, isZapplySource, ZAPPLY_CANADA_RAW_README_URL, ZAPPLY_CANADA_README_URL,
  ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_REPOSITORY_URL,
} from "../src/config/zapplySource.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { extractJobs } from "../src/extractors/index.js";
import { filterInternships } from "../src/output/filter.js";
import { Logger } from "../src/utils/logger.js";
import * as listingDestinations from "../src/deduplication/destinations.js";

const markdown = readFileSync(new URL("./fixtures/zapply-canada-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/zapplyjobs/Canada-Internships-2027";
const sourceAliases = [
  ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_CANADA_README_URL, ZAPPLY_CANADA_RAW_README_URL,
  `${ZAPPLY_CANADA_REPOSITORY_URL}?utm_source=chatgpt.com`,
  `${ZAPPLY_CANADA_RAW_README_URL}?utm_source=chatgpt.com#listings`,
];
const temporaryDirectories: string[] = [];

beforeEach(() => {
  vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect").mockImplementation(async (url) =>
    `https://careers.example.com/jobs/${new URL(url).pathname.split("/").at(-1)!}`);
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

describe("Zapply Canada internship source", () => {
  it("registers Canada aliases as one recurring source separate from the general inventory", () => {
    expect(SOURCES).toContain(ZAPPLY_CANADA_REPOSITORY_URL);
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-zapply-canada-catalog-"));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of sourceAliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(ZAPPLY_CANADA_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: ZAPPLY_CANADA_REPOSITORY_URL, created: index === 0 });
      }
      expect(database.configureSource(ZAPPLY_REPOSITORY_URL)).toMatchObject({ url: ZAPPLY_REPOSITORY_URL, created: true });
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter(isZapplySource)).toEqual([ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_REPOSITORY_URL]);
    expect(getZapplySource(`${ZAPPLY_CANADA_REPOSITORY_URL}/blob/main/llms.txt`)).toBeNull();
    expect(getZapplySource("https://github.com/zapplyjobs/Canada-Jobs-2027")).toBeNull();
  });

  it.each(sourceAliases)("fetches only the Canada README for %s", async (sourceUrl) => {
    const get = vi.fn(repositoryGet);
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    expect(adapter.canHandle(sourceUrl)).toBe(true);
    const result = await adapter.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [ZAPPLY_CANADA_RAW_README_URL], failures: [] });
    expect(result.snapshots).toHaveLength(1);
    expect(result.notes.join(" ")).toContain("rolling two-week");
    const jobs = extractJobs(result.snapshots[0]!);
    expect(jobs).toHaveLength(7);
    expect(jobs.map(({ company }) => company)).toEqual(["Acme", "Acme", "Acme", "Maple Labs", "Cedar Labs", "Spruce Labs", "Birch Labs"]);
    expect(jobs[0]).toMatchObject({
      locations: ["Toronto, ON"], postingDate: "1d", sourceProvider: "zapply",
      applicationUrl: "https://zapply.jobs/l/d/greenhouse-acme-201?s=gh-canada-internships-2027",
    });
    expect(jobs.map(({ description }) => /List section: (.*?)\./.exec(description ?? "")?.[1])).toEqual([
      "💻 Software Engineering", "💻 Software Engineering", "💻 Software Engineering", "⚙️ Hardware & Systems",
      "🔬 Data Science & Analytics", "🤖 AI / ML", "🛠️ Operations & Support",
    ]);
    for (const job of jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.applicationUrl).toContain("?s=gh-canada-internships-2027");
      expect(job.description).toContain(`Listing data source: Zapply (${ZAPPLY_CANADA_REPOSITORY_URL})`);
      expect(job.description).not.toMatch(/sponsor/i);
    }
  });

  it("uses the Canada raw README when API access is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === ZAPPLY_CANADA_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(ZAPPLY_CANADA_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, ZAPPLY_CANADA_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(7);
  });

  it("keeps retrieval failures attached to the Canada source", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(ZAPPLY_CANADA_REPOSITORY_URL);
    expect(result.snapshots).toEqual([]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [{ sourceUrl: ZAPPLY_CANADA_REPOSITORY_URL, url: ZAPPLY_CANADA_RAW_README_URL }] });
  });

  it("ingests distinct Canada listings with incomplete coverage and applies personal output filters", async () => {
    const directory = mkdtempSync(join(tmpdir(), "internshipmatic-zapply-canada-crawl-"));
    temporaryDirectories.push(directory);
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(repositoryGet);
    const crawler = new InternshipCrawler(resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false }), new Logger("error"));
    const result = await crawler.crawl([ZAPPLY_CANADA_REPOSITORY_URL]);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 7 });
    expect(result.completedSourceUrls).toEqual([]);
    const jobs = result.sourceResults[0]!.jobs.map(({ internship }) => internship);
    expect(jobs).toHaveLength(7);
    expect(new Set(jobs.map(({ id }) => id)).size).toBe(7);
    expect(jobs.every(({ sourceUrl }) => sourceUrl === ZAPPLY_CANADA_REPOSITORY_URL)).toBe(true);
    expect(jobs.every(({ sponsorshipInformation }) => sponsorshipInformation === null)).toBe(true);
    expect(jobs.every(({ applicationUrl, postingUrl }) => applicationUrl.startsWith("https://careers.example.com/jobs/") && postingUrl === applicationUrl)).toBe(true);
    const visibleJobs = filterInternships(jobs, { minScore: 0, newOnly: false, categories: [] }, PERSONAL_EDITION_CONFIG);
    expect(visibleJobs).toContainEqual(expect.objectContaining({ title: "Software Engineering Intern - Summer 2027" }));
    expect(visibleJobs.some(({ title }) => /new grad/i.test(title))).toBe(false);
  });
});
