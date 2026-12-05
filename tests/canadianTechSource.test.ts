import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CANADIAN_TECH_RAW_README_URL, CANADIAN_TECH_README_URL, CANADIAN_TECH_REPOSITORY_URL, isCanadianTechSource } from "../src/config/canadianTechSource.js";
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

const markdown = readFileSync(new URL("./fixtures/canadian-tech-readme.md", import.meta.url), "utf8");
const apiBase = "https://api.github.com/repos/negarprh/Canadian-Tech-Internships-2027";
const aliases = [CANADIAN_TECH_REPOSITORY_URL, CANADIAN_TECH_README_URL, CANADIAN_TECH_RAW_README_URL,
  `${CANADIAN_TECH_REPOSITORY_URL}/?utm_source=chatgpt.com`, `${CANADIAN_TECH_README_URL}?ref=main#readme`];
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-canadian-tech-"));
  temporaryDirectories.push(directory);
  return directory;
}

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, body, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {} };
}

async function repositoryGet(url: string, text = markdown): Promise<HttpResponseSnapshot> {
  if (url === apiBase) return response(url, JSON.stringify({ default_branch: "main" }));
  if (url === `${apiBase}/contents/README.md?ref=main`) {
    return response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(text).toString("base64") }));
  }
  throw new Error(`Unexpected request: ${url}`);
}

function snapshot(text = markdown): PageSnapshot {
  return {
    requestedUrl: CANADIAN_TECH_RAW_README_URL, url: CANADIAN_TECH_RAW_README_URL, status: 200,
    contentType: "text/markdown", title: "Canadian Tech Internships - 2027",
    html: `<pre>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>`, text,
    links: [], fetchedAt: "2026-10-15T05:00:00Z",
  };
}

