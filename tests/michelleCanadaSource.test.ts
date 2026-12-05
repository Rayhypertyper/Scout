import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MICHELLE_CANADA_BRANCH, MICHELLE_CANADA_OFFSEASON_README_URL,
  MICHELLE_CANADA_RAW_OFFSEASON_README_URL, MICHELLE_CANADA_RAW_README_URL,
  MICHELLE_CANADA_README_URL, MICHELLE_CANADA_REPOSITORY_URL, isMichelleCanadaSource,
} from "../src/config/michelleCanadaSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { SOURCES } from "../src/config/sources.js";
import { SourceAdapterRouter } from "../src/crawler/adapters/router.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import type { PageSnapshot, ScoutRunOptions } from "../src/domain/types.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";

const markdown = readFileSync(new URL("./fixtures/michelle-canada-readme.md", import.meta.url), "utf8");
const offseasonMarkdown = readFileSync(new URL("./fixtures/michelle-canada-offseason-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/michelleokolie/canada-tech-internships-summer-2027";
const readmeApiUrl = `${apiBase}/contents/README.md?ref=${MICHELLE_CANADA_BRANCH}`;
const offseasonApiUrl = `${apiBase}/contents/OFFSEASON_README.md?ref=${MICHELLE_CANADA_BRANCH}`;
const aliases = [
  MICHELLE_CANADA_REPOSITORY_URL, MICHELLE_CANADA_README_URL, MICHELLE_CANADA_RAW_README_URL,
  MICHELLE_CANADA_OFFSEASON_README_URL, MICHELLE_CANADA_RAW_OFFSEASON_README_URL,
  `${MICHELLE_CANADA_REPOSITORY_URL}/?utm_source=chatgpt.com`,
  `${MICHELLE_CANADA_README_URL}?ref=${MICHELLE_CANADA_BRANCH}&utm_source=chatgpt.com`,
];
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-michelle-canada-"));
  temporaryDirectories.push(directory);
  return directory;
}

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

function repositoryGet(url: string, currentMarkdown = markdown): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return Promise.resolve(response(url, JSON.stringify({ default_branch: MICHELLE_CANADA_BRANCH })));
  const text = url === readmeApiUrl ? currentMarkdown : url === offseasonApiUrl ? offseasonMarkdown : null;
  if (text !== null) return Promise.resolve(response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(text).toString("base64") })));
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(text = markdown, url = MICHELLE_CANADA_RAW_README_URL): PageSnapshot {
  return {
    requestedUrl: url, url, status: 200, contentType: "text/markdown", title: "Canada Tech Internships",
    html: "", text, links: [], fetchedAt: "2026-10-15T05:00:00Z",
  };
}

