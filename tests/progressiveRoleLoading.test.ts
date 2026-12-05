import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// Execute the shipped request/apply/drain functions. Only rendering and the
// transport are replaced, so assertions cover actual offsets and cancellation.
const runtime = [
  source.slice(source.indexOf("const SERVER_ROLE_TABS"), source.indexOf("function selectedSeasonFilters()")),
  source.slice(source.indexOf("export const INITIAL_PAGE_SIZE"), source.indexOf("const SAVED_VIEWS_KEY")),
  source.slice(source.indexOf("export function buildRolesQuery("), source.indexOf("export function isDetailCacheValid(")),
  source.slice(source.indexOf("export function isTransientDashboardReadError("), source.indexOf("export function applyListingActionCounts(")),
  source.slice(source.indexOf("function invalidateRoleListingState()"), source.indexOf("function readFilters()")),
  source.slice(source.indexOf("function rolesPath("), source.indexOf("export function shouldRefreshRoleListings(")),
  source.slice(source.indexOf("async function syncChanges("), source.indexOf("function detailContent(")),
  source.slice(source.indexOf("export function settleListRequest("), source.indexOf("export function settleListRequest(") + source.slice(source.indexOf("export function settleListRequest(")).indexOf("\n}") + 2),
].join("\n").replaceAll("export ", "");

type Role = { listingId: string; id: string; listingType: string };
type Pagination = { limit: number; offset: number; total: number; hasMore: boolean; nextOffset: number | null };
type Snapshot = { items: Role[]; pagination: Pagination; version: string; contentVersion: string };
type Request = { tab: string; seasons: string[]; offset: number; limit: number; signal: AbortSignal; priority: string };

function harness(totals: Record<string, number> = { canada: 63, summer: 47 }, activeTab = "canada") {
  vi.useFakeTimers();
  const requests: Request[] = [];
  const paints: number[] = [];
  const state = {
    activeTab, tabSeasonFilters: new Map<string, string[]>(), activeView: "roles", roleView: "all", data: null as unknown,
    items: [] as Role[], pagination: { limit: 5, offset: 0, total: 0, hasMore: false, nextOffset: null } as Pagination,
    version: null as string | null, rolesContentVersion: null as string | null, roleCacheRevision: 0,
    intentRevision: 0, requestRevision: 0, loading: false, loadingMore: false, showingCachedRoles: false,
    cachedRolesUnavailable: false, listError: null, listController: null as AbortController | null,
    changesRequest: null as Promise<unknown> | null,
    prefetchController: null as AbortController | null, tabSnapshots: new Map<string, Snapshot>(),
    detailCache: new Map(), draining: new Set(), pendingActions: new Set(), optimisticallyHiddenListings: new Set(),
  };
  const document = { visibilityState: "visible" };
  let generation = 1;
  let hook: ((request: Request) => Promise<void> | void) | undefined;
  let appendHook: (() => Promise<void>) | undefined;
  let savedSnapshot: Snapshot | null = null;
  const fetch = vi.fn(async (raw: string, { signal, priority }: { signal: AbortSignal; priority: string }) => {
    const url = new URL(raw, "http://localhost");
    const request = { tab: url.searchParams.get("tab")!, seasons: url.searchParams.getAll("season"), offset: Number(url.searchParams.get("offset")), limit: Number(url.searchParams.get("limit")), signal, priority };
    requests.push(request);
    await hook?.(request);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const total = totals[request.tab] || 0;
    const end = Math.min(total, request.offset + request.limit);
    const items = Array.from({ length: Math.max(0, end - request.offset) }, (_, index) => ({
      listingId: `${generation > 1 ? "new-" : ""}${request.tab}-${request.offset + index}`,
      id: `${generation > 1 ? "new-" : ""}${request.tab}-${request.offset + index}`, listingType: "internship",
    }));
    return new Response(JSON.stringify({
      version: `v${generation}`, contentVersion: `c${generation}`, items, filters: { view: "all" },
      pagination: { limit: request.limit, offset: request.offset, total, hasMore: end < total, nextOffset: end < total ? end : null },
    }));
  });
  const filters = () => ({ view: "all", tab: state.activeTab,
    seasons: ["summer", "fall", "winter"].includes(state.activeTab) ? [state.activeTab] : ["summer", "unknown"] });
  const statusFetch = vi.fn(async () => new Response(null, { status: 304 }));
  const context = createContext({
    state, document, fetch: statusFetch, fetchRoleResponse: fetch, URLSearchParams, AbortController, setTimeout, clearTimeout,
    ROLE_SEASON_FILTERS: ["winter", "spring", "summer", "fall", "unknown"],
    readFilters: filters, $: () => null,
    isRoleFeedView: (view: string) => ["roles", "dashboard"].includes(view),
    isSavedRoleView: () => state.activeTab === "saved", isMatchesRoleView: () => false,
    isAnalyticsView: () => false,
    listingKey: (kind: string, id: string) => `${kind}:${id}`,
    filterListingRoles: (roles: Role[]) => roles,
    syncWatchlistRoles: vi.fn(), abortDetailRequests: vi.fn(), closeRoleDetail: vi.fn(),
    rememberRunHistory: (runs: unknown) => runs,
    applyRememberedSourceHealth: (payload: unknown) => payload,
    renderChrome: vi.fn(), renderRoleTabs: vi.fn(), renderRoles: () => { if (!state.loading) paints.push(state.items.length); },
    appendRoleCards: async () => { await appendHook?.(); paints.push(state.items.length); }, updateRoleListChrome: vi.fn(),
    rememberListingSnapshot: vi.fn(), readListingSnapshot: () => savedSnapshot, updateScanButton: vi.fn(),
    wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    rolesErrorMarkup: vi.fn(), showToast: vi.fn(),
  });
  runInContext(runtime, context);
  return {
    state, requests, paints, document,
    start: () => runInContext("loadInitialRoles()", context) as Promise<unknown>,
    drain: () => runInContext("drainRemainingRoles()", context) as Promise<void>,
    poll: () => runInContext("syncChanges()", context) as Promise<unknown>,
    statusFetch,
    get visibleRequests() { return requests.filter((request) => request.tab === activeTab); },
    snapshot: (tab: string) => [...state.tabSnapshots.entries()].find(([key]) => key.startsWith(`all|${tab}|`))?.[1],
    prefetch: () => runInContext("prefetchRoleTabs()", context) as Promise<void>,
    pausePrefetch: () => { document.visibilityState = "hidden"; runInContext("cancelRolePrefetch()", context); },
    onAppend: (next: typeof appendHook) => { appendHook = next; },
    restore: (snapshot: Snapshot) => { savedSnapshot = snapshot; },
    cancel: () => { runInContext("invalidateForIntent()", context); },
    invalidate: () => { runInContext("invalidateRoleListingState()", context); },
    changeCatalog: () => { generation += 1; },
    onRequest: (next: typeof hook) => { hook = next; },
  };
}

