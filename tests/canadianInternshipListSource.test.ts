import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CANADIAN_INTERNSHIP_LIST_RAW_README_URL, CANADIAN_INTERNSHIP_LIST_README_URL, CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL, isCanadianInternshipListSource } from "../src/config/canadianInternshipListSource.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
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

const markdown = readFileSync(new URL("./fixtures/canadian-internship-list-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/Bobwillrule/Canadian-Internship-List";
const aliases = [
  CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL, CANADIAN_INTERNSHIP_LIST_README_URL, CANADIAN_INTERNSHIP_LIST_RAW_README_URL,
  `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/?utm_source=chatgpt.com`,
  `${CANADIAN_INTERNSHIP_LIST_README_URL}?ref=main`,
  `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/raw/refs/heads/main/README.md`,
  CANADIAN_INTERNSHIP_LIST_RAW_README_URL.replace("/main/", "/refs/heads/main/"),
];
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-canadian-internship-list-"));
  temporaryDirectories.push(directory);
  return directory;
}

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

async function repositoryGet(url: string, body = markdown): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return response(url, JSON.stringify({ default_branch: "main" }));
  if (url === `${apiBase}/contents/README.md?ref=main`) {
    return response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(body).toString("base64") }));
  }
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(text = markdown): PageSnapshot {
  return {
    requestedUrl: CANADIAN_INTERNSHIP_LIST_RAW_README_URL, url: CANADIAN_INTERNSHIP_LIST_RAW_README_URL, status: 200,
    contentType: "text/markdown", title: "Canadian Tech Internships 2027 | CS & Software Engineering",
    html: "", text, links: [], fetchedAt: "2026-10-15T09:00:00Z",
  };
}

