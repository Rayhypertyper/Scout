import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchCollection, parseCollectionPage } from "../src/priceWatch/collection.js";
import { servePriceWatch } from "../src/priceWatch/http.js";
import { CHECK_INTERVAL_MS, RETRY_INTERVAL_MS, priceWatchPath, priceWatchSnapshot, readPriceWatchState, writePriceWatchState, type WatchedProduct } from "../src/priceWatch/store.js";
import { checkPrices } from "../src/priceWatch/worker.js";

const product: WatchedProduct = { title: "Test hoodie", url: "https://drmersclub.com/products/test-hoodie", priceCents: 12_999, available: true };
const card = (price = "$129.99 CAD", handle = "test-hoodie", available = true) => `<div class="grid-product" data-product-handle="${handle}">
  <div class="grid-product__title">Test hoodie</div>
  <span class="grid-product__price--original"><span class="money">$90.00 CAD</span></span>
  <span class="grid-product__price--current"><span class="money">${price}</span></span>
  <button class="drmers-quick-sizes__opt" ${available ? "" : "disabled"}>M</button></div>`;
const page = (cards = card(), pagination = "") => `<div id="CollectionAjaxContent">${cards}${pagination}</div>
  <section>${card("$10.00 CAD", "recommendation")}</section>`;
const directories: string[] = [];
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "scout-price-watch-"));
  directories.push(path);
  return path;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("hoodie collection prices", () => {
  it("uses current CAD prices only, excluding recommendations and old prices", () => {
    expect(parseCollectionPage(page()).products).toEqual([product]);
    expect(parseCollectionPage(page(card("$110.00 CAD", "sold-out", false))).products[0]?.available).toBe(false);
  });

  it("rejects unknown layouts, missing prices and other currencies", () => {
    for (const html of ["<h1>Access denied</h1>", page(""), page(card("$100.00 USD")), page(card(""))]) {
      expect(() => parseCollectionPage(html)).toThrow();
    }
    expect(parseCollectionPage(page("No products found")).products).toEqual([]);
  });

  it("enforces a strict less-than threshold and keeps sold-out matches labeled", () => {
    const state = { version: 1 as const, checkedAt: new Date().toISOString(), attemptedAt: new Date().toISOString(), error: null,
      products: [product, { ...product, url: "https://drmersclub.com/products/exact", priceCents: 13000 }, { ...product, available: false, priceCents: 10000 }] };
    expect(priceWatchSnapshot(state).matches.map((item) => item.priceCents)).toEqual([12999, 10000]);
  });

  it("follows collection pagination without dropping price and CAD filters", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page(card(), '<a rel="next" href="?page=2">Next</a>')))
      .mockResolvedValueOnce(new Response(page(card("$120.00 CAD", "second"))));
    expect(await fetchCollection(fetcher)).toHaveLength(2);
    const second = new URL(fetcher.mock.calls[1]![0] as string);
    expect(second.searchParams.get("filter.v.price.lte")).toBe("130.00");
    expect(second.searchParams.get("currency")).toBe("CAD");
    expect(second.searchParams.get("page")).toBe("2");
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(() => parseCollectionPage(page(card(), '<a rel="next" href="https://elsewhere.test/?page=2">Next</a>'))).toThrow();
  });

  it("rejects repeating pages and HTTP failures instead of publishing partial prices", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(page(card(), '<a rel="next" href="?page=2">Next</a>'))));
    await expect(fetchCollection(fetcher)).rejects.toThrow("pagination");
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(fetchCollection(vi.fn<typeof fetch>().mockResolvedValue(new Response("Limited", { status: 429 })))).rejects.toThrow("429");
  });
});