afterEach(() => vi.useRealTimers());

describe("automatic visible-feed loading", () => {
  it("paints the entire Canada feed before warming Summer and the other tabs", async () => {
    const app = harness({ canada: 225, summer: 800 });
    await app.start();
    expect(app.paints).toEqual([100]);
    await vi.runAllTimersAsync();
    expect(app.visibleRequests.map(({ tab, offset, limit }) => [tab, offset, limit])).toEqual([
      ["canada", 0, 100], ["canada", 100, 125],
    ]);
    expect(app.paints).toEqual([100, 225]);
    expect(new Set(app.state.items.map((role) => role.id)).size).toBe(225);
    expect(app.state.pagination.hasMore).toBe(false);
    expect(app.state.draining.size).toBe(0);
    expect(app.requests.slice(2, 10).map(({ tab, offset }) => [tab, offset])).toEqual(
      Array.from({ length: 8 }, (_, index) => ["summer", index * 100]),
    );
    expect(app.requests.slice(10).map(({ tab }) => tab)).toEqual(["main", "fall", "winter", "internship", "quant", "non-intern"]);
    expect(app.requests.slice(2).every(({ priority }) => priority === "low")).toBe(true);
    expect(app.snapshot("summer")?.items).toHaveLength(800);
    expect(app.snapshot("summer")?.pagination.hasMore).toBe(false);
    expect(app.state.prefetchController).toBeNull();
  });

  it.each([0, 3, 20, 100])("finishes a short result (%i) in one request", async (total) => {
    const app = harness({ canada: total, summer: 25 });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.state.items).toHaveLength(total);
    expect(app.state.pagination.hasMore).toBe(false);
    expect(app.visibleRequests).toHaveLength(1);
    expect(app.requests[1]?.tab).toBe("summer");
  });

  it("deduplicates simultaneous drain triggers on a Summer entry", async () => {
    const app = harness({ canada: 500, summer: 225 }, "summer");
    await app.start();
    void app.drain();
    void app.drain();
    await vi.runAllTimersAsync();
    expect(app.paints).toEqual([100, 200, 225]);
    expect(app.visibleRequests).toHaveLength(3);
  });

  it.each(["cancel", "invalidate"] as const)("aborts an obsolete continuation on %s", async (action) => {
    const app = harness({ canada: 225 });
    app.onRequest((request) => { if (request.offset === 100) app[action](); });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests).toHaveLength(2);
    expect(app.requests[1]?.signal.aborted).toBe(true);
    expect(app.state.items).toHaveLength(100);
  });

  it("preserves the newest roles after three failed continuation requests", async () => {
    const app = harness({ canada: 225 });
    app.onRequest((request) => { if (request.offset >= 100) throw new Error("Offline"); });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.state.items).toHaveLength(100);
    expect(app.state.listError).toBeNull();
    expect(app.requests.filter((request) => request.offset === 100)).toHaveLength(3);
    expect(app.requests.every(({ tab }) => tab === "canada")).toBe(true);
  });

  it("restarts the head when the catalog changes during pagination", async () => {
    const app = harness({ canada: 225 });
    let changed = false;
    app.onRequest((request) => {
      if (!changed && request.offset === 100) { changed = true; app.changeCatalog(); }
    });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.state.items).toHaveLength(225);
    expect(app.state.items.every((role) => role.id.startsWith("new-"))).toBe(true);
    expect(app.state.rolesContentVersion).toBe("c2");
    expect(app.visibleRequests.length).toBeLessThan(8);
  });

  it("preserves the head at the existing 5,000-role limit", async () => {
    const app = harness({ canada: 5_003 });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.state.items).toHaveLength(5_000);
    expect(app.state.items[0]?.id).toBe("canada-0");
    expect(app.state.items.at(-1)?.id).toBe("canada-4999");
  });

  it("pauses when hidden and resumes without repeating the head", async () => {
    const app = harness({ canada: 225 });
    await app.start();
    app.document.visibilityState = "hidden";
    await vi.runAllTimersAsync();
    expect(app.requests).toHaveLength(1);
    app.document.visibilityState = "visible";
    const resumed = app.drain();
    await vi.runAllTimersAsync();
    await resumed;
    expect(app.state.items).toHaveLength(225);
    expect(app.visibleRequests.filter((request) => request.offset === 0)).toHaveLength(1);
  });

  it("revalidates saved cards while an earlier status poll is pending", async () => {
    const app = harness({ canada: 25 });
    await app.start();
    app.cancel();
    let release!: () => void;
    app.statusFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      release = () => resolve(new Response(null, { status: 304 }));
    }));
    const pending = app.poll();
    app.state.showingCachedRoles = true;
    app.changeCatalog();
    const retry = app.poll();
    await vi.advanceTimersByTimeAsync(1);
    expect(app.state.showingCachedRoles).toBe(false);
    expect(app.state.items.every((role) => role.id.startsWith("new-"))).toBe(true);
    release();
    await Promise.all([pending, retry]);
    await vi.runAllTimersAsync();
    expect(app.state.items).toHaveLength(25);
  });

  it("waits for all Canada card chunks to paint before any Summer request", async () => {
    const app = harness({ canada: 225, summer: 205 });
    let finishPaint!: () => void;
    app.onAppend(() => new Promise<void>((resolve) => { finishPaint = resolve; }));
    await app.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(app.paints).toEqual([100]);
    expect(app.requests.map(({ tab }) => tab)).toEqual(["canada", "canada"]);
    finishPaint();
    await vi.runAllTimersAsync();
    expect(app.paints).toEqual([100, 225]);
    expect(app.snapshot("summer")?.items).toHaveLength(205);
  });

  it("keeps return-visit cards instant but waits for the live Canada feed before prefetching", async () => {
    const app = harness({ canada: 225, summer: 205 });
    app.restore({ items: [{ id: "saved-canada", listingId: "saved-canada", listingType: "internship" }],
      pagination: { limit: 1, offset: 0, total: 1, hasMore: false, nextOffset: null }, version: "old", contentVersion: "old" });
    let release!: () => void;
    app.onRequest((request) => request.tab === "canada" && request.offset === 0
      ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    const loading = app.start();
    expect(app.paints).toEqual([1]);
    expect(app.state.showingCachedRoles).toBe(true);
    await app.prefetch();
    expect(app.requests).toHaveLength(1);
    release();
    await loading;
    await vi.runAllTimersAsync();
    expect(app.paints).toEqual([1, 100, 225]);
    expect(app.snapshot("summer")?.items).toHaveLength(205);
  });

  it.each(["cancel", "invalidate"] as const)("discards late prefetch responses after %s", async (action) => {
    const app = harness();
    app.onRequest((request) => { if (request.tab === "summer") app[action](); });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests.map(({ tab }) => tab)).toEqual(["canada", "summer"]);
    expect(app.requests[1]?.signal.aborted).toBe(true);
    expect(app.snapshot("summer")).toBeUndefined();
    expect(app.state.items).toHaveLength(63);
  });

  it("deduplicates background triggers and resumes partial Summer pages after visibility returns", async () => {
    const app = harness({ canada: 20, summer: 250 });
    app.onRequest((request) => { if (request.tab === "summer" && request.offset === 100) app.pausePrefetch(); });
    await app.start();
    void app.drain();
    void app.prefetch();
    await vi.runAllTimersAsync();
    expect(app.snapshot("summer")?.items).toHaveLength(100);
    expect(app.requests.filter(({ tab, offset }) => tab === "summer" && offset === 0)).toHaveLength(1);
    app.onRequest(undefined);
    app.document.visibilityState = "visible";
    void app.drain();
    void app.drain();
    await vi.runAllTimersAsync();
    expect(app.snapshot("summer")?.items).toHaveLength(250);
    expect(app.requests.filter(({ tab, offset }) => tab === "summer" && offset === 0)).toHaveLength(1);
    expect(app.paints).toEqual([20]);
  });

  it("never mixes old and new Summer offsets or replaces visible Canada while prefetching", async () => {
    const app = harness({ canada: 20, summer: 250 });
    let changed = false;
    app.onRequest((request) => {
      if (request.tab === "summer" && request.offset === 100 && !changed) {
        changed = true;
        app.changeCatalog();
      }
    });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.snapshot("summer")?.items).toHaveLength(250);
    expect(app.snapshot("summer")?.items.every(({ id }) => id.startsWith("new-"))).toBe(true);
    expect(app.state.items.every(({ id }) => id.startsWith("canada-"))).toBe(true);
    expect(app.state.rolesContentVersion).toBe("c1");
    expect(app.paints).toEqual([20]);
  });

  it("bounds Summer restarts when the catalog changes on every continuation", async () => {
    const app = harness({ canada: 20, summer: 250 });
    app.onRequest((request) => { if (request.tab === "summer" && request.offset > 0) app.changeCatalog(); });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests.filter(({ tab }) => tab === "summer")).toHaveLength(6);
    expect(app.snapshot("summer")).toBeUndefined();
    expect(app.state.listError).toBeNull();
  });

  it("uses seasonal and remembered per-tab filters without changing Canada's selection", async () => {
    const app = harness();
    app.state.tabSeasonFilters.set("main", ["winter", "unknown"]);
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests.find(({ tab }) => tab === "summer")?.seasons).toEqual(["summer"]);
    expect(app.requests.find(({ tab }) => tab === "main")?.seasons).toEqual(["winter", "unknown"]);
    expect(app.requests.find(({ tab }) => tab === "fall")?.seasons).toEqual(["fall"]);
    expect(app.requests.find(({ tab }) => tab === "winter")?.seasons).toEqual(["winter"]);
    expect(app.state.activeTab).toBe("canada");
  });

  it("bounds prefetch failures and preserves the visible feed", async () => {
    const app = harness();
    app.onRequest((request) => { if (request.tab === "summer") throw new Error("Offline"); });
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests.filter(({ tab }) => tab === "summer")).toHaveLength(3);
    expect(app.requests.some(({ tab }) => tab === "main")).toBe(true);
    expect(app.state.listError).toBeNull();
    expect(app.paints).toEqual([63]);
  });

  it("times out a stalled prefetch without changing Canada's loading state", async () => {
    const app = harness();
    app.onRequest((request) => request.tab === "summer" ? new Promise<void>((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }) : undefined);
    await app.start();
    await vi.runAllTimersAsync();
    expect(app.requests.map(({ tab }) => tab)).toEqual(["canada", "summer"]);
    expect(app.state.prefetchController).toBeNull();
    expect(app.state.loading).toBe(false);
    expect(app.state.loadingMore).toBe(false);
    expect(app.state.listError).toBeNull();
  });
});
