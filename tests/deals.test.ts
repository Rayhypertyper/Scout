import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it, vi } from "vitest";

import { serveDeals } from "../src/deals/http.js";
import { createDealsService, DEALS_REFRESH_MS, DEALS_RETRY_MS, DEALS_MANUAL_RETRY_MS } from "../src/deals/service.js";
import { DEALS_URL, WEEK_MS, fetchWeeklyDeals, forumDate, parseDealsPage, qualifyingDeals, type Deal } from "../src/deals/source.js";
import { visibleDeals } from "../public/app/deals.js";

const now = Date.parse("2026-11-10T17:00:00Z");
const deal: Deal = { id: "12345", title: "[Example shop] Headphones for $49", url: "https://forums.redflagdeals.com/example-headphones-12345/", likes: 10, postedAt: new Date(now - 1000).toISOString(), retailer: "Example shop", expired: false };
// Synthetic forum markup, not a capture or assertion about the current live layout.
const row = (id = "12345", likes = "+10", posted = "2026-11-09T17:00:00Z") => `<li class="row topic"><div class="thread_title"><a class="topic_title_link" href="/example-headphones-${id}/">[Example shop] Headphones &amp; case for $49</a></div><time class="first-post-time" datetime="${posted}">Yesterday</time><div class="thread_score"><span class="total_count">${likes}</span></div><span class="replies">999</span></li>`;
const page = (rows = row(), next = "") => `<html><ul>${rows}</ul><div class="pagination">${next}</div></html>`;

describe("weekly RedFlagDeals rules", () => {
  it("includes exactly 10 likes and the seven-day boundary, excludes old/future/low-score deals, and deduplicates", () => {
    const boundary = { ...deal, id: "2", likes: 100, postedAt: new Date(now - WEEK_MS).toISOString() };
    expect(qualifyingDeals([
      deal, deal, boundary,
      { ...deal, id: "3", likes: 9 },
      { ...deal, id: "4", postedAt: new Date(now - WEEK_MS - 1).toISOString() },
      { ...deal, id: "5", postedAt: new Date(now + 1).toISOString() },
      { ...deal, id: "6", postedAt: "bad" },
      { ...deal, id: "7", likes: 10.5 },
    ], now)).toEqual([boundary, deal]);
  });

  it("interprets forum dates in Toronto across winter, summer and daylight-saving changes", () => {
    expect(forumDate("Nov 10th, 2026 12:00 pm")).toBe("2026-11-10T17:00:00.000Z");
    expect(forumDate("Jul 10th, 2026 12:00 am")).toBe("2026-07-10T04:00:00.000Z");
    expect(forumDate("Nov 1st, 2026 3:00 am")).toBe("2026-11-01T08:00:00.000Z");
    expect(forumDate("2026-11-10T17:00:00Z")).toBe("2026-11-10T17:00:00.000Z");
    expect(forumDate(String(now))).toBe("2026-11-10T17:00:00.000Z");
    expect(forumDate("Yesterday")).toBeNull();
  });

  it("reads original dates, displayed scores, canonical links, retailer and expired state", () => {
    const parsed = parseDealsPage(page(row().replace('class="row topic"', 'class="row topic expired"')));
    expect(parsed.deals).toEqual([{ ...deal, title: "[Example shop] Headphones & case for $49", postedAt: "2026-11-09T17:00:00.000Z", expired: true }]);
    expect(parsed.nextUrl).toBeNull();
    expect(parseDealsPage(page(row("12345", "+1,010"))).deals[0]?.likes).toBe(1010);
  });

  it("fails closed for challenges, missing votes/dates, or unsafe source links", () => {
    expect(() => parseDealsPage("<h1>Verify you are human</h1>")).toThrow("readable");
    expect(() => parseDealsPage(page(row().replace('class="total_count"', 'class="unknown"')))).toThrow("likes");
    expect(() => parseDealsPage(page(row().replace('datetime="2026-11-09T17:00:00Z"', 'datetime="unknown"')))).toThrow("date");
    expect(() => parseDealsPage(page(row().replace('href="/example', 'href="https://other.test/example')))).toThrow("unexpected");
    expect(() => parseDealsPage(page(row(), '<a rel="next" href="https://other.test/">Next</a>'))).toThrow("unexpected");
  });

  it("follows every page, preserves the weekly scope, and deduplicates thread overlaps", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page(row(), '<a rel="next" href="/hot-deals-f9/?page=2">Next</a>')))
      .mockResolvedValueOnce(new Response(page(row() + row("67890", "+20"))));
    const deals = await fetchWeeklyDeals(fetcher);
    expect(qualifyingDeals(deals, now)).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toBe(DEALS_URL);
    const next = new URL(fetcher.mock.calls[1]?.[0] as string);
    expect(next.searchParams.get("page")).toBe("2");
    expect(next.searchParams.get("st")).toBe("7");
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("rejects failed later pages and pagination loops instead of publishing partial data", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page(row(), '<a rel="next" href="/hot-deals-f9/?page=2">Next</a>')))
      .mockResolvedValueOnce(new Response("Limited", { status: 429 }));
    await expect(fetchWeeklyDeals(fetcher)).rejects.toThrow("429");
    const loop = vi.fn<typeof fetch>().mockResolvedValue(new Response(page(row(), '<a rel="next" href="/hot-deals-f9/?page=2">Next</a>')));
    // Each invocation needs its own body, as real HTTP responses do.
    loop.mockImplementation(() => Promise.resolve(new Response(page(row(), '<a rel="next" href="/hot-deals-f9/?page=2">Next</a>'))));
    await expect(fetchWeeklyDeals(loop)).rejects.toThrow("did not finish");
  });

  it("reports connection and redirect failures instead of an opaque fetch error", async () => {
    const network = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }));
    await expect(fetchWeeklyDeals(network)).rejects.toThrow("address could not be resolved");
    const redirect = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://other.test" } }));
    await expect(fetchWeeklyDeals(redirect)).rejects.toThrow("HTTP 302");
    expect(redirect).toHaveBeenCalledOnce();
  });
});

