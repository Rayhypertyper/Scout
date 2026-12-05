import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { LEVELS_FYI_SOURCE_URL, isLevelsFyiSource, levelsFyiSourceUrl } from "../src/config/levelsFyiSource.js";
import { normalizeCatalogSourceUrl, readConfiguredSourcesAtPath } from "../src/config/sourceCatalog.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { BrowserManager } from "../src/crawler/browser.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { LevelsFyiClient, levelsFyiLocationMatches } from "../src/crawler/levelsFyi.js";
import { LevelsFyiBrowserClient } from "../src/crawler/levelsFyiBrowser.js";
import { LEVELS_FYI_CAPTURE_FILENAME } from "../src/crawler/levelsFyiCapture.js";
import { InternshipDatabase } from "../src/database/db.js";
import type { ScoutRunOptions } from "../src/domain/types.js";
import { Logger } from "../src/utils/logger.js";
import { isAggregatorUrl } from "../src/utils/url.js";

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(url: string, value: unknown): HttpResponseSnapshot {
  return { requestedUrl: url, url, status: 200, body: JSON.stringify(value), contentType: "application/json", attempts: 1, fromCache: false, headers: {} };
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function job(id: string, date = "2026-10-14T12:00:00Z") {
  return {
    id, title: `Software Engineering Intern - ${id}`, locations: ["Toronto, Ontario, Canada"],
    applicationUrl: `https://job-boards.greenhouse.io/acme/jobs/${id}`, postingDate: date, expiryDate: null as string | null,
  };
}

function company(slug: string, jobs: ReturnType<typeof job>[]) {
  return { companyName: `Acme ${slug}`, companySlug: slug, jobs };
}

function detail(row: ReturnType<typeof job>) {
  return { ...row, description: "<p>Join our software engineering internship team and build backend services in Python and TypeScript.</p><h2>Requirements</h2><ul><li>Currently pursuing a bachelor's degree in computer science.</li><li>Experience with software development, Git, and SQL.</li></ul>" };
}

function client(get: (url: string) => Promise<HttpResponseSnapshot>) {
  return new LevelsFyiClient({ get } as HttpClient, async () => {});
}

function setup(overrides: Parameters<typeof resolveSettings>[0] = {}) {
  const directory = mkdtempSync(join(tmpdir(), "internshipmatic-levels-fyi-"));
  directories.push(directory);
  const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "crawl.db"), respectRobotsTxt: false, maxPagesPerSource: 1, maxDepth: 0, ...overrides });
  const options: ScoutRunOptions = { sources: [LEVELS_FYI_SOURCE_URL], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
  const database = new InternshipDatabase(settings.databasePath);
  const run = async (sources = options.sources) => {
    const runId = database.startRun(options);
    const crawler = new InternshipCrawler(settings, new Logger("error"));
    // Mocked get() calls bypass the HTTP client's startup promise. Let its
    // real cache initialization settle before this fixture can be removed.
    await (crawler as unknown as { http: { ready: Promise<void> } }).http.ready;
    const crawl = await crawler.crawl(sources, new Map(), undefined, undefined, {
      runId,
      classifyListing: (source, hint) => database.classifyListing(source, hint),
      getSourceStrategy: (source) => database.getSourceStrategy(source),
      recordSourceFetch: (source, patch) => { database.recordSourceFetch(source, patch); },
      recordReadyJobs: (id, jobs) => database.persistReadyJobs(id, jobs),
      recordLightweightSightings: (id, sightings) => database.recordLightweightSightings(id, sightings),
    });
    database.persistRun(runId, crawl, 1);
    return crawl;
  };
  return { database, settings, run };
}

