import { describe, expect, it, vi } from "vitest";

import {
  EARLY_CAREER_RADAR_LISTING_URL,
  EARLY_CAREER_RADAR_MAX_FEED_JOBS,
  EarlyCareerRadarAdapter,
  normalizeEarlyCareerRadarCountry,
  parseEarlyCareerRadarEmbeddedJobs,
  parseEarlyCareerRadarJobs,
  selectEarlyCareerRadarJobs,
} from "../src/crawler/adapters/earlyCareerRadar.js";
import { HttpRequestError, type HttpClient, type HttpResponseSnapshot } from "../src/crawler/http.js";
import { CrawlCancelledError } from "../src/domain/cancellation.js";
import { Logger } from "../src/utils/logger.js";

const sourceUrl = "https://earlycareerradar.com/summer-internships?locations=country%3ACanada%7Cus&years=1st+year%2C2nd+year%2C3rd+year%2C4th+year%2CAny+undergraduate+year%2CUndergraduate+%E2%80%94+year+not+stated%2CNot+stated";

const feedJobs = [
  {
    id: "us-eligible",
    company: "Acme",
    title: "Software Engineering Intern",
    location: "Austin, TX",
    hub: "Other U.S.",
    track: "SWE",
    mode: "Hybrid",
    postedAt: "2026-08-16",
    applyUrl: "https://jobs.example.com/acme/us-eligible",
    studentYears: ["3rd year"],
  },
  {
    id: "canada-eligible",
    company: "Maple",
    title: "Data Intern",
    location: "Toronto, Canada",
    hub: "International",
    track: "Other",
    mode: "Not specified",
    postedAt: "2026-08-15",
    applyUrl: "https://jobs.example.com/maple/canada-eligible",
    studentYears: ["Not stated"],
  },
  { id: "international-role", company: "Paris", title: "Data Intern", location: "Paris, France", hub: "International", studentYears: ["3rd year"] },
  { id: "graduate-role", company: "Acme", title: "Graduate Software Intern", location: "Boston, MA", hub: "Other U.S.", studentYears: ["Graduate student"] },
  { id: "closed-role", company: "Acme", title: "Closed Intern", location: "Seattle, WA", hub: "Seattle", studentYears: ["Not stated"], closed: true },
  { id: "applied-role", company: "Acme", title: "Applied Intern", location: "Seattle, WA", hub: "Seattle", studentYears: ["Not stated"], applied: true },
] as const;

function embeddedHtml(jobs: readonly unknown[]): string {
  // This mirrors the public Next RSC shape observed on the live listing page:
  // self.__next_f.push([1, JSON.stringify("...initialJobs...")]).
  const payload = `5:["$","$L16",null,{"currentRadar":"summer-2027","initialJobs":${JSON.stringify(jobs)}}]`;
  return `<html><head><script>${`self.__next_f.push([1,${JSON.stringify(payload)}])`}</script></head><body><main>Internship Radar</main></body></html>`;
}

function response(body: string, url = sourceUrl): HttpResponseSnapshot {
  return {
    requestedUrl: url,
    url,
    status: 200,
    contentType: "text/html; charset=utf-8",
    body,
    headers: {},
    attempts: 1,
    fromCache: false,
  };
}