describe("isolated price watch cache", () => {
  it("retains successful prices on failure and respects the three-hour cadence", async () => {
    const path = priceWatchPath(await directory());
    const now = Date.now();
    const fetchProducts = vi.fn().mockResolvedValue([product]);
    expect(await checkPrices(path, { now, fetchProducts })).toBe(true);
    expect(await checkPrices(path, { now: now + 60_000, fetchProducts })).toBe(false);
    expect(fetchProducts).toHaveBeenCalledTimes(1);
    expect(await checkPrices(path, { now: now + CHECK_INTERVAL_MS, fetchProducts: () => Promise.reject(new Error("Offline")) })).toBe(false);
    const state = await readPriceWatchState(path);
    expect(state?.products).toEqual([product]);
    expect(state?.checkedAt).toBe(new Date(now).toISOString());
    expect(state?.error).toBe("Offline");
    expect(priceWatchSnapshot(state, now + 2 * CHECK_INTERVAL_MS).stale).toBe(true);
    expect(priceWatchSnapshot(state).nextCheckAt).toBe(new Date(now + CHECK_INTERVAL_MS + RETRY_INTERVAL_MS).toISOString());
  });

  it("keeps calendar ticks local until due and catches up after a long sleep", async () => {
    const path = priceWatchPath(await directory());
    const now = Date.now();
    const fetchProducts = vi.fn().mockResolvedValue([product]);
    await checkPrices(path, { now, fetchProducts });
    for (let minutes = 5; minutes < 180; minutes += 5) {
      expect(await checkPrices(path, { now: now + minutes * 60_000, fetchProducts })).toBe(false);
    }
    expect(fetchProducts).toHaveBeenCalledTimes(1);
    expect(await checkPrices(path, { now: now + 16 * 60 * 60_000, fetchProducts })).toBe(true);
    expect(fetchProducts).toHaveBeenCalledTimes(2);
  });

  it("retries a failed wake-up check after fifteen minutes and restores the normal cadence", async () => {
    const path = priceWatchPath(await directory());
    const now = Date.now();
    const fetchProducts = vi.fn().mockRejectedValueOnce(new Error("Offline after wake")).mockResolvedValue([product]);
    expect(await checkPrices(path, { now, fetchProducts })).toBe(false);
    expect(priceWatchSnapshot(await readPriceWatchState(path), now).nextCheckAt).toBe(new Date(now + RETRY_INTERVAL_MS).toISOString());
    expect(await checkPrices(path, { now: now + 5 * 60_000, fetchProducts })).toBe(false);
    expect(fetchProducts).toHaveBeenCalledTimes(1);
    expect(await checkPrices(path, { now: now + RETRY_INTERVAL_MS, fetchProducts })).toBe(true);
    const recovered = await readPriceWatchState(path);
    expect(recovered?.error).toBeNull();
    expect(priceWatchSnapshot(recovered, now + RETRY_INTERVAL_MS).nextCheckAt).toBe(new Date(now + RETRY_INTERVAL_MS + CHECK_INTERVAL_MS).toISOString());
    expect(await checkPrices(path, { now: now + 2 * RETRY_INTERVAL_MS, fetchProducts })).toBe(false);
    expect(fetchProducts).toHaveBeenCalledTimes(2);
  });

  it("uses calendar wake catch-up at five-minute intervals instead of sleep-skipped timers", () => {
    const config = JSON.parse(execFileSync("python3", ["-c", "import json, plistlib; print(json.dumps(plistlib.load(open('scripts/com.internshipmatic.price-watch.plist', 'rb'))))"], { encoding: "utf8" })) as {
      StartCalendarInterval: { Minute: number }[];
      RunAtLoad: boolean;
      ProgramArguments: string[];
    };
    expect(config).not.toHaveProperty("StartInterval");
    expect(config.StartCalendarInterval).toEqual(Array.from({ length: 12 }, (_, index) => ({ Minute: index * 5 })));
    expect(config.RunAtLoad).toBe(true);
    expect(config.ProgramArguments.at(-1)).toBe("__PROJECT_ROOT__/dist/src/priceWatch/worker.js");
  });

  it("rejects corrupt or unsafe cache values", async () => {
    const path = join(await directory(), "state.json");
    await writeFile(path, "broken");
    expect(await readPriceWatchState(path)).toBeNull();
    await expect(writePriceWatchState(path, { version: 1, checkedAt: null, attemptedAt: new Date().toISOString(), error: null,
      products: [{ ...product, url: "javascript:alert(1)" }] })).rejects.toThrow();
  });

  it("serves cached prices while a separate store request is pending, without any DB or fetch", async () => {
    const root = await directory();
    const path = priceWatchPath(root);
    const now = Date.now();
    await checkPrices(path, { now, fetchProducts: () => Promise.resolve([product]) });
    let finish!: (products: WatchedProduct[]) => void;
    const running = checkPrices(path, { now: now + CHECK_INTERVAL_MS, fetchProducts: () => new Promise((resolve) => { finish = resolve; }) });
    // Wait for the worker to enter its store request, without changing shared state.
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP handler must never fetch"));
    let body = "";
    const response = { writeHead: vi.fn(), end: (value: string) => { body = value; } } as unknown as ServerResponse;
    const request = { method: "GET", url: "/api/price-watch", headers: { host: "127.0.0.1:4173" }, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
    await servePriceWatch(request, response, root, "personal");
    expect(JSON.parse(body)).toMatchObject({ matches: [product] });
    expect(fetchSpy).not.toHaveBeenCalled();
    finish([product]);
    await running;
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ error: null });
  });

  it("hides the personal watch from public, remote, forwarded and cross-origin requests", async () => {
    const root = await directory();
    for (const [edition, headers, remoteAddress] of [
      ["public", {}, "127.0.0.1"], ["personal", {}, "192.0.2.5"],
      ["personal", { "x-forwarded-for": "127.0.0.1" }, "127.0.0.1"],
      ["personal", { origin: "https://example.test" }, "127.0.0.1"],
    ] as const) {
      const writeHead = vi.fn();
      const end = vi.fn();
      await servePriceWatch({ method: "GET", headers: { host: "localhost:4173", ...headers }, socket: { remoteAddress } } as IncomingMessage,
        { writeHead, end } as unknown as ServerResponse, root, edition);
      expect(writeHead.mock.calls[0]?.[0]).toBe(404);
      expect(JSON.parse(end.mock.calls[0]![0] as string)).toMatchObject({ enabled: false });
    }
  });
});
