import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const runtime = [
  source.slice(source.indexOf("const SERVER_ROLE_TABS"), source.indexOf("function seasonFilterLabel(")),
  source.slice(source.indexOf("function renderRoleTabs("), source.indexOf("function handleRoleTabKeydown(")),
  source.slice(source.indexOf("function renderRoles("), source.indexOf("function renderCurrentSource(")),
  source.slice(source.indexOf("function handleFilterChange("), source.indexOf("function readSavedViews(")),
].join("\n").replaceAll("export ", "");

function harness(data: unknown) {
  const state = {
    activeTab: "canada", activeView: "roles", tabSeasonFilters: new Map(), data,
    items: [{ id: "canada-role" }], loading: false, loadingMore: false,
    showingCachedRoles: true, intentRevision: 0, requestRevision: 0, roleRenderRevision: 0,
    roleRenderPending: null as Promise<void> | null, tabSnapshots: new Map(), version: "v1", rolesContentVersion: "c1",
  };
  const buttons = ["canada", "summer"].map((tab) => ({
    id: `${tab}-tab`, dataset: { roleTab: tab },
    classList: { toggle: vi.fn() }, setAttribute: vi.fn(), querySelector: () => null,
  }));
  const list = { innerHTML: "Canada role cards", setAttribute: vi.fn(), querySelectorAll: () => [] };
  const panel = { setAttribute: vi.fn() };
  const heading = { textContent: "Open roles · Canada" };
  const seasonSelect = {
    dataset: {}, options: ["all", "summer", "unknown"].map((value) => ({ value, selected: value !== "all" })),
  };
  const elements: Record<string, unknown> = {
    "#role-list": list, "#jobs-scroll": panel, "#results-heading": heading, "#season-filter": seasonSelect,
  };
  const ensureRolesLoaded = vi.fn(() => new Promise(() => undefined));
  const appendRoleCards = vi.fn();
  const context = createContext({
    state, window: {}, ROLE_SEASON_FILTERS: ["winter", "spring", "summer", "fall", "unknown"],
    document: {
      querySelectorAll: () => buttons,
      querySelector: () => buttons.find((button) => button.dataset.roleTab === state.activeTab),
    },
    $: (selector: string) => elements[selector],
    invalidateForIntent: () => { state.intentRevision += 1; },
    syncUiStateToUrl: vi.fn(), isSavedRoleView: () => false, isMatchesRoleView: () => false,
    readFilters: () => ({ tab: state.activeTab }), roleFiltersKey: ({ tab }: { tab: string }) => tab,
    getTabSnapshot: (cache: Map<string, unknown>, key: string) => cache.get(key), restoreListingSnapshot: () => false,
    freshPagination: () => ({ total: 0, hasMore: false }), ensureRolesLoaded,
    pendingVisibleRoles: (items: unknown) => items, renderChrome: vi.fn(),
    canLoadMoreRoles: () => false, maybeDrainRemainingRoles: vi.fn(), INITIAL_PAGE_SIZE: 5, LIST_RENDER_CAP: 5_000,
    prefetchRoleTabs: vi.fn(), renderNavigation: vi.fn(), renderViewChrome: vi.fn(),
    renderActiveFilters: vi.fn(), renderFeatured: vi.fn(), updateRoleListChrome: vi.fn(),
    tableRoles: () => state.items, populateLocationFilter: vi.fn(),
    roleRowHtml: (role: { id: string }) => role.id, bindCompanyLogos: vi.fn(), bindRoleRow: vi.fn(),
    syncSelectedRoleState: vi.fn(), refreshRoleMotion: vi.fn(),
    roleListHeading: () => `Open roles · ${state.activeTab}`,
    rolesLoadingMarkup: () => "Loading Summer roles", formatNumber: String,
    rolesEmptyMarkup: (title: string) => title, closeRoleDetail: vi.fn(),
    appendRoleCards, wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  runInContext(runtime, context);
  return {
    state, buttons, list, panel, heading, ensureRolesLoaded, appendRoleCards,
    switchToSummer: () => { runInContext('selectRoleTab("summer"); handleFilterChange();', context); },
  };
}

afterEach(() => vi.useRealTimers());

describe("role tab feedback during a delayed request", () => {
  it.each([null, { counts: { canada: 12, summer: 30 } }])(
    "selects Summer and replaces Canada cards before its response arrives (data: %j)", (data) => {
      const app = harness(data);
      app.switchToSummer();
      expect(app.state.activeTab).toBe("summer");
      expect(app.buttons[0]?.setAttribute).toHaveBeenCalledWith("aria-selected", "false");
      expect(app.buttons[1]?.setAttribute).toHaveBeenCalledWith("aria-selected", "true");
      expect(app.panel.setAttribute).toHaveBeenCalledWith("aria-labelledby", "summer-tab");
      expect(app.state.items).toEqual([]);
      expect(app.list.innerHTML).toBe("Loading Summer roles");
      expect(app.heading.textContent).toBe("Open roles · summer");
      expect(app.ensureRolesLoaded).toHaveBeenCalledWith(1);
    },
  );

  it("replaces Canada with a prefetched Summer snapshot immediately", () => {
    const app = harness({ counts: { canada: 12, summer: 30 } });
    app.state.tabSnapshots.set("summer", {
      items: [{ id: "summer-role" }], version: "v1", contentVersion: "c1",
      pagination: { total: 1, hasMore: false },
    });
    app.switchToSummer();
    expect(app.buttons[1]?.setAttribute).toHaveBeenCalledWith("aria-selected", "true");
    expect(app.state.items).toEqual([{ id: "summer-role" }]);
    expect(app.list.innerHTML).toBe("summer-role");
    expect(app.ensureRolesLoaded).not.toHaveBeenCalled();
  });

  it("keeps the fully prefetched Summer feed when only crawl status changed", () => {
    const app = harness({ counts: { canada: 12, summer: 30 } });
    app.state.version = "heartbeat-2";
    app.state.tabSnapshots.set("summer", {
      items: [{ id: "summer-role" }], version: "v1", contentVersion: "c1",
      pagination: { total: 1, hasMore: false },
    });
    app.switchToSummer();
    expect(app.list.innerHTML).toBe("summer-role");
    expect(app.ensureRolesLoaded).not.toHaveBeenCalled();
  });

  it("shows a prefetched empty result without a redundant loading request", () => {
    const app = harness({ counts: { canada: 12, summer: 0 } });
    app.state.tabSnapshots.set("summer", {
      items: [], version: "v1", contentVersion: "c1", pagination: { total: 0, hasMore: false },
    });
    app.switchToSummer();
    expect(app.list.innerHTML).toBe("No roles match these filters");
    expect(app.ensureRolesLoaded).not.toHaveBeenCalled();
  });

  it("revalidates an outdated prefetched Summer feed after painting it", () => {
    const app = harness({ counts: { canada: 12, summer: 30 } });
    app.state.tabSnapshots.set("summer", {
      items: [{ id: "summer-role" }], version: "old", contentVersion: "old-content",
      pagination: { total: 1, hasMore: false },
    });
    app.switchToSummer();
    expect(app.list.innerHTML).toBe("summer-role");
    expect(app.ensureRolesLoaded).toHaveBeenCalledWith(1, { silent: true });
  });

  it("paints a cached first screen immediately and yields before the remaining cards", async () => {
    vi.useFakeTimers();
    const app = harness({ counts: { canada: 12, summer: 250 } });
    const items = Array.from({ length: 250 }, (_, index) => ({ id: `summer-${index}|` }));
    app.state.tabSnapshots.set("summer", {
      items, version: "v1", contentVersion: "c1", pagination: { total: 250, hasMore: false },
    });
    app.switchToSummer();
    expect(app.list.innerHTML).toBe(items.slice(0, 5).map(({ id }) => id).join(""));
    expect(app.appendRoleCards).not.toHaveBeenCalled();
    expect(app.ensureRolesLoaded).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(app.appendRoleCards).toHaveBeenCalledWith(items.slice(5), app.state.roleRenderRevision);
    expect(app.state.roleRenderPending).toBeNull();
  });

  it("drops a queued cache render when a new request supersedes it", async () => {
    vi.useFakeTimers();
    const app = harness({ counts: { canada: 12, summer: 250 } });
    app.state.tabSnapshots.set("summer", {
      items: Array.from({ length: 250 }, (_, index) => ({ id: `summer-${index}` })),
      version: "v1", contentVersion: "c1", pagination: { total: 250, hasMore: false },
    });
    app.switchToSummer();
    app.state.requestRevision += 1;
    await vi.runAllTimersAsync();
    expect(app.appendRoleCards).not.toHaveBeenCalled();
  });
});

describe("crawl diagnostics while browsing roles", () => {
  it("keeps a large error history from blocking tab clicks with thousands of hidden rows", () => {
    const elements: Record<string, { textContent: string; innerHTML: string; classList: { toggle: ReturnType<typeof vi.fn> } }> = {};
    const failureRowHtml = vi.fn((failure: { id: number }) => `<div>${failure.id}</div>`);
    const context = createContext({
      state: { sourcesExpanded: false }, FAILURE_PREVIEW_LIMIT: 20,
      $: (selector: string) => elements[selector] ??= { textContent: "", innerHTML: "", classList: { toggle: vi.fn() } },
      sourceHealthCounts: () => ({ success: 0, partial: 0, failed: 0, unchecked: 0, rows: [] }),
      isScanActive: () => false, escapeHtml: String, formatNumber: (value: number) => value.toLocaleString("en-US"),
      failureRowHtml, renderSourceMarquee: vi.fn(),
      data: { failures24h: Array.from({ length: 18_636 }, (_, id) => ({ id })) },
    });
    runInContext(source.slice(source.indexOf("function renderSources("), source.indexOf("function renderChrome(")), context);
    runInContext("renderSources(data)", context);
    expect(failureRowHtml).toHaveBeenCalledTimes(20);
    expect(elements["#failure-window"]?.textContent).toBe("18,636 errors · Past 24 hours · Showing latest 20");
    expect(elements["#failure-list"]?.innerHTML).toContain("<div>19</div>");
    expect(elements["#failure-list"]?.innerHTML).not.toContain("<div>20</div>");
  });
});
