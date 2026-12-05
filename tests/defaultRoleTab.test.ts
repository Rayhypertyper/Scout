import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
// Exercise the shipped startup functions in order, including the saved device
// preference that previously changed Canada to Summer after the first paint.
const startupSource = [
  source.slice(source.indexOf("const SERVER_ROLE_TABS"), source.indexOf("function seasonFilterLabel(")),
  source.slice(source.indexOf("const DEFAULT_DASHBOARD_SETTINGS"), source.indexOf("const COMPANY_DOMAIN_ALIASES")),
  source.slice(source.indexOf("export function normalizeRoleView("), source.indexOf("function initialRoleView()")),
  source.slice(source.indexOf("function normalizeDashboardSettings("), source.indexOf("function persistDashboardSettings()")),
  source.slice(source.indexOf("function restoreTheme()"), source.indexOf("async function initialLoad()")),
  source.slice(source.indexOf("function restoreUiStateFromUrl()"), source.indexOf("function rolesPath(")),
].join("\n").replaceAll("export ", "");

function startup(path: string, savedTab = "summer") {
  const state = { activeTab: "canada", tabSeasonFilters: new Map<string, string[]>(), settings: { defaultTab: "canada" } };
  const seasonSelect = {
    dataset: { multiSelectAllValue: "all" },
    options: ["all", "winter", "spring", "summer", "fall", "unknown"].map((value) => ({
      value, selected: ["summer", "unknown"].includes(value),
    })),
  };
  const sortSelect = { value: "posted" };
  const storedSettings = JSON.stringify({ defaultTab: savedTab, theme: "dark", defaultSort: "company" });
  const applyThemePreference = vi.fn();
  const context = createContext({
    state,
    URL,
    URLSearchParams,
    ROLE_SEASON_FILTERS: ["winter", "spring", "summer", "fall", "unknown"],
    DASHBOARD_SETTINGS_KEY: "roleradar.settings",
    APPLICATION_STAGE_VALUES: new Set(),
    LEGACY_APPLICATION_STAGE_MAP: new Map(),
    localStorage: { getItem: (key: string) => key === "roleradar.settings" ? storedSettings : null },
    window: { location: new URL(path, "http://127.0.0.1:4173") },
    $: (selector: string) => selector === "#season-filter" ? seasonSelect : selector === "#sort-filter" ? sortSelect : null,
    applyThemePreference,
    applyMotionPreference: vi.fn(),
    renderSettings: vi.fn(),
    syncSearchInputs: vi.fn(),
    renderActiveFilters: vi.fn(),
  });
  runInContext(startupSource, context);
  runInContext("restoreTheme()", context);
  expect(state.activeTab).toBe(savedTab);
  runInContext("restoreUiStateFromUrl()", context);
  return {
    state, applyThemePreference,
    sort: () => sortSelect.value,
    seasons: () => seasonSelect.options.filter((option) => option.selected && option.value !== "all").map((option) => option.value),
    switchTab: (tab: string) => { context.nextTab = tab; runInContext("selectRoleTab(nextTab)", context); },
  };
}

describe("default role tab on workspace entry", () => {
  it("opens Canada after the root redirect despite a saved Summer preference", () => {
    const app = startup("/jobs?view=all");
    expect(app.state.activeTab).toBe("canada");
    expect(app.state.settings.defaultTab).toBe("summer");
    expect(app.applyThemePreference).toHaveBeenCalledWith("dark");
    expect(app.sort()).toBe("recent");
  });

  it.each(["/jobs", "/jobs?tab=canada", "/jobs?tab=canada&sort=invalid"])(
    "shows the newest discoveries despite an older saved sort: %s", (path) => {
      expect(startup(path, "canada").sort()).toBe("recent");
    },
  );

  it.each(["posted", "company", "recent", "relevance"])("overrides an old Canada %s sort with discovery order", (sort) => {
    expect(startup(`/jobs?tab=canada&sort=${sort}`).sort()).toBe("recent");
  });

  it.each(["summer", "fall", "winter", "main", "internship", "quant", "non-intern", "saved"])("uses discovery order despite saved sorts on %s", (tab) => {
    const app = startup(`/jobs?tab=${tab}&sort=company`);
    expect(app.sort()).toBe("recent");
    app.switchTab("canada");
    app.switchTab(tab);
    expect(app.sort()).toBe("recent");
  });

  it.each(["/jobs", "/jobs?view=all&tab=", "/jobs?view=all&tab=invalid"])(
    "opens Canada for an unspecified or invalid tab in %s", (path) => {
      expect(startup(path).state.activeTab).toBe("canada");
    },
  );

  it.each(["canada", "summer", "fall", "winter", "main", "saved"])("honors an explicit %s tab link", (tab) => {
    expect(startup(`/jobs?view=all&tab=${tab}`).state.activeTab).toBe(tab);
  });
});

describe("season filters when switching role tabs", () => {
  it.each(["summer", "fall", "winter"])("restores Canada after visiting %s", (tab) => {
    const app = startup("/jobs?tab=canada");
    app.switchTab(tab);
    expect(app.seasons()).toEqual([tab]);
    app.switchTab("canada");
    expect(app.seasons()).toEqual(["summer", "unknown"]);
  });

  it.each(["fall", "winter"])("uses Canada's defaults when entering directly from %s", (tab) => {
    const app = startup(`/jobs?tab=${tab}`);
    expect(app.seasons()).toEqual([tab]);
    app.switchTab("canada");
    expect(app.seasons()).toEqual(["summer", "unknown"]);
  });

  it.each([
    ["all", []],
    ["winter", ["winter"]],
    ["fall&season=unknown", ["fall", "unknown"]],
  ])("preserves Canada's explicit %s selection through seasonal tabs", (query, expected) => {
    const app = startup(`/jobs?tab=canada&season=${query}`);
    app.switchTab("fall");
    app.switchTab("winter");
    app.switchTab("canada");
    expect(app.seasons()).toEqual(expected);
  });

  it("keeps an explicit Fall filter on Canada separate from the All tab", () => {
    const app = startup("/jobs?tab=canada&season=fall");
    app.switchTab("main");
    expect(app.seasons()).toEqual(["summer", "unknown"]);
    app.switchTab("fall");
    app.switchTab("canada");
    expect(app.seasons()).toEqual(["fall"]);
  });
});