describe("Canadian Tech Internships 2027 source", () => {
  it("normalizes current aliases into one recurring source, including saved README sources", () => {
    expect(SOURCES.filter(isCanadianTechSource)).toEqual([CANADIAN_TECH_REPOSITORY_URL]);
    const databasePath = join(temporaryDirectory(), "internships.db");
    const database = new InternshipDatabase(databasePath);
    try {
      for (const [index, alias] of aliases.entries()) {
        expect(normalizeCatalogSourceUrl(alias)).toBe(CANADIAN_TECH_REPOSITORY_URL);
        expect(database.configureSource(alias)).toMatchObject({ url: CANADIAN_TECH_REPOSITORY_URL, created: index === 0 });
      }
    } finally { database.close(); }
    const legacy = new DatabaseSync(databasePath);
    try {
      legacy.prepare("INSERT INTO sources (url, created_at, is_configured) VALUES (?, ?, 1)").run(CANADIAN_TECH_README_URL, new Date().toISOString());
      expect(readConfiguredSourcesAtPath(databasePath).filter(isCanadianTechSource)).toEqual([CANADIAN_TECH_REPOSITORY_URL]);
      expect(legacy.prepare("SELECT is_configured FROM sources WHERE url = ?").get(CANADIAN_TECH_README_URL)?.is_configured).toBe(1);
    } finally { legacy.close(); }
    for (const other of [
      `${CANADIAN_TECH_REPOSITORY_URL}/blob/main/README-2026.md`,
      `${CANADIAN_TECH_REPOSITORY_URL}/blob/main/CONTRIBUTING.md`,
      `${CANADIAN_TECH_REPOSITORY_URL}/blob/dev/README.md`, `${CANADIAN_TECH_README_URL}?ref=dev`,
      "https://github.com/other/Canadian-Tech-Internships-2027", "invalid URL",
    ]) expect(isCanadianTechSource(other)).toBe(false);
  });

  it.each(aliases)("routes %s through GitHub and retrieves only the 2027 README", async (sourceUrl) => {
    const get = vi.fn((url: string) => repositoryGet(url));
    const router = new SourceAdapterRouter(resolveSettings(), new Logger("error"), { get } as unknown as HttpClient);
    expect(router.route(sourceUrl)?.name).toBe("GitHub");
    const result = await router.collect(sourceUrl);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [CANADIAN_TECH_RAW_README_URL], failures: [] });
    expect(result.snapshots).toHaveLength(1);
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(6);
  });

  it("preserves companies after closed parents, separate requisitions, locations, dates and badge destinations", () => {
    const jobs = extractJobs(snapshot());
    expect(jobs.map(({ company }) => company)).toEqual([
      "Magnet Forensics", "Electronic Arts", "Electronic Arts", "Autodesk", "Unlinked Labs", "Magnet Forensics",
    ]);
    expect(jobs[0]).toMatchObject({
      title: "Software Developer Co-op (Winter 2027)", locations: ["Waterloo, ON", "Ottawa, ON"],
      postingDate: "Oct 10, 2026", applicationUrl: "https://jobs.lever.co/magnetforensics/6eba87dc-f110-47b2-8015-31311ca60f52",
    });
    expect(jobs[1]?.applicationUrl).not.toBe(jobs[2]?.applicationUrl);
    expect(jobs[4]).toMatchObject({ locations: ["Remote, Canada"], applicationUrl: "https://jobs.lever.co/unlinked-labs/backend-2027" });
    for (const job of jobs) {
      expect(job.postingUrl).toBe(job.applicationUrl);
      expect(job.applicationUrl).not.toMatch(/shields\.io|github|utm_/);
      expect(job.description).toContain("List section: 💼 2027 Internship Listings.");
    }
  });

  it("returns no synthetic job for empty inventories or unlinked/closed rows", () => {
    expect(extractJobs(snapshot("# Canadian Tech Internships 2027\nNo open roles.\n[2026 archive](README-2026.md)"))).toEqual([]);
    const closed = markdown.replaceAll(/\[!\[Apply\]\([^)]*\)\]\([^)]*\)|\[Apply\]\([^)]*\)/g, "Closed🔒");
    expect(extractJobs(snapshot(closed))).toEqual([]);
  });

  it("uses the raw current README when GitHub API access is rate limited", async () => {
    const get = vi.fn(async (url: string) => {
      if (url === apiBase) throw new HttpRequestError("Rate limited", 403, 0, "rate_limited", null, { "x-ratelimit-remaining": "0" });
      if (url === CANADIAN_TECH_RAW_README_URL) return response(url, markdown);
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(CANADIAN_TECH_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, CANADIAN_TECH_RAW_README_URL]);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [], retrievalMethod: "raw.githubusercontent.com" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(6);
  });

  it("attributes failures to the requested alias and propagates cancellation", async () => {
    const get = vi.fn(async () => { throw new HttpRequestError("Unavailable", 503, 0, "http_error"); });
    const adapter = new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient);
    const sourceUrl = aliases[3]!;
    expect(await adapter.collect(sourceUrl)).toMatchObject({ snapshots: [], inventoryComplete: false,
      failures: [{ sourceUrl, url: CANADIAN_TECH_RAW_README_URL, statusCode: 503 }] });
    get.mockClear().mockImplementation(async () => { throw new CrawlCancelledError(); });
    await expect(adapter.collect(sourceUrl)).rejects.toBeInstanceOf(CrawlCancelledError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("ingests distinct jobs, merges repeated links, and retains jobs omitted from later inventories", async () => {
    const directory = temporaryDirectory();
    const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"), respectRobotsTxt: false });
    const options: ScoutRunOptions = { sources: [CANADIAN_TECH_REPOSITORY_URL], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
    let currentMarkdown = markdown;
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation((url) => repositoryGet(url, currentMarkdown));
    const database = new InternshipDatabase(settings.databasePath);
    try {
      const runId = database.startRun(options);
      const result = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(get.mock.calls.map(([url]) => url)).toEqual([apiBase, `${apiBase}/contents/README.md?ref=main`]);
      expect(result.sourceResults[0]).toMatchObject({ completed: true, coverageComplete: false, status: "success", potentialPostingsInspected: 6 });
      expect(result.completedSourceUrls).toEqual([]);
      const jobs = result.sourceResults[0]!.jobs.map(({ internship }) => internship);
      expect(jobs).toHaveLength(5);
      expect(new Set(jobs.map(({ id }) => id)).size).toBe(5);
      expect(jobs.every(({ sourceUrl }) => sourceUrl === CANADIAN_TECH_REPOSITORY_URL)).toBe(true);
      database.persistRun(runId, result, 1);

      currentMarkdown = "# Canadian Tech Internships 2027\nNo open roles.";
      const secondRunId = database.startRun(options);
      const second = await new InternshipCrawler(settings, new Logger("error")).crawl(options.sources);
      expect(second.sourceResults[0]).toMatchObject({ status: "no_internships_found", coverageComplete: false, jobs: [] });
      database.persistRun(secondRunId, second, 1);
      const stored = database.getCrawlState(CANADIAN_TECH_REPOSITORY_URL);
      expect(stored).toHaveLength(5);
      expect(stored.every(({ availabilityStatus, missCount }) => availabilityStatus === "open" && missCount === 0)).toBe(true);
    } finally { database.close(); }
  });
});
