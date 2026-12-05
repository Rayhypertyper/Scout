import * as listingDestinations from "../src/deduplication/destinations.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { GRIND_CANADA_RAW_README_URL, GRIND_CANADA_README_URL, GRIND_CANADA_REPOSITORY_URL, isGrindCanadaSource } from "../src/config/grindCanadaSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { SOURCES } from "../src/config/sources.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import type { PageSnapshot, ScoutRunOptions } from "../src/domain/types.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";

const markdown = readFileSync(new URL("./fixtures/grind-canada-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/grind-fyi/Software-Internships-Canada";
const sourceAliases = [GRIND_CANADA_REPOSITORY_URL, GRIND_CANADA_README_URL, GRIND_CANADA_RAW_README_URL, `${GRIND_CANADA_REPOSITORY_URL}/?utm_source=chatgpt.com`];
const temporaryDirectories: string[] = [];

// Fixture redirect tokens are not live public application links.
beforeEach(() => { vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect").mockImplementation(async (url) => url); });

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

function repositoryGet(url: string, body = markdown): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return Promise.resolve(response(url, JSON.stringify({ default_branch: "master" })));
  if (url === `${apiBase}/contents/README.md?ref=master`) {
    return Promise.resolve(response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(body).toString("base64") })));
  }
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(text = markdown): PageSnapshot {
  return {
    requestedUrl: GRIND_CANADA_RAW_README_URL, url: GRIND_CANADA_RAW_README_URL,
    status: 200, contentType: "text/markdown", title: "Software Engineering Internships in Canada",
    html: "", text, links: [], fetchedAt: "2026-10-15T05:00:00Z",
  };
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-grind-canada-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("Grind Canada internship source", () => {
  it("registers one recurring identity for the repository and published README aliases", () => {
    expect(SOURCES).toContain(GRIND_CANADA_REPOSITORY_URL);
    const databasePath = join(temporaryDirectory(), "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of sourceAliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(GRIND_CANADA_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: GRIND_CANADA_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter(isGrindCanadaSource)).toEqual([GRIND_CANADA_REPOSITORY_URL]);
    for (const unrelated of ["invalid URL", "https://github.com/grind-fyi/Software-NewGrad-Canada", `${GRIND_CANADA_REPOSITORY_URL}/blob/master/archive.md`, "https://grind.fyi/jobs/software/canada/internships"]) {
      expect(isGrindCanadaSource(unrelated)).toBe(false);
    }
  });

  it.each(sourceAliases)("retrieves only the published master README for %s", async (sourceUrl) => {
    const get = vi.fn((url: string) => repositoryGet(url));
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    expect(adapter.canHandle(sourceUrl)).toBe(true);
    const result = await adapter.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=master`]);
    expect(result).toMatchObject({ retrievalUrls: [GRIND_CANADA_RAW_README_URL], inventoryComplete: false, failures: [] });
    expect(result.snapshots).toHaveLength(1);
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(5);
    expect(result.notes.join(" ")).toContain("capped recent-postings");
  });

  it("parses both tables with the empty tier column and preserves redirect identity and source metadata", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs).toHaveLength(5);
    expect(jobs.map(({ company }) => company)).toEqual(["Acme", "Acme", "Maple Labs", "Acme", "Research Labs"]);
    expect(jobs.map(({ applicationUrl }) => applicationUrl)).toEqual([
      "https://grind.fyi/j?t=acme_ONE-123", "https://grind.fyi/j?t=acme_TWO-456",
      "https://grind.fyi/j?t=maple_THREE-789", "https://grind.fyi/j?t=acme_ONE-123",
      "https://grind.fyi/j?t=research_FOUR-101",
    ]);
    expect(jobs[0]?.locations).toEqual(["Canada", "United States"]);
    expect(jobs[2]).toMatchObject({ title: "Backend Developer Co-op | Winter 2027", locations: ["Quebec City, Quebec, Canada", "Montreal, Quebec, Canada"] });
    expect(jobs[0]?.jobId).toBe(jobs[3]?.jobId);
    expect(jobs[0]?.jobId).not.toBe(jobs[1]?.jobId);
    expect(jobs[0]?.description).toContain("List section: 🔥 Top Companies.");
    expect(jobs[2]?.description).toContain("List section: All Postings.");
    expect(jobs[0]?.description).toContain("Source extracted: 2026-10-14.");
    for (const job of jobs) {
      expect(job.sourceProvider).toBe("grind-canada");
      expect(job.jobId).toMatch(/^grind:[a-f0-9]{24}$/);
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.postingDate).toBeUndefined();
      expect(job.description).toContain(`Listing data source: grind.fyi (${GRIND_CANADA_REPOSITORY_URL}).`);
    }
  });

  it("does not fabricate a listing from an empty README or rows without application links", () => {
    expect(extractJobs(snapshot("# Software Engineering Internships in Canada\n[Get the app](https://grind.fyi/download)"))).toEqual([]);
    expect(extractJobs(snapshot("| | Company | Role | Location | Extracted |\n|:-:|---|---|---|---|\n| | Broken Labs | Software Engineering Intern | Canada | 2026-10-09 |"))).toEqual([]);
  });

  it("falls back to the master raw README when the GitHub API is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === GRIND_CANADA_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(GRIND_CANADA_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, GRIND_CANADA_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(5);
  });

  it("reports transport failures against the configured repository", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(GRIND_CANADA_REPOSITORY_URL);
    expect(result.snapshots).toEqual([]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [{ sourceUrl: GRIND_CANADA_REPOSITORY_URL, url: GRIND_CANADA_RAW_README_URL, statusCode: 503 }] });
  });

  it("ingests distinct redirects, merges repeated links, and retains jobs that leave the capped inventory", async () => {
    const directory = temporaryDirectory();
    const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false, perHostDelayMs: 0, retryCount: 0, cacheTtlMs: 0 });
    const options: ScoutRunOptions = { sources: [GRIND_CANADA_REPOSITORY_URL], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    let currentMarkdown = markdown;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const result = await repositoryGet(url, currentMarkdown);
      return new Response(result.body, { status: 200, headers: { "content-type": "application/json" } });
    });
    const database = new InternshipDatabase(settings.databasePath);
    try {
      const runId = database.startRun(options);
      const result = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(fetchMock.mock.calls.map(([input]) => typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url))
        .toEqual([apiBase, `${apiBase}/contents/README.md?ref=master`]);
      expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 5 });
      expect(result.completedSourceUrls).toEqual([]);
      const jobs = result.sourceResults[0]!.jobs.map(({ internship }) => internship);
      expect(jobs).toHaveLength(4);
      expect(new Set(jobs.map(({ id }) => id)).size).toBe(4);
      expect(jobs.every(({ sourceUrl, postingDate }) => sourceUrl === GRIND_CANADA_REPOSITORY_URL && postingDate === null)).toBe(true);
      database.persistRun(runId, result, 1);

      currentMarkdown = markdown.split("\n").filter((line) => !line.includes("t=acme_ONE-123")).join("\n");
      const secondRunId = database.startRun(options);
      const second = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(second.jobs).toHaveLength(3);
      database.persistRun(secondRunId, second, 1);
      const stored = database.getCrawlState(GRIND_CANADA_REPOSITORY_URL);
      expect(stored).toHaveLength(4);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus === "unknown" && missCount === 0)).toBe(true);
    } finally { database.close(); }
  });
});
