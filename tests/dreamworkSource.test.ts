import { afterEach, describe, expect, it, vi } from "vitest";

import { DREAMWORK_JOBS_URL, DREAMWORK_README_URL, DREAMWORK_REPOSITORY_URL, isDreamworkSource } from "../src/config/dreamworkSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { SOURCES } from "../src/config/sources.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import { GitHubSourceAdapter } from "../src/crawler/githubAdapter.js";
import { HttpClient, HttpRequestError, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { snapshotFromStructuredJson } from "../src/crawler/adapters/static.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import { extractDreamworkInventory } from "../src/extractors/dreamwork.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";

afterEach(() => vi.restoreAllMocks());

function response(url: string, body: string): HttpResponseSnapshot {
  return { requestedUrl: url, url, status: 200, attempts: 1, fromCache: false, contentType: "application/json", headers: {}, body };
}

function listing(overrides: Record<string, unknown> = {}) {
  return {
    id: "d869d893-3103-4407-8073-f60330e867bb",
    title: "Summer 2027 Intern: Software Engineering Intern", company: "Assurant",
    companyDomain: "assurant.com", location: "Atlanta, GA", remoteType: "hybrid",
    salaryMin: 41600, salaryMax: 52000, salaryPeriod: "annual", aiRoleKind: "non_ai",
    postedAt: "2026-10-14T16:05:49.769Z", firstIndexedAt: "2026-10-14T16:05:50.655Z",
    url: "https://www.dreamworkhq.com/job/d869d893-3103-4407-8073-f60330e867bb?utm_source=github&utm_campaign=gh-tech-internships",
    ...overrides,
  };
}

function feed(listings: unknown[] = [listing()], count = listings.length) {
  return snapshotFromStructuredJson(response(DREAMWORK_JOBS_URL, ""), {
    generatedAt: "2026-10-14T16:06:21.321Z", source: "https://www.dreamworkhq.com",
    list: "Tech-Internships-2027", count, listings,
  });
}

describe("Dreamwork public tech source", () => {
  it.each([DREAMWORK_REPOSITORY_URL, DREAMWORK_README_URL, `${DREAMWORK_REPOSITORY_URL}/?utm_source=chatgpt.com`])("uses one JSON request for %s", async (sourceUrl) => {
    const get = vi.fn(async (url: string) => response(url, feed().text));
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(sourceUrl);
    expect(SOURCES.filter((source) => source === DREAMWORK_REPOSITORY_URL)).toHaveLength(1);
    expect(result).toMatchObject({ inventoryComplete: true, retrievalUrls: [DREAMWORK_JOBS_URL], attempts: 1, failures: [] });
    expect(get.mock.calls.map(([url]) => url)).toEqual([DREAMWORK_JOBS_URL]);
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
  });

  it("preserves row identity and metadata without inventing a direct employer link or currency", () => {
    const job = extractJobs(feed())[0];
    expect(job).toMatchObject({
      jobId: listing().id, company: "Assurant", title: listing().title,
      locations: ["Atlanta, GA"], salary: "41600–52000 per year (currency not specified)",
      postingDate: listing().postedAt, sourceProvider: "dreamwork-json",
      applicationUrl: `https://www.dreamworkhq.com/job/${listing().id}`,
      postingUrl: `https://www.dreamworkhq.com/job/${listing().id}`,
    });
    expect(job?.description).toContain("Work arrangement: hybrid");
    expect(job?.description).toContain("employer descriptions and qualifications are not included");
    expect(job?.salary).not.toContain("$");
  });

  it("retains nullable metadata without inferring a missing posting date or internship year", () => {
    const job = extractJobs(feed([listing({
      title: "Software Engineering Intern", location: null, remoteType: null,
      salaryMin: null, salaryMax: null, salaryPeriod: null, postedAt: null,
    })]))[0];
    expect(job).toMatchObject({ locations: [] });
    expect(job?.salary).toBeUndefined();
    expect(job?.postingDate).toBeUndefined();
    expect(job?.internshipYear).toBeUndefined();
    expect(job?.description).not.toContain("2027");
    expect(job?.description).not.toContain("remote");
  });

  it("retains the published hourly pay period", () => {
    expect(extractJobs(feed([listing({ salaryMin: 25, salaryMax: 25, salaryPeriod: "hourly" })]))[0]?.salary)
      .toBe("25 per hour (currency not specified)");
  });

  it.each([
    null, [], listing({ id: "" }), listing({ title: "" }), listing({ company: "" }),
    listing({ url: "/job/123" }), listing({ url: "javascript:alert(1)" }),
    listing({ url: "https://localhost/job/123" }), listing({ url: "https://user:password@example.com/job/123" }),
  ])("rejects malformed identity data and reports incomplete coverage: %j", (row) => {
    expect(extractDreamworkInventory(feed([row]))).toEqual({ jobs: [], complete: false });
  });

  it("checks counts, duplicate identities, invalid JSON, and empty feeds", () => {
    expect(extractDreamworkInventory(feed([], 0))).toEqual({ jobs: [], complete: true });
    expect(extractJobs(feed([], 0))).toEqual([]);
    expect(extractDreamworkInventory(feed([listing()], 2)).complete).toBe(false);
    expect(extractDreamworkInventory(feed([listing(), listing()]))).toMatchObject({ complete: false, jobs: [expect.objectContaining({ jobId: listing().id })] });
    for (const text of ["not JSON", "null", "[]", "{}", '{"count":0,"listings":null}']) {
      expect(extractDreamworkInventory({ ...feed(), text })).toEqual({ jobs: [], complete: false });
    }
  });

  it("bounds unexpectedly broad inventories and marks them incomplete", () => {
    const rows = Array.from({ length: 5001 }, (_, index) => listing({ id: String(index), url: `https://www.dreamworkhq.com/job/${index}` }));
    const inventory = extractDreamworkInventory(feed(rows));
    expect(inventory.complete).toBe(false);
    expect(inventory.jobs).toHaveLength(5000);
  });

  it("keeps valid rows from an inconsistent feed without switching to a smaller README", async () => {
    const get = vi.fn(async (url: string) => response(url, feed([listing(), listing({ title: "" })]).text));
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL);
    expect(result).toMatchObject({ inventoryComplete: false, failures: [{ errorType: "parse_error" }] });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("does not claim complete coverage for stale cached data", async () => {
    const get = vi.fn(async (url: string) => ({ ...response(url, feed().text), stale: true }));
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL);
    expect(result.inventoryComplete).toBe(false);
    expect(result.notes.join(" ")).toContain("stale");
  });

  it.each(["unavailable", "invalid"])("uses only README.md when the JSON feed is %s", async (mode) => {
    const markdown = "| Company | Role | Location | Apply |\n| --- | --- | --- | --- |\n| Assurant | Software Engineering Intern - Summer 2027 | Atlanta, GA | [Apply](https://www.dreamworkhq.com/job/fallback) |";
    const apiBase = "https://api.github.com/repos/dreamworkhq/Tech-Internships-2027";
    const get = vi.fn(async (url: string) => {
      if (url === DREAMWORK_JOBS_URL) {
        if (mode === "unavailable") throw new HttpRequestError("unavailable", 503, 2, "http_error");
        return response(url, "invalid JSON");
      }
      if (url === apiBase) return response(url, JSON.stringify({ default_branch: "main" }));
      if (url === `${apiBase}/contents/README.md?ref=main`) {
        return response(url, JSON.stringify({ encoding: "base64", content: Buffer.from(markdown).toString("base64") }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL);
    expect(get.mock.calls.map(([url]) => url)).toEqual([DREAMWORK_JOBS_URL, apiBase, `${apiBase}/contents/README.md?ref=main`]);
    expect(result).toMatchObject({ inventoryComplete: false, attempts: mode === "unavailable" ? 5 : 3 });
    expect(result.failures?.[0]).toMatchObject({ sourceUrl: DREAMWORK_REPOSITORY_URL, url: DREAMWORK_JOBS_URL, errorType: mode === "unavailable" ? "http_error" : "parse_error" });
    expect(extractJobs(result.snapshots[0]!)).toHaveLength(1);
  });

  it("falls back to the raw README when the GitHub API is unavailable", async () => {
    const rawReadme = "https://raw.githubusercontent.com/dreamworkhq/Tech-Internships-2027/main/README.md";
    const get = vi.fn(async (url: string) => {
      if (url === rawReadme) return response(url, "# Tech internships");
      throw new HttpRequestError("unavailable", 503, 0, "http_error");
    });
    const result = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL);
    expect(result).toMatchObject({ inventoryComplete: false, retrievalUrls: [rawReadme] });
    expect(get.mock.calls.map(([url]) => url)).toEqual([DREAMWORK_JOBS_URL, "https://api.github.com/repos/dreamworkhq/Tech-Internships-2027", rawReadme]);
  });

  it("propagates cancellation without starting a fallback", async () => {
    const get = vi.fn().mockRejectedValue(new CrawlCancelledError());
    await expect(new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL)).rejects.toBeInstanceOf(CrawlCancelledError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("leaves explicit sibling lists and unrelated repositories on their existing route", () => {
    expect(isDreamworkSource(`${DREAMWORK_REPOSITORY_URL}/blob/main/BUSINESS.md`)).toBe(false);
    expect(isDreamworkSource(`${DREAMWORK_REPOSITORY_URL}/blob/main/international/canada.md`)).toBe(false);
    expect(isDreamworkSource("https://github.com/another/Tech-Internships-2027")).toBe(false);
    expect(isDreamworkSource("invalid URL")).toBe(false);
  });

  it.each(["complete", "partial", "stale", "empty"])("integrates %s JSON inventories into normal crawl coverage and classification", async (mode) => {
    const rows = mode === "empty" ? [] : [
      listing(),
      listing({ id: "second", title: "Data Science Intern - Summer 2027", url: "https://www.dreamworkhq.com/job/second" }),
      listing({ id: "unrelated", title: "Human Resources Intern", url: "https://www.dreamworkhq.com/job/unrelated" }),
      listing({ id: "international", location: "Tokyo, Japan", remoteType: "onsite", url: "https://www.dreamworkhq.com/job/international" }),
    ];
    const get = vi.fn(async (url: string) => ({ ...response(url, feed(rows, rows.length + (mode === "partial" ? 1 : 0)).text), stale: mode === "stale" }));
    const collected = await new GitHubSourceAdapter(new Logger("error"), { get } as unknown as HttpClient).collect(DREAMWORK_REPOSITORY_URL);
    const crawler = new InternshipCrawler(resolveSettings({ respectRobotsTxt: false }), new Logger("error"));
    const internals = crawler as unknown as { github: GitHubSourceAdapter; browser: { fetchPage: (...args: unknown[]) => Promise<unknown> } };
    vi.spyOn(internals.github, "collect").mockResolvedValue(collected);
    const browserFetch = vi.spyOn(internals.browser, "fetchPage").mockRejectedValue(new Error("Unexpected browser fetch"));
    const result = await crawler.crawl([DREAMWORK_REPOSITORY_URL]);
    expect(browserFetch).not.toHaveBeenCalled();
    expect(result.sourceResults[0]).toMatchObject({
      completed: true, coverageComplete: mode === "complete" || mode === "empty",
      potentialPostingsInspected: rows.length,
    });
    expect(result.sourceResults[0]?.jobs).toHaveLength(rows.length);
    if (mode !== "empty") {
      expect(result.sourceResults[0]?.jobs.find(({ internship }) => internship.jobId === "unrelated")?.internship.categories).toEqual(["other-internship"]);
      expect(result.sourceResults[0]?.jobs.find(({ internship }) => internship.jobId === "international")?.internship.normalizedLocations[0]?.country).toBe("Japan");
    }
    expect(result.completedSourceUrls).toEqual(mode === "complete" || mode === "empty" ? [DREAMWORK_REPOSITORY_URL] : []);
  });
});