describe("Levels.fyi source", () => {
  it("processes a complete recent in-app browser capture without a Levels.fyi network request", async () => {
    const { database, settings, run } = setup();
    const row = job("captured");
    const capturedAt = new Date().toISOString();
    const detailCapturedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    writeFileSync(join(settings.outputDirectory, LEVELS_FYI_CAPTURE_FILENAME), JSON.stringify({ sourceUrl: LEVELS_FYI_SOURCE_URL, capturedAt, expectedCount: 1, complete: true, failures: [], jobs: [{
      id: row.id, company: "Acme", title: row.title, location: row.locations[0], age: "2 hours ago", capturedAt: detailCapturedAt,
      postingUrl: `https://www.levels.fyi/jobs?jobId=${row.id}`, applicationUrl: row.applicationUrl, description: detail(row).description,
    }] }));
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).hostname.includes("levels.fyi")) throw new Error("Capture must not call Levels.fyi");
      return response(url, {});
    });
    const browser = vi.spyOn(BrowserManager.prototype, "withSourcePage");
    try {
      const result = await run();
      expect(result.sourceResults[0]).toMatchObject({ status: "success", trustedInventory: true, inventoryCount: 1, metrics: { detailPagesFetched: 0, cacheHits: 1 }, failures: [], jobs: [expect.anything()] });
      expect(result.sourceResults[0]!.retrievalMethod).toContain("saved in-app browser capture");
      expect(result.jobs[0]!.internship.lastVerifiedAt).toBe(detailCapturedAt);
      expect(database.getSourceStrategy(LEVELS_FYI_SOURCE_URL).metadata.levelsFyiListings).toMatchObject({ captured: { checkedAt: detailCapturedAt } });
      const again = await run();
      expect(again.jobs[0]!.internship.lastVerifiedAt).toBe(detailCapturedAt);
      expect(again.sourceResults[0]!.metrics).toMatchObject({ unchangedSkips: 1 });
      expect(get.mock.calls.some(([url]) => new URL(url).hostname.includes("levels.fyi"))).toBe(false);
      expect(browser).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it("rejects an expired capture and leaves a failed, incomplete live acquisition unimported", async () => {
    const { database, settings, run } = setup();
    const row = job("expired-capture");
    const capturedAt = new Date(Date.now() - settings.cacheTtlMs - 1000).toISOString();
    writeFileSync(join(settings.outputDirectory, LEVELS_FYI_CAPTURE_FILENAME), JSON.stringify({ sourceUrl: LEVELS_FYI_SOURCE_URL, capturedAt, expectedCount: 1, complete: true, failures: [], jobs: [{
      id: row.id, company: "Acme", title: row.title, location: row.locations[0], age: "2 hours ago", capturedAt,
      postingUrl: `https://www.levels.fyi/jobs?jobId=${row.id}`, applicationUrl: row.applicationUrl, description: detail(row).description,
    }] }));
    vi.spyOn(HttpClient.prototype, "get").mockRejectedValue(new HttpRequestError("Please pay", 402, 1, "access_denied"));
    const inventory = vi.spyOn(LevelsFyiBrowserClient.prototype, "inventory").mockImplementation(async function (this: LevelsFyiBrowserClient) {
      this.rootSucceeded = true;
      this.pages = 1;
      this.advertisedJobs = 228;
      this.observedIds.add("preview");
      throw new HttpRequestError("Public website requires paid access", 402, 1, "access_denied");
    });
    const detailPage = vi.spyOn(LevelsFyiBrowserClient.prototype, "detail");
    try {
      const result = await run();
      expect(result.sourceResults[0]).toMatchObject({ status: "access_denied", completed: false, trustedInventory: false, inventoryCount: 0, pagesVisited: 1, potentialPostingsInspected: 0, jobs: [], failures: [{ statusCode: 402 }] });
      expect(result.sourceResults[0]!.coverageNotes).toContain("Fresh website acquisition is incomplete: 1 unique preview jobs observed; 228 jobs advertised. No incomplete inventory was imported.");
      expect(inventory).toHaveBeenCalledOnce();
      expect(detailPage).not.toHaveBeenCalled();
      expect(database.getRunInternships(1)).toEqual([]);
      expect(database.getSourceStrategy(LEVELS_FYI_SOURCE_URL).lastStatus).toBe("access_denied");
    } finally { database.close(); }
  });
  it.each([404, 200])("uses the API origin policy when the unused website denies jobs (API robots HTTP %i)", async (robotsStatus) => {
    const { database, run } = setup({ respectRobotsTxt: true, perHostDelayMs: 0, retryCount: 0 });
    const row = job("allowed");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(requestUrl(input));
      if (url.pathname === "/robots.txt") {
        if (url.hostname === "www.levels.fyi") return new Response("User-agent: *\nDisallow: /jobs\n");
        if (url.hostname === "api.levels.fyi") return new Response(robotsStatus === 404 ? "Cannot GET /robots.txt" : "User-agent: *\nDisallow:\n", { status: robotsStatus });
        return new Response("");
      }
      if (url.hostname === "api.levels.fyi") {
        if (url.pathname === "/v1/job/search") return Response.json({ results: [company("acme", [row])], totalMatchingJobs: 1 });
        if (url.pathname === "/v1/job/allowed") return Response.json(detail(row));
      }
      if (url.hostname === "job-boards.greenhouse.io") return Response.json({});
      throw new Error(`Unexpected request: ${url.href}`);
    });
    const browser = vi.spyOn(BrowserManager.prototype, "fetchPage");
    try {
      const result = await run();
      expect(result.sourceResults[0]).toMatchObject({ status: "success", failures: [], inventoryCount: 1, trustedInventory: true, jobs: [expect.anything()] });
      const requested = fetchMock.mock.calls.map(([url]) => requestUrl(url));
      expect(requested).toContain("https://api.levels.fyi/robots.txt");
      expect(requested).toContain("https://api.levels.fyi/v1/job/allowed");
      expect(requested.some((url) => new URL(url).hostname === "www.levels.fyi")).toBe(false);
      expect(browser).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it.each(["search", "detail"])("enforces the API robots policy for %s requests", async (deniedRequest) => {
    const { database, run } = setup({ respectRobotsTxt: true, perHostDelayMs: 0, retryCount: 0 });
    const row = job("denied");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(requestUrl(input));
      if (url.pathname === "/robots.txt") {
        return new Response(deniedRequest === "search"
          ? "User-agent: *\nDisallow: /v1/job/\n"
          : "User-agent: *\nDisallow: /v1/job/\nAllow: /v1/job/search\n");
      }
      if (url.pathname === "/v1/job/search") return Response.json({ results: [company("acme", [row])], totalMatchingJobs: 1 });
      throw new Error(`Unexpected request: ${url.href}`);
    });
    const browser = vi.spyOn(BrowserManager.prototype, "fetchPage");
    try {
      const result = await run();
      expect(result.sourceResults[0]).toMatchObject({ status: deniedRequest === "detail" ? "partial" : "robots_disallowed",
        coverageComplete: false, failures: [{ errorType: "robots_disallowed" }] });
      expect(result.jobs).toHaveLength(deniedRequest === "detail" ? 1 : 0);
      if (deniedRequest === "detail") expect(result.jobs[0]!.internship.availabilityStatus).toBe("unknown");
      const requested = fetchMock.mock.calls.map(([url]) => requestUrl(url));
      expect(requested).toContain("https://api.levels.fyi/robots.txt");
      expect(requested.some((url) => new URL(url).hostname === "www.levels.fyi")).toBe(false);
      expect(requested.some((url) => new URL(url).pathname === (deniedRequest === "search" ? "/v1/job/search" : "/v1/job/denied"))).toBe(false);
      expect(browser).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it("registers the selected-job URL and pagination aliases as one recurring, date-sorted source", () => {
    const seed = "https://www.levels.fyi/jobs/title/software-engineer/level/internship?locationSlugs=united-states%2Ccanada&postedAfterTimeType=days&postedAfterValue=14&utm_source=chatgpt.com&jobId=2h6nsn5gxqzd6";
    const { database, settings } = setup();
    try {
      expect(SOURCES).toContain(LEVELS_FYI_SOURCE_URL);
      for (const [index, url] of [seed, `${seed}&page=20&sortBy=relevance`].entries()) {
        expect(normalizeCatalogSourceUrl(url)).toBe(LEVELS_FYI_SOURCE_URL);
        expect(database.configureSource(url)).toMatchObject({ url: LEVELS_FYI_SOURCE_URL, created: index === 0 });
      }
      expect(readConfiguredSourcesAtPath(settings.databasePath).filter(isLevelsFyiSource)).toEqual([LEVELS_FYI_SOURCE_URL]);
      expect(isLevelsFyiSource("https://evil.example/jobs/title/software-engineer/level/internship")).toBe(false);
      expect(isLevelsFyiSource("invalid")).toBe(false);
      expect(levelsFyiSourceUrl("https://example.com/jobs")).toBe("https://example.com/jobs");
      expect(isAggregatorUrl("https://www.levels.fyi/jobs?jobId=test")).toBe(true);
    } finally { database.close(); }
  });

  it("exhausts all 20 company pages and expands jobs beyond both the 3-row and 15-row previews", async () => {
    const expandedJobs = Array.from({ length: 16 }, (_, index) => job(`expanded-${index}`, `2026-10-${String(14 - Math.floor(index / 2)).padStart(2, "0")}T00:00:00Z`));
    const companies = Array.from({ length: 98 }, (_, index) => company(`company-${index}`, index === 0 ? expandedJobs.slice(0, 3) : [job(`job-${index}`)]));
    const get = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      expect(params.get("sortBy")).toBe("date_published");
      expect(params.get("locationSlugs[0]")).toBe("canada");
      expect(params.get("locationSlugs[1]")).toBe("united-states");
      expect(params.get("postedAfterValue")).toBe("14");
      expect(params.get("jobFamilySlugs[0]")).toBe("software-engineer");
      expect(params.get("standardLevels[0]")).toBe("internship");
      if (params.has("companySlugs[0]")) {
        expect(params.get("limitPerCompany")).toBe("15");
        const offset = Number(params.get("offset"));
        return response(url, { results: [company("company-0", expandedJobs.slice(offset, offset + 15))], totalMatchingJobs: 16 });
      }
      const offset = Number(params.get("offset"));
      return response(url, { results: companies.slice(offset, offset + 5), totalMatchingJobs: 113 });
    });
    const adapter = client(get);
    const result = await adapter.inventory(LEVELS_FYI_SOURCE_URL);
    expect(result).toMatchObject({ complete: true, totalMatchingJobs: 113 });
    expect(result.listings).toHaveLength(113);
    expect(get.mock.calls.filter(([url]) => !new URL(url).searchParams.has("companySlugs[0]"))).toHaveLength(20);
    expect(get.mock.calls.filter(([url]) => new URL(url).searchParams.has("companySlugs[0]")).map(([url]) => new URL(url).searchParams.get("offset"))).toEqual(["0", "15"]);
    expect(result.listings.map(({ postingDate }) => Date.parse(postingDate))).toEqual(result.listings.map(({ postingDate }) => Date.parse(postingDate)).toSorted((a, b) => b - a));
  });

  it("detects repeated company pages instead of reporting complete coverage", async () => {
    const repeated = Array.from({ length: 5 }, (_, index) => company(`company-${index}`, [job(`job-${index}`)]));
    await expect(client(async (url) => response(url, { results: repeated, totalMatchingJobs: 10 })).inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/repeated a company page/);
  });

  it("detects a truncated company expansion instead of silently losing hidden roles", async () => {
    const jobs = Array.from({ length: 3 }, (_, index) => job(`job-${index}`));
    await expect(client(async (url) => response(url, { results: [company("acme", jobs)], totalMatchingJobs: 20 })).inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/truncated or repeated/);
  });

  it("detects repeated nested job pages even when the final page has the expected row count", async () => {
    const rows = Array.from({ length: 15 }, (_, index) => job(`job-${index}`));
    await expect(client(async (url) => {
      const params = new URL(url).searchParams;
      const jobs = !params.has("companySlugs[0]") ? rows.slice(0, 3)
        : Number(params.get("offset")) === 0 ? rows : rows.slice(0, 1);
      return response(url, { results: [company("acme", jobs)], totalMatchingJobs: 16 });
    }).inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/repeated a company job page/);
  });

  it("checks country evidence independently of the upstream country filter", () => {
    expect(levelsFyiLocationMatches(LEVELS_FYI_SOURCE_URL, ["Toronto, Ontario, Canada"])).toBe(true);
    expect(levelsFyiLocationMatches(LEVELS_FYI_SOURCE_URL, ["San Jose, CA"])).toBe(true);
    expect(levelsFyiLocationMatches(LEVELS_FYI_SOURCE_URL, ["Milan, Lombardy, Italy"])).toBe(false);
    expect(levelsFyiLocationMatches(LEVELS_FYI_SOURCE_URL, ["Remote - Israel"])).toBe(false);
    expect(levelsFyiLocationMatches(LEVELS_FYI_SOURCE_URL, ["Remote"])).toBe(true);
  });

  it("rejects stale or malformed inventory and mismatched detail identities", async () => {
    await expect(client(async (url) => ({ ...response(url, {}), stale: true })).inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/unusable response/);
    await expect(client(async (url) => response(url, { results: [], totalMatchingJobs: 1 })).inventory(LEVELS_FYI_SOURCE_URL)).rejects.toThrow(/0 of 1/);
    const adapter = client(async (url) => response(url, { results: [company("acme", [job("one")])], totalMatchingJobs: 1 }));
    const inventory = await adapter.inventory(LEVELS_FYI_SOURCE_URL);
    await expect(client(async (url) => response(url, detail(job("two")))).detail(inventory.listings[0]!)).rejects.toThrow(/wrong job/);
  });

  it("persists checkpoints, skips known details, and still discovers an older unseen job after a known job", async () => {
    const { database, run } = setup();
    let rows = [job("known", "2026-10-14T12:00:00Z")];
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).pathname === "/v1/job/search") return response(url, { results: rows.map((row) => company(row.id, [row])), totalMatchingJobs: rows.length });
      if (new URL(url).hostname === "job-boards.greenhouse.io") return response(url, {});
      const row = rows.find(({ id }) => url.endsWith(`/job/${id}`));
      if (row) return response(url, detail(row));
      throw new Error(`Unexpected request: ${url}`);
    });
    const browser = vi.spyOn(BrowserManager.prototype, "fetchPage");
    try {
      const first = await run([`${LEVELS_FYI_SOURCE_URL}&jobId=ignored`, `${LEVELS_FYI_SOURCE_URL}&page=2`]);
      expect(first.sourcesRequested).toBe(1);
      expect(first.jobs).toHaveLength(1);
      expect(first.sourceResults[0]).toMatchObject({ status: "success", coverageComplete: false, inventoryCount: 1, metrics: { detailPagesFetched: 1 } });
      expect(first.jobs[0]!.internship.description).toContain("Requirements");
      expect(first.jobs[0]!.internship.applicationUrl).toBe(rows[0]!.applicationUrl);
      expect(first.jobs[0]!.internship.postingUrl).toBe(rows[0]!.applicationUrl);
      const originallyVerified = first.jobs[0]!.internship.lastVerifiedAt;
      get.mockClear();
      rows = [...rows, job("older-unseen", "2026-10-13T12:00:00Z"), job("same-date-unseen", "2026-10-14T12:00:00Z")];
      const second = await run();
      expect(second.jobs).toHaveLength(3);
      expect(second.sourceResults[0]).toMatchObject({ status: "success", metrics: { detailPagesFetched: 2, unchangedSkips: 1 } });
      expect(get.mock.calls.map(([url]) => url).filter((url) => /\/v1\/job\/[^/?]+$/.test(url))).toEqual([
        "https://api.levels.fyi/v1/job/same-date-unseen", "https://api.levels.fyi/v1/job/older-unseen",
      ]);
      expect(second.jobs.find(({ internship }) => internship.jobId === "known")!.internship.lastVerifiedAt).toBe(originallyVerified);
      expect(browser).not.toHaveBeenCalled();
      expect(second.completedSourceUrls).toEqual([]);
      rows = [];
      await run();
      await run();
      expect(database.classifyListing(LEVELS_FYI_SOURCE_URL, { applicationUrl: first.jobs[0]!.internship.applicationUrl }).record?.availabilityStatus).toBe("open");
    } finally { database.close(); }
  });

  it("retries a failed detail while reusing jobs already persisted in the partial run", async () => {
    const { database, run } = setup();
    const rows = [job("good"), job("retry")];
    let fail = true;
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).pathname === "/v1/job/search") return response(url, { results: rows.map((row) => company(row.id, [row])), totalMatchingJobs: 2 });
      if (new URL(url).hostname === "job-boards.greenhouse.io") return response(url, {});
      if (url.endsWith("/job/retry") && fail) throw new HttpRequestError("Unavailable", 503, 1, "http_error");
      const row = rows.find(({ id }) => url.endsWith(`/job/${id}`));
      if (row) return response(url, detail(row));
      throw new Error(`Unexpected request: ${url}`);
    });
    try {
      const first = await run();
      expect(first.sourceResults[0]).toMatchObject({ status: "partial", failures: [{ url: "https://www.levels.fyi/jobs?jobId=retry" }] });
      expect(first.jobs).toHaveLength(2);
      expect(first.jobs.find(({ internship }) => internship.jobId === "retry")!.internship).toMatchObject({
        availabilityStatus: "unknown", description: expect.stringContaining("could not be retrieved") as unknown,
      });
      fail = false;
      get.mockClear();
      const second = await run();
      expect(second.sourceResults[0]).toMatchObject({ status: "success", metrics: { unchangedSkips: 1, detailPagesFetched: 1 } });
      expect(get.mock.calls.some(([url]) => url.endsWith("/job/good"))).toBe(false);
      expect(get.mock.calls.some(([url]) => url.endsWith("/job/retry"))).toBe(true);
    } finally { database.close(); }
  });

  it("preserves saved details and accepts a newer employer URL when a later detail request fails", async () => {
    const { database, run } = setup({ cacheTtlMs: 0 });
    const row = job("retained");
    let fail = false;
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).pathname === "/v1/job/search") return response(url, { results: [company("acme", [row])], totalMatchingJobs: 1 });
      if (new URL(url).hostname !== "api.levels.fyi") return response(url, {});
      if (fail) throw new HttpRequestError("Unavailable", 503, 1, "http_error");
      return response(url, detail(row));
    });
    try {
      const first = (await run()).jobs[0]!.internship;
      fail = true;
      row.applicationUrl = "https://jobs.ashbyhq.com/acme/recovered";
      const next = (await run()).jobs[0]!.internship;
      expect(next).toMatchObject({
        description: first.description, requiredQualifications: first.requiredQualifications,
        lastVerifiedAt: first.lastVerifiedAt, applicationUrl: row.applicationUrl, availabilityStatus: "unknown",
      });
      expect(next.qualificationDetails.applicationUrl).toBe(row.applicationUrl);
    } finally { database.close(); }
  });

  it("refetches changed listings and expired detail cache entries", async () => {
    const { database, run } = setup();
    let row = job("refresh");
    vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).pathname === "/v1/job/search") return response(url, { results: [company("acme", [row])], totalMatchingJobs: 1 });
      return response(url, new URL(url).hostname === "job-boards.greenhouse.io" ? {} : detail(row));
    });
    try {
      await run();
      row = { ...row, title: `${row.title} - Platform` };
      expect((await run()).sourceResults[0]!.metrics).toMatchObject({ detailPagesFetched: 1, unchangedSkips: 0 });
      const state = database.getSourceStrategy(LEVELS_FYI_SOURCE_URL).metadata.levelsFyiListings as Record<string, { checkedAt: string }>;
      state.refresh!.checkedAt = "2020-01-01T00:00:00Z";
      database.recordSourceFetch(LEVELS_FYI_SOURCE_URL, { metadata: { levelsFyiListings: state } });
      expect((await run()).sourceResults[0]!.metrics).toMatchObject({ detailPagesFetched: 1, unchangedSkips: 0 });
    } finally { database.close(); }
  });

  it("skips deterministic rejections and expired listings without refetching their detail pages", async () => {
    const { database, run } = setup();
    const ignored = { ...job("ignored"), title: "Senior Software Engineer" };
    const expired = { ...job("expired"), expiryDate: "2020-01-01T00:00:00Z" };
    const overseas = { ...job("overseas"), locations: ["Milan, Lombardy, Italy"] };
    const rows = [ignored, expired, overseas];
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).pathname === "/v1/job/search") return response(url, { results: rows.map((row) => company(row.id, [row])), totalMatchingJobs: 3 });
      if (url.endsWith("/job/ignored")) return response(url, { ...detail(ignored), description: "We are hiring a senior software engineer with ten years of experience to lead our permanent software development team." });
      throw new Error(`Unexpected request: ${url}`);
    });
    try {
      const first = await run();
      expect(first.sourceResults[0]).toMatchObject({ jobs: [], metrics: { detailPagesFetched: 1, irrelevantListingsSkipped: 2 }, closedPages: [{ url: "https://www.levels.fyi/jobs?jobId=expired" }] });
      get.mockClear();
      const second = await run();
      expect(second.sourceResults[0]).toMatchObject({ failures: [], metrics: { detailPagesFetched: 0, irrelevantListingsSkipped: 2 } });
      expect(get).toHaveBeenCalledTimes(1);
    } finally { database.close(); }
  });

  it.each([403])("reports HTTP %i API denials without falling back to an unfiltered HTML or browser crawl", async (status) => {
    const { database, run } = setup();
    const get = vi.spyOn(HttpClient.prototype, "get").mockRejectedValue(new HttpRequestError("Denied", status, 1, status === 402 ? "http_error" : "access_denied"));
    const browser = vi.spyOn(BrowserManager.prototype, "fetchPage");
    try {
      const result = await run();
      expect(result.sourceResults[0]).toMatchObject({ status: "access_denied", completed: false, coverageComplete: false, jobs: [] });
      expect(result.sourceResults[0]!.failures[0]).toMatchObject({ errorType: "access_denied", statusCode: status });
      if (status === 402) expect(result.sourceResults[0]!.failures[0]!.message).toContain("requires paid API access");
      expect(get).toHaveBeenCalledTimes(1);
      expect(browser).not.toHaveBeenCalled();
    } finally { database.close(); }
  });

  it("uses the public website after HTTP 402 and remembers it on subsequent crawls", async () => {
    const { database, run } = setup();
    const row = job("public-website");
    const parsed = await client(async (url) => response(url, { results: [company("acme", [row])], totalMatchingJobs: 1 })).inventory(LEVELS_FYI_SOURCE_URL);
    // Rendered inventory exposes the source posting before detail reveals its ATS link.
    parsed.listings[0]!.applicationUrl = `https://www.levels.fyi/jobs?jobId=${row.id}`;
    const get = vi.spyOn(HttpClient.prototype, "get").mockImplementation(async (url) => {
      if (new URL(url).hostname === "api.levels.fyi") throw new HttpRequestError("Please pay", 402, 1, "http_error");
      return response(url, {});
    });
    const inventory = vi.spyOn(LevelsFyiBrowserClient.prototype, "inventory").mockResolvedValue(parsed);
    const detailPage = vi.spyOn(LevelsFyiBrowserClient.prototype, "detail").mockResolvedValue({
      company: "Acme acme", title: row.title, locations: row.locations, description: detail(row).description,
      applicationUrl: row.applicationUrl, postingUrl: `https://www.levels.fyi/jobs?jobId=${row.id}`,
      postingDate: row.postingDate, jobId: row.id, sourceProvider: "levels-fyi",
    });
    try {
      const first = await run();
      expect(first.sourceResults[0]).toMatchObject({ status: "success", failures: [], trustedInventory: true, inventoryCount: 1, jobs: [expect.anything()] });
      expect(first.sourceResults[0]!.retrievalMethod).toContain("rendered public website");
      expect(database.getSourceStrategy(LEVELS_FYI_SOURCE_URL).metadata.levelsFyiPublicWebsite).toBe(true);
      get.mockClear();
      const second = await run();
      expect(second.sourceResults[0]).toMatchObject({ status: "success", metrics: { unchangedSkips: 1, detailPagesFetched: 0 } });
      expect(get).not.toHaveBeenCalled();
      expect(inventory).toHaveBeenCalledTimes(2);
      expect(detailPage).toHaveBeenCalledTimes(1);
    } finally { database.close(); }
  });

  it("reports a public website denial when the HTTP 402 fallback also fails", async () => {
    const { database, run } = setup();
    vi.spyOn(HttpClient.prototype, "get").mockRejectedValue(new HttpRequestError("Please pay", 402, 1, "http_error"));
    vi.spyOn(LevelsFyiBrowserClient.prototype, "inventory").mockRejectedValue(new HttpRequestError("Public website denied access", 403, 1, "access_denied"));
    try {
      expect((await run()).sourceResults[0]).toMatchObject({ status: "access_denied", jobs: [], trustedInventory: false, failures: [{ statusCode: 403 }] });
    } finally { database.close(); }
  });
});