describe("Early Career Radar feed adapter", () => {
  it("retains a 5,500-record inventory including jobs after the old limit", async () => {
    const jobs = Array.from({ length: 5_500 }, (_, index) => ({ ...feedJobs[0], id: `role-${index}` }));
    const get = vi.fn(async () => response(embeddedHtml(jobs), EARLY_CAREER_RADAR_LISTING_URL));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(EARLY_CAREER_RADAR_LISTING_URL);
    expect(result.snapshots[0]?.links).toHaveLength(5_500);
    expect(result.snapshots[0]?.links.at(-1)?.url).toContain("role-5499");
    expect(result.inventoryComplete).toBe(true);
    expect(result.failures).toEqual([]);
  });
  it("matches the page country classifier for Canada and US locations", () => {
    expect(normalizeEarlyCareerRadarCountry("Toronto, Canada")).toBe("Canada");
    expect(normalizeEarlyCareerRadarCountry("US, California, San Francisco")).toBe("United States");
  });

  it("parses the first-party Next RSC initialJobs payload", () => {
    const parsed = parseEarlyCareerRadarEmbeddedJobs(embeddedHtml(feedJobs));

    expect(parsed).not.toBeNull();
    expect(parsed?.map(({ id, company, title, location, hub }) => ({ id, company, title, location, hub }))).toEqual([
      { id: "us-eligible", company: "Acme", title: "Software Engineering Intern", location: "Austin, TX", hub: "Other U.S." },
      { id: "canada-eligible", company: "Maple", title: "Data Intern", location: "Toronto, Canada", hub: "International" },
      { id: "international-role", company: "Paris", title: "Data Intern", location: "Paris, France", hub: "International" },
      { id: "graduate-role", company: "Acme", title: "Graduate Software Intern", location: "Boston, MA", hub: "Other U.S." },
      { id: "closed-role", company: "Acme", title: "Closed Intern", location: "Seattle, WA", hub: "Seattle" },
      { id: "applied-role", company: "Acme", title: "Applied Intern", location: "Seattle, WA", hub: "Seattle" },
    ]);
  });

  it("reassembles streamed Flight chunks split inside the marker and job records", () => {
    const payload = `5:["$","$L16",null,{"initialJobs":${JSON.stringify(feedJobs)}}]`;
    const marker = payload.indexOf("initialJobs");
    const html = [payload.slice(0, marker + 4), payload.slice(marker + 4, marker + 130), payload.slice(marker + 130)]
      .map((chunk) => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}]);</script>`).join("");
    expect(parseEarlyCareerRadarEmbeddedJobs(html)?.map(({ id }) => id)).toEqual(feedJobs.map(({ id }) => id));
    expect(parseEarlyCareerRadarEmbeddedJobs(html.replace(/<script>[^<]*<\/script>$/, ""))).toBeNull();
  });

  it("rejects malformed or duplicate feed identities instead of reporting a complete subset", async () => {
    expect(parseEarlyCareerRadarJobs({ jobs: [feedJobs[0], { company: "Missing ID" }] })).toBeNull();
    expect(parseEarlyCareerRadarJobs({ jobs: [feedJobs[0], feedJobs[0]] })).toBeNull();
    expect(parseEarlyCareerRadarJobs({ jobs: [] })).toEqual([]);
    const get = vi.fn(async (url: string) => response(embeddedHtml([feedJobs[0], null]), url));
    const result = await new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error")).collect(sourceUrl);
    expect(result.inventoryComplete).not.toBe(true);
    expect(result.snapshots).toEqual([]);
  });

  it("retains first-party application metadata and distinguishes absent status from false", () => {
    const parsed = parseEarlyCareerRadarJobs({ jobs: [
      { ...feedJobs[0], closed: false, applyUrl: " https://jobs.example.com/acme/us-eligible ", description: "First-party summary", postedAt: "2026-08-16", deadlineAt: "2026-09-01" },
      { id: "status-unknown", company: "Example", title: "Intern", location: "Toronto, Canada", hub: "International" },
    ] });

    expect(parsed?.[0]).toMatchObject({
      applyUrl: " https://jobs.example.com/acme/us-eligible ",
      description: "First-party summary",
      postedAt: "2026-08-16",
      deadlineAt: "2026-09-01",
      closed: false,
      rawRecord: { track: "SWE", mode: "Hybrid" },
    });
    expect(parsed?.[1]).not.toHaveProperty("closed");
    expect(parsed?.[1]?.rawRecord).toEqual({
      id: "status-unknown",
      company: "Example",
      title: "Intern",
      location: "Toronto, Canada",
      hub: "International",
    });
  });

  it("applies explicit location/year filters while retaining source status flags", () => {
    const parsed = parseEarlyCareerRadarJobs({ jobs: feedJobs });
    expect(parsed).not.toBeNull();
    const filteredSourceUrl = "https://earlycareerradar.com/summer-internships?locations=country%3ACanada%7Cus&years=1st+year%2C2nd+year%2C3rd+year%2C4th+year%2CAny+undergraduate+year%2CUndergraduate+%E2%80%94+year+not+stated%2CNot+stated";
    expect(selectEarlyCareerRadarJobs(filteredSourceUrl, parsed ?? []).map(({ id }) => id)).toEqual([
      "us-eligible",
      "canada-eligible",
      "closed-role",
      "applied-role",
    ]);
    expect(selectEarlyCareerRadarJobs(sourceUrl, parsed ?? []).map(({ id }) => id)).toEqual([
      "us-eligible",
      "canada-eligible",
      "closed-role",
      "applied-role",
    ]);
  });

  it("returns every matching detail URL from one HTML request", async () => {
    const get = vi.fn(async (url: string) => response(embeddedHtml(feedJobs), url));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);

    expect(get).toHaveBeenCalledWith(sourceUrl, expect.objectContaining({
      cache: true,
      revalidate: true,
      headers: { accept: "text/html,application/xhtml+xml" },
    }));
    expect(result.strategy).toBe("static_html");
    expect(result.snapshots).toHaveLength(1);
    expect(result.snapshots[0]?.links.map(({ url }) => url)).toEqual([
      "https://earlycareerradar.com/jobs/us-eligible",
      "https://earlycareerradar.com/jobs/canada-eligible",
      "https://earlycareerradar.com/jobs/closed-role",
      "https://earlycareerradar.com/jobs/applied-role",
    ]);
    expect(result.snapshots[0]?.html).toContain("initialJobs");
    expect(result.notes[0]).toContain("4 matched");
  });

  it("bounds unexpectedly broad feeds before building the synthetic snapshot", async () => {
    const largeFeed = Array.from({ length: EARLY_CAREER_RADAR_MAX_FEED_JOBS + 1 }, (_, index) => ({
      id: `large-${index}`,
      company: "Acme",
      title: `Software Engineering Intern ${index}`,
      location: "Toronto, Canada",
      hub: "International",
      studentYears: ["3rd year"],
    }));
    const get = vi.fn(async (url: string) => response(embeddedHtml(largeFeed), url));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);

    expect(result.snapshots).toHaveLength(1);
    expect(result.snapshots[0]?.links).toHaveLength(EARLY_CAREER_RADAR_MAX_FEED_JOBS);
    expect(result.earlyCareerRadarJobs).toHaveLength(EARLY_CAREER_RADAR_MAX_FEED_JOBS);
    expect(result.failures[0]?.errorType).toBe("source_limit");
    expect(result.inventoryComplete).toBe(false);
    expect(result.notes[1]).toContain("bounded prefix");
    expect(result.snapshots[0]?.html).not.toContain("initialJobs");
  });

  it("coalesces concurrent canonical and legacy feed requests", async () => {
    const legacySourceUrl = "https://internship-radar-2027.yuxhuang.com/?locations=country%3ACanada%7Cus";
    let releaseRequest: (() => void) | undefined;
    const requestHeld = new Promise<void>((resolve) => { releaseRequest = resolve; });
    const get = vi.fn(async (url: string) => {
      await requestHeld;
      return response(embeddedHtml(feedJobs), url);
    });
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const first = adapter.collect(sourceUrl);
    const second = adapter.collect(legacySourceUrl);
    releaseRequest?.();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(get).toHaveBeenCalledTimes(1);
    expect(firstResult.snapshots[0]?.links).toHaveLength(4);
    expect(secondResult.snapshots[0]?.links).toHaveLength(5);
  });

  it("stops at the public URL after the publisher denies access", async () => {
    const get = vi.fn().mockRejectedValue(new HttpRequestError("HTTP 403", 403, 0, "access_denied"));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);

    expect(get).toHaveBeenCalledExactlyOnceWith(sourceUrl, expect.not.objectContaining({ respectRobots: false }));
    expect(result).toMatchObject({ strategy: "static_html", browserRequired: false, httpStatus: 403, snapshots: [] });
    expect(result.failures[0]).toMatchObject({ url: sourceUrl, errorType: "access_denied" });
  });

  it("requests browser fallback when the public HTML has no usable feed", async () => {
    const get = vi.fn(async (url: string) => response("<html><body>JavaScript shell</body></html>", url));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);

    expect(get).toHaveBeenCalledWith(sourceUrl, expect.anything());
    expect(result.retrievalUrls).toEqual([sourceUrl]);
    expect(result.strategy).toBe("browser_required");
    expect(result.browserRequired).toBe(true);
    expect(result.snapshots).toHaveLength(0);
    expect(result.notes[0]).toContain("initialJobs");
  });

  it("keeps the discovered first-party page route explicit", () => {
    expect(EARLY_CAREER_RADAR_LISTING_URL).toBe("https://earlycareerradar.com/summer-internships?locations=all");
  });

  it("retains an outage cache without granting complete inventory coverage", async () => {
    const get = vi.fn(async () => ({ ...response(embeddedHtml(feedJobs)), fromCache: true, stale: true }));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);
    expect(result.snapshots[0]?.links).toHaveLength(4);
    expect(result.snapshots[0]?.stale).toBe(true);
    expect(result.inventoryComplete).toBe(false);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("preserves the failure and attempt count after a transport error", async () => {
    const get = vi.fn().mockRejectedValue(new HttpRequestError("fetch failed", null, 2, "network_error"));
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    const result = await adapter.collect(sourceUrl);
    expect(result.attempts).toBe(3);
    expect(result.failures).toEqual([
      expect.objectContaining({ url: sourceUrl, errorType: "network_error", retryCount: 2 }),
    ]);
  });

  it("propagates crawl cancellation without trying another route", async () => {
    const cancelled = new CrawlCancelledError();
    const get = vi.fn().mockRejectedValue(cancelled);
    const adapter = new EarlyCareerRadarAdapter({ get } as unknown as HttpClient, new Logger("error"));
    await expect(adapter.collect(sourceUrl)).rejects.toBe(cancelled);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