describe("independent cached deals service", () => {
  it("serves immediately, shares one scan, and does not load again inside the cache window", async () => {
    let finish!: (deals: Deal[]) => void;
    const loader = vi.fn(() => new Promise<Deal[]>((resolve) => { finish = resolve; }));
    const service = createDealsService(loader);
    expect(service.snapshot(now)).toMatchObject({ refreshing: true, checkedAt: null, deals: [] });
    service.snapshot(now);
    await Promise.resolve();
    expect(loader).toHaveBeenCalledOnce();
    finish([deal]);
    await service.settled();
    expect(service.snapshot(now + 1000)).toMatchObject({ refreshing: false, error: null, deals: [deal] });
    expect(loader).toHaveBeenCalledOnce();
  });

  it("retains the last complete scan on failure and ages deals out even during an outage", async () => {
    const loader = vi.fn().mockResolvedValueOnce([deal]).mockRejectedValueOnce(new Error("Source offline"));
    const service = createDealsService(loader);
    service.snapshot(now);
    await service.settled();
    service.snapshot(now + DEALS_REFRESH_MS);
    await service.settled();
    expect(service.snapshot(now + DEALS_REFRESH_MS, false)).toMatchObject({ error: "Source offline", deals: [deal] });
    expect(service.snapshot(now + WEEK_MS, false).deals).toEqual([]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("HEAD never starts a remote scan", () => {
    const loader = vi.fn().mockResolvedValue([]);
    const service = createDealsService(loader);
    expect(service.snapshot(now, false).refreshing).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it("retries failures after one minute instead of caching them for half an hour", async () => {
    const loader = vi.fn().mockRejectedValueOnce(new Error("Source offline")).mockResolvedValueOnce([deal]);
    const service = createDealsService(loader);
    service.snapshot(now);
    await service.settled();
    const failed = service.snapshot(now + DEALS_RETRY_MS - 1);
    expect(failed).toMatchObject({ error: "Source offline", refreshing: false, nextCheckAt: new Date(now + DEALS_RETRY_MS).toISOString() });
    expect(loader).toHaveBeenCalledOnce();
    expect(service.snapshot(now + DEALS_RETRY_MS).refreshing).toBe(true);
    await service.settled();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(service.snapshot(now + DEALS_RETRY_MS, false)).toMatchObject({ error: null, deals: [deal] });
  });

  it("manual refresh bypasses the normal cache after a short cooldown and shares in-flight work", async () => {
    const loader = vi.fn().mockResolvedValue([deal]);
    const service = createDealsService(loader);
    service.snapshot(now);
    await service.settled();
    expect(service.snapshot(now + DEALS_MANUAL_RETRY_MS - 1, true, true).refreshing).toBe(false);
    expect(service.snapshot(now + DEALS_MANUAL_RETRY_MS, true, true).refreshing).toBe(true);
    service.snapshot(now + DEALS_MANUAL_RETRY_MS, true, true);
    await service.settled();
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("status reads never start or retry a scan, while same-origin POST requests can refresh", async () => {
    const loader = vi.fn().mockResolvedValue([]);
    const service = createDealsService(loader);
    const response = () => ({ writeHead: vi.fn(), setHeader: vi.fn(), end: vi.fn() });
    const read = response();
    serveDeals({ method: "GET", url: "/api/deals/status", headers: { host: "localhost:4173" } } as IncomingMessage,
      read as unknown as ServerResponse, service);
    expect(loader).not.toHaveBeenCalled();
    expect(JSON.parse(read.end.mock.calls[0]![0] as string)).toMatchObject({ refreshing: false, attemptedAt: null });
    const manual = response();
    serveDeals({ method: "POST", url: "/api/deals/refresh", headers: { host: "localhost:4173", origin: "http://localhost:4173" } } as IncomingMessage,
      manual as unknown as ServerResponse, service);
    await service.settled();
    expect(loader).toHaveBeenCalledOnce();
    const crossOrigin = response();
    serveDeals({ method: "POST", url: "/api/deals/refresh", headers: { host: "localhost:4173", origin: "https://other.test" } } as IncomingMessage,
      crossOrigin as unknown as ServerResponse, service);
    expect(crossOrigin.writeHead.mock.calls[0]?.[0]).toBe(403);
    expect(loader).toHaveBeenCalledOnce();
  });

  it("rejects mutations and cross-origin requests without contacting the source", () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No remote fetch in this test"));
    for (const [method, origin, status] of [["POST", "http://localhost:4173", 405], ["GET", "https://other.test", 403]] as const) {
      const writeHead = vi.fn();
      serveDeals({ method, headers: { host: "localhost:4173", origin } } as IncomingMessage,
        { writeHead, setHeader: vi.fn(), end: vi.fn() } as unknown as ServerResponse);
      expect(writeHead.mock.calls[0]?.[0]).toBe(status);
    }
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockRestore();
  });
});

describe("deal browsing", () => {
  it("searches titles and retailers, sorts both ways, and removes expired-window and unsafe results", () => {
    const newest = { ...deal, id: "2", likes: 50, postedAt: new Date(now).toISOString(), retailer: "Audio store" };
    const mostLiked = { ...deal, id: "3", likes: 100, postedAt: new Date(now - 100_000).toISOString() };
    const bad = { ...deal, id: "4", url: "javascript:alert(1)" };
    expect(visibleDeals([deal, newest, mostLiked, bad], "", "likes", now)).toEqual([mostLiked, newest, deal]);
    expect(visibleDeals([deal, newest, mostLiked], "", "newest", now)).toEqual([newest, deal, mostLiked]);
    expect(visibleDeals([deal, newest], " AUDIO ", "likes", now)).toEqual([newest]);
    expect(visibleDeals([deal], "headphones", "likes", now)).toEqual([deal]);
    expect(visibleDeals([deal], "", "likes", now + WEEK_MS)).toEqual([]);
    expect(visibleDeals([{ ...deal, likes: 9 }], "", "likes", now)).toEqual([]);
  });
});