describe("Bobwillrule Canadian Internship List source", () => {
  it("keeps one default and recurring identity, including historical saved README aliases", () => {
    expect(SOURCES.filter(isCanadianInternshipListSource)).toEqual([CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL]);
    const databasePath = join(temporaryDirectory(), "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of aliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    const legacy = new DatabaseSync(databasePath);
    try {
      legacy.prepare("INSERT INTO sources (url, created_at, is_configured) VALUES (?, ?, 1)")
        .run(CANADIAN_INTERNSHIP_LIST_README_URL, new Date().toISOString());
      expect(readConfiguredSourcesAtPath(databasePath).filter(isCanadianInternshipListSource)).toEqual([CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL]);
      expect(legacy.prepare("SELECT url FROM sources WHERE url = ?").get(CANADIAN_INTERNSHIP_LIST_README_URL)).toBeDefined();
    } finally { legacy.close(); }
    for (const unrelated of ["invalid URL", `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/blob/dev/README.md`, `${CANADIAN_INTERNSHIP_LIST_README_URL}?ref=dev`, `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/blob/main/docs/README.md`, "https://github.com/other/Canadian-Internship-List"]) {
      expect(isCanadianInternshipListSource(unrelated)).toBe(false);
    }
  });

  it.each(aliases)("routes %s through GitHub and retrieves only the current README", async (sourceUrl) => {
    const get = vi.fn((url: string) => repositoryGet(url));
    const router = new SourceAdapterRouter(resolveSettings(), new Logger("error"), { get } as unknown as HttpClient);
    expect(router.route(sourceUrl)?.name).toBe("GitHub");
    const result = await router.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [CANADIAN_INTERNSHIP_LIST_RAW_README_URL], failures: [] });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(9);
  });

  it("retains grouped employers, direct requisitions, locations, and published dates", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs).toHaveLength(9);
    expect(jobs.map(({ company }) => company)).toEqual(["Electronic Arts", "Electronic Arts", "Workday", "Magnet Forensics", "Databricks", "Databricks", "Khan Academy", "Google", "Closed Labs"]);
    expect(jobs[0]).toMatchObject({ jobId: "216287", postingDate: "Oct 14, 2026", applicationUrl: "https://jobs.ea.com/en_US/careers/JobDetail/Software-Engineer-Intern/216287" });
    expect(jobs[1]?.jobId).toBe("216225");
    expect(jobs[2]).toMatchObject({ jobId: "JR-0110806", locations: ["Toronto, ON, Canada", "Vancouver, BC, Canada"] });
    expect(jobs[3]?.locations).toEqual(["Waterloo, ON", "Ottawa, ON"]);
    expect(jobs[4]).toMatchObject({ jobId: "6865687002", applicationUrl: "https://boards.greenhouse.io/embed/job_app?token=6865687002" });
    expect(jobs[5]).toMatchObject({ jobId: "6865687003", applicationUrl: "https://boards.greenhouse.io/embed/job_app?token=6865687003" });
    expect(jobs[6]).toMatchObject({ title: "Software Engineer Intern", locations: ["Remote in Canada"] });
    expect(jobs[7]?.locations).toEqual(["Waterloo, ON, Canada", "Toronto, ON, Canada"]);
    expect(jobs[7]?.postingDate).toBeUndefined();
    for (const job of jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.applicationUrl).not.toMatch(/utm_|ref=|example\.com\/company/);
      expect(job.description).toContain("Listing data source: Bobwillrule/Canadian-Internship-List.");
    }
  });

  it("does not invent jobs from an empty README, closed rows, or unlinked rows", () => {
    expect(extractJobs(snapshot("# Canadian Tech Internships\nNo open roles."))).toEqual([]);
    expect(extractJobs(snapshot(markdown.replaceAll(/\[Apply\]\([^)]*\)/g, "Closed")))).toEqual([]);
    expect(extractJobs(snapshot("| Company | Role | Location | Apply | Posted |\n|---|---|---|---|---|\n| Example | Software Intern | Canada | — | — |"))).toEqual([]);
  });

  it("falls back to raw Markdown when the API is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === CANADIAN_INTERNSHIP_LIST_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, CANADIAN_INTERNSHIP_LIST_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(9);
  });

  it("attributes retrieval failures to the requested source and propagates cancellation", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const result = await adapter.collect(aliases[3]!);
    expect(result).toMatchObject({ snapshots: [], inventoryComplete: false, failures: [{ sourceUrl: aliases[3], url: CANADIAN_INTERNSHIP_LIST_RAW_README_URL }] });
    get.mockClear().mockImplementation(async () => { throw new CrawlCancelledError(); });
    await expect(adapter.collect(CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL)).rejects.toBeInstanceOf(CrawlCancelledError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("persists distinct requisitions and retains listings omitted by a later curated inventory", async () => {
    const directory = temporaryDirectory();
    const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false, perHostDelayMs: 0, retryCount: 0, cacheTtlMs: 0 });
    const options: ScoutRunOptions = { sources: [CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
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
        .toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
      expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 9 });
      expect(result.completedSourceUrls).toEqual([]);
      expect(result.jobs).toHaveLength(9);
      expect(new Set(result.jobs.map(({ internship }) => internship.id)).size).toBe(9);
      expect(result.jobs.every(({ internship }) => internship.sourceUrl === CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL)).toBe(true);
      expect(result.jobs.filter(({ internship }) => internship.company === "Databricks").map(({ internship }) => internship.applicationUrl)).toEqual([
        "https://boards.greenhouse.io/embed/job_app?token=6865687002", "https://boards.greenhouse.io/embed/job_app?token=6865687003",
      ]);
      database.persistRun(runId, result, 1);

      currentMarkdown = markdown.split("\n").filter((line) => !line.includes("6865687003")).join("\n");
      const secondRunId = database.startRun(options);
      const second = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(second.jobs).toHaveLength(8);
      database.persistRun(secondRunId, second, 1);
      const stored = database.getCrawlState(CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL);
      expect(stored).toHaveLength(9);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus === "open" && missCount === 0)).toBe(true);
    } finally { database.close(); }
  });
});