describe("Michelle Okolie Canada internship source", () => {
  it("registers all published seasonal URLs as one default and recurring source", () => {
    expect(SOURCES.filter(isMichelleCanadaSource)).toEqual([MICHELLE_CANADA_REPOSITORY_URL]);
    const databasePath = join(temporaryDirectory(), "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of aliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(MICHELLE_CANADA_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: MICHELLE_CANADA_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    expect(readConfiguredSourcesAtPath(databasePath).filter(isMichelleCanadaSource)).toEqual([MICHELLE_CANADA_REPOSITORY_URL]);
    for (const unrelated of [
      "invalid URL", `${MICHELLE_CANADA_REPOSITORY_URL}/blob/main/README.md`,
      `${MICHELLE_CANADA_REPOSITORY_URL}/blob/${MICHELLE_CANADA_BRANCH}/CONTRIBUTING.md`,
      `${MICHELLE_CANADA_README_URL}?ref=dev`, "https://github.com/other/canada-tech-internships-summer-2027",
    ]) expect(isMichelleCanadaSource(unrelated)).toBe(false);
  });

  it.each(aliases)("routes %s through GitHub and reads only the two seasonal tables", async (sourceUrl) => {
    const get = vi.fn((url: string) => repositoryGet(url));
    const router = new SourceAdapterRouter(resolveSettings(), new Logger("error"), { get } as unknown as HttpClient);
    expect(router.route(sourceUrl)?.name).toBe("GitHub");
    const result = await router.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, readmeApiUrl, offseasonApiUrl]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalUrls: [MICHELLE_CANADA_RAW_README_URL, MICHELLE_CANADA_RAW_OFFSEASON_README_URL] });
    expect(result.snapshots.flatMap(extractJobs)).toHaveLength(6);
  });

  it("parses HTML and Markdown badges, grouped employers, locations and source dates", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs.map(({ company }) => company)).toEqual(["AMD", "AMD", "Google", "Maple Labs", "Marketing Co"]);
    expect(jobs[0]).toMatchObject({
      title: "Software Engineering Intern/Co-Op", locations: ["Calgary, AB", "Vancouver, BC", "Markham, ON"],
      postingDate: "Sep 09", applicationUrl: "https://careers.amd.com/careers-home/jobs/91366",
    });
    expect(jobs[1]?.applicationUrl).toBe("https://careers.amd.com/careers-home/jobs/91359");
    expect(jobs[2]?.locations).toEqual(["Waterloo, ON", "Montreal, QC", "Toronto, ON"]);
    expect(jobs.every(({ applicationUrl, postingUrl }) => applicationUrl === postingUrl && !/utm_|imgur/.test(applicationUrl ?? ""))).toBe(true);
    expect(extractJobs(snapshot(offseasonMarkdown, MICHELLE_CANADA_RAW_OFFSEASON_README_URL))).toMatchObject([{
      company: "Winter Data", title: "Data Engineering Co-op (Winter 2027)", locations: ["Ottawa, ON"], postingDate: "Sep 10",
    }]);
  });

  it("does not turn empty inventories or closed and unlinked rows into generic jobs", () => {
    expect(extractJobs(snapshot("# Canada Tech Internships\nNo open roles."))).toEqual([]);
    expect(extractJobs(snapshot(offseasonMarkdown.split("| ↳")[0], MICHELLE_CANADA_RAW_OFFSEASON_README_URL))).toEqual([]);
    expect(extractJobs(snapshot(markdown.replaceAll(/<a\b[^>]*>.*?<\/a>|\[!\[Apply\].*?\)\]\([^)]*\)|\[Apply\]\([^)]*\)/g, "🔒")))).toEqual([]);
  });

  it("falls back to raw files on the published branch when the API is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === MICHELLE_CANADA_RAW_README_URL) return response(url, markdown);
      if (url === MICHELLE_CANADA_RAW_OFFSEASON_README_URL) return response(url, offseasonMarkdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(MICHELLE_CANADA_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, MICHELLE_CANADA_RAW_README_URL, MICHELLE_CANADA_RAW_OFFSEASON_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(result.snapshots.flatMap(extractJobs)).toHaveLength(6);
  });

  it("retains summer listings when off-season retrieval fails and attributes the failure to the configured source", async () => {
    const sourceUrl = `${MICHELLE_CANADA_REPOSITORY_URL}?utm_source=chatgpt.com`;
    const get = vi.fn((url: string) => {
      if (url === offseasonApiUrl || url === MICHELLE_CANADA_RAW_OFFSEASON_README_URL) throw new HttpRequestError("Unavailable", 503, 0, "http_error");
      return repositoryGet(url);
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(sourceUrl);
    expect(result.snapshots).toHaveLength(1);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [{ sourceUrl, url: MICHELLE_CANADA_RAW_OFFSEASON_README_URL, statusCode: 503 }] });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(5);
  });

  it("propagates cancellation without trying alternate requests", async () => {
    const get = vi.fn(async () => { throw new CrawlCancelledError(); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    await expect(adapter.collect(MICHELLE_CANADA_REPOSITORY_URL)).rejects.toBeInstanceOf(CrawlCancelledError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("ingests distinct internship requisitions from both seasons and retains missing historical listings", async () => {
    const directory = temporaryDirectory();
    const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false });
    const options: ScoutRunOptions = { sources: [MICHELLE_CANADA_REPOSITORY_URL], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    let currentMarkdown = markdown.replace("| Marketing Co", "| Permanent Co | Software Engineer - New Grad | Toronto, ON | [Apply](https://job-boards.greenhouse.io/permanent/jobs/450024) | Sep 09 |\n| Marketing Co");
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation((url: string) => repositoryGet(url, currentMarkdown));
    const database = new InternshipDatabase(settings.databasePath);
    try {
      const runId = database.startRun(options);
      const result = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, readmeApiUrl, offseasonApiUrl]);
      expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 7 });
      expect(result.completedSourceUrls).toEqual([]);
      const jobs = result.jobs.map(({ internship }) => internship);
      expect(jobs).toHaveLength(6);
      expect(new Set(jobs.map(({ id }) => id)).size).toBe(6);
      expect(jobs.some(({ company }) => company === "Permanent Co")).toBe(false);
      expect(jobs.every(({ sourceUrl, sponsorshipInformation }) => sourceUrl === MICHELLE_CANADA_REPOSITORY_URL && sponsorshipInformation === null)).toBe(true);
      database.persistRun(runId, result, 1);

      currentMarkdown = markdown.split("\n").filter((line) => !line.includes("/91366?")).join("\n");
      // Keep the remaining grouped AMD role associated with its employer.
      currentMarkdown = currentMarkdown.replace("| ↳ | Software Engineering Intern/Co-Op", "| AMD | Software Engineering Intern/Co-Op");
      const secondRunId = database.startRun(options);
      const second = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(second.jobs).toHaveLength(5);
      database.persistRun(secondRunId, second, 1);
      const stored = database.getCrawlState(MICHELLE_CANADA_REPOSITORY_URL);
      expect(stored).toHaveLength(6);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus === "open" && missCount === 0)).toBe(true);
    } finally { database.close(); }
  });
});
