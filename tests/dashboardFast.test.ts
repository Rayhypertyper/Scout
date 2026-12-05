import { saveListingDestination } from "../src/deduplication/destinations.js";
import { LISTING_DUPLICATE_WINDOW_MS } from "../src/deduplication/window.js";
import { mkdirSync, mkdtempSync, rmSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resolveSettings } from "../src/config/settings.js";
import { normalizeCatalogSourceUrl } from "../src/config/sourceCatalog.js";
import { ZSHAH_DASHBOARD_URL, ZSHAH_REPOSITORY_URL } from "../src/config/zshahSource.js";
import { USENO_INTERNSHIP_MASTERLIST_URL } from "../src/extractors/useno.js";
import { InternshipDatabase } from "../src/database/db.js";
import { QualificationDetailsSchema } from "../src/domain/schemas.js";
import type { Internship } from "../src/domain/schemas.js";
import type { CrawlResult, ScoutRunOptions } from "../src/domain/types.js";
import type { ScoutExecution } from "../src/scout.js";
import { GrindJobBoardClient } from "../src/integrations/grindJobBoard.js";
import { analyzed, makeCmpaInternship, makeInternship, makeManulifeInternship } from "./helpers.js";
import { dashboardLocalDayKey, parseDashboardSortDate } from "../src/dashboardSort.js";

import { dashboardAccountHeaders, installDashboardAccountFixture, DASHBOARD_TEST_USER } from "./dashboardAccountFixture.js";
import { accountActionScope } from "../src/database/accountActions.js";
import { setAuthGatewayFactoryForTests } from "../src/auth/router.js";
import { createSupabaseAuthGateway } from "../src/auth/provider.js";
import { clearResponseRepresentationCacheForTests, getResponseRepresentationCacheStatsForTests } from "../src/dashboard/http.js";

interface CapturedResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
  writeHead(status: number, headers: Record<string, string>): void;
  end(body?: Buffer | string): void;
}

function response(): CapturedResponse {
  return {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    },
  };
}

function request(method: string, url: string, headers: Record<string, string> = {}, body?: unknown): Record<string, unknown> {
  return {
    method,
    url,
    headers: { ...(url.startsWith("/api/") ? dashboardAccountHeaders() : {}), ...headers },
    ...(body === undefined ? {} : {
      async *[Symbol.asyncIterator](): AsyncGenerator<string> {
        yield JSON.stringify(body);
      },
    }),
  };
}

function crawl(jobs: Internship[], sourceUrl = "https://example.com/careers"): CrawlResult {
  const analyzedJobs = jobs.map(analyzed);
  return {
    sourcesRequested: 1,
    sourcesCompleted: 1,
    sourcesSuccessful: 1,
    sourcesPartiallyCompleted: 0,
    sourcesFailed: 0,
    pagesVisited: 1,
    potentialPostingsInspected: jobs.length,
    jobs: analyzedJobs,
    failures: [],
    closedPages: [],
    completedSourceUrls: [sourceUrl],
    sourceResults: [{
      sourceUrl,
      pagesVisited: 1,
      potentialPostingsInspected: jobs.length,
      jobs: analyzedJobs,
      failures: [],
      closedPages: [],
      completed: true,
      coverageComplete: true,
    }],
  };
}

describe("dashboard fast API", () => {
  const originalScoutEdition = process.env.SCOUT_EDITION;
  let requestHandler: typeof import("../src/dashboard.js").requestHandler;
  let setFastSnapshotReadHookForTests: typeof import("../src/dashboard.js").setFastSnapshotReadHookForTests;
  let setFastRunRevisionCaptureHookForTests: typeof import("../src/dashboard.js").setFastRunRevisionCaptureHookForTests;
  let setFastStartupWatcherBaselineGapHookForTests: typeof import("../src/dashboard.js").setFastStartupWatcherBaselineGapHookForTests;
  let setFastStartupWatcherAfterBaselineHookForTests: typeof import("../src/dashboard.js").setFastStartupWatcherAfterBaselineHookForTests;
  let setFastDashboardIndexBuildHookForTests: typeof import("../src/dashboard.js").setFastDashboardIndexBuildHookForTests;
  let closeFastRevisionTrackersForTests: typeof import("../src/dashboard.js").closeFastRevisionTrackersForTests;
  let clearFastDashboardCacheForTests: typeof import("../src/dashboard.js").clearFastDashboardCacheForTests;
  let clearDashboardDataCacheForTests: typeof import("../src/dashboard.js").clearDashboardDataCacheForTests;
  let prewarmFastDashboardIndexForTests: typeof import("../src/dashboard.js").prewarmFastDashboardIndexForTests;
  let setFastPrewarmTimeoutForTests: typeof import("../src/dashboard.js").setFastPrewarmTimeoutForTests;
  let setFastVerificationReadTimeoutForTests: typeof import("../src/dashboard.js").setFastVerificationReadTimeoutForTests;
  let getVerificationSnapshotInflightSizeForTests: typeof import("../src/dashboard.js").getVerificationSnapshotInflightSizeForTests;
  let clearVerificationSnapshotCacheForTests: typeof import("../src/dashboard.js").clearVerificationSnapshotCacheForTests;
  let setDashboardScoutRunnerForTests: typeof import("../src/dashboard.js").setDashboardScoutRunnerForTests;
  let setDashboardEditionForTests: typeof import("../src/dashboard.js").setDashboardEditionForTests;
  let setDashboardCrawlLauncherForTests: typeof import("../src/dashboard.js").setDashboardCrawlLauncherForTests;
  let resetDashboardScanStateForTests: typeof import("../src/dashboard.js").resetDashboardScanStateForTests;
  let startDashboardStartupScanForTests: typeof import("../src/dashboard.js").startDashboardStartupScanForTests;
  let startDashboardRunWatcherForTests: typeof import("../src/dashboard.js").startDashboardRunWatcherForTests;
  let prepareDashboardRunWatcherForTests: typeof import("../src/dashboard.js").prepareDashboardRunWatcherForTests;
  let pollDashboardRunWatcherForTests: typeof import("../src/dashboard.js").pollDashboardRunWatcherForTests;
  let stopDashboardRunWatcherForTests: typeof import("../src/dashboard.js").stopDashboardRunWatcherForTests;
  let getDashboardRunWatcherStateForTests: typeof import("../src/dashboard.js").getDashboardRunWatcherStateForTests;
  let databasePath = "";
  let directory = "";
  let restoreAuth: () => void;

  beforeAll(async () => {
    restoreAuth = installDashboardAccountFixture();
    // These tests exercise the local crawler-administration APIs. Explicitly
    // use the Personal edition instead of relying on an ambient deployment
    // default that now safely resolves to Public.
    process.env.SCOUT_EDITION = "personal";
    directory = mkdtempSync(join(tmpdir(), "internshipmatic-dashboard-fast-"));
    const publicDirectory = join(directory, "public");
    mkdirSync(publicDirectory, { recursive: true });
    writeFileSync(join(publicDirectory, "landing.html"), '<!doctype html><title>Landing fixture</title><link rel="stylesheet" href="/landing.css"><script src="/landing.js"></script>');
    writeFileSync(join(publicDirectory, "landing.css"), "body { background: #f2f0e9; }");
    writeFileSync(join(publicDirectory, "landing.js"), "document.documentElement.dataset.landing = 'ready';");
    mkdirSync(join(publicDirectory, "assets", "brand"), { recursive: true });
    writeFileSync(join(publicDirectory, "assets", "brand", "roleradar-mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"></svg>');
    writeFileSync(join(publicDirectory, "index.html"), '<!doctype html><title>Listings fixture</title><link rel="stylesheet" href="/styles.css"><script src="/app.js"></script>');
    writeFileSync(join(publicDirectory, "styles.css"), "body { background: white; }");
    writeFileSync(join(publicDirectory, "app.js"), "document.documentElement.dataset.listings = 'ready';");
    process.env.INTERNSHIPMATIC_ROOT = directory;
    process.env.DASHBOARD_SKIP_LIVE_BOARD = "1";
    process.env.DASHBOARD_SKIP_STARTUP_SCAN = "1";
    process.env.SCOUT_OUTPUT_DIR = join(directory, "output", "live");
    process.env.GRIND_JOB_BOARD_CACHE_PATH = join(directory, "missing-board-cache.json");
    ({ requestHandler, setFastSnapshotReadHookForTests, setFastRunRevisionCaptureHookForTests, setFastStartupWatcherBaselineGapHookForTests, setFastStartupWatcherAfterBaselineHookForTests, setFastDashboardIndexBuildHookForTests, closeFastRevisionTrackersForTests, clearFastDashboardCacheForTests, clearDashboardDataCacheForTests, prewarmFastDashboardIndexForTests, setFastPrewarmTimeoutForTests, setFastVerificationReadTimeoutForTests, getVerificationSnapshotInflightSizeForTests, clearVerificationSnapshotCacheForTests, setDashboardScoutRunnerForTests, setDashboardEditionForTests, setDashboardCrawlLauncherForTests, resetDashboardScanStateForTests, startDashboardStartupScanForTests, startDashboardRunWatcherForTests, prepareDashboardRunWatcherForTests, pollDashboardRunWatcherForTests, stopDashboardRunWatcherForTests, getDashboardRunWatcherStateForTests } = await import("../src/dashboard.js"));
    const scoped = <Args extends unknown[], Result>(callback: (...args: Args) => Result) =>
      (...args: Args): Result => accountActionScope.run({ userId: DASHBOARD_TEST_USER }, () => callback(...args));
    prewarmFastDashboardIndexForTests = scoped(prewarmFastDashboardIndexForTests);
    startDashboardStartupScanForTests = scoped(startDashboardStartupScanForTests);
    startDashboardRunWatcherForTests = scoped(startDashboardRunWatcherForTests);
    prepareDashboardRunWatcherForTests = scoped(prepareDashboardRunWatcherForTests);
    pollDashboardRunWatcherForTests = scoped(pollDashboardRunWatcherForTests);


    databasePath = join(directory, "dashboard.db");
    const settings = resolveSettings({ databasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(databasePath);
    const roles = [
      makeInternship({ id: "summer-1", company: "Acme Labs", applicationUrl: "https://boards.greenhouse.io/acme/jobs/101/apply", postingUrl: "https://boards.greenhouse.io/acme/jobs/101" }),
      makeInternship({ id: "summer-2", company: "Beta Labs", applicationUrl: "https://boards.greenhouse.io/beta/jobs/102/apply", postingUrl: "https://boards.greenhouse.io/beta/jobs/102" }),
    ];
    const runId = database.startRun(options);
    database.persistRun(runId, crawl(roles), 2);
    database.close();
  });

  async function readRoleList(url: string, targetDatabasePath = databasePath): Promise<{
    response: CapturedResponse;
    payload: { version: string; items: Array<{ id: string; company: string }> };
  }> {
    const captured = response();
    await requestHandler(request("GET", url) as never, captured as never, targetDatabasePath);
    return {
      response: captured,
      payload: JSON.parse(captured.body.toString("utf8")) as {
        version: string;
        items: Array<{ id: string; company: string }>;
      },
    };
  }

  async function waitForRoleList(
    url: string,
    predicate: (payload: { version: string; items: Array<{ id: string; company: string }> }) => boolean,
    targetDatabasePath = databasePath,
  ): Promise<{
    response: CapturedResponse;
    payload: { version: string; items: Array<{ id: string; company: string }> };
  }> {
    let latest = await readRoleList(url, targetDatabasePath);
    for (let attempt = 0; attempt < 50 && !predicate(latest.payload); attempt += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      latest = await readRoleList(url, targetDatabasePath);
    }
    return latest;
  }

  afterAll(() => {
    restoreAuth();
    setFastSnapshotReadHookForTests(null);
    setFastRunRevisionCaptureHookForTests(null);
    setFastStartupWatcherBaselineGapHookForTests(null);
    setFastStartupWatcherAfterBaselineHookForTests(null);
    setFastDashboardIndexBuildHookForTests(null);
    setDashboardScoutRunnerForTests(null);
    setDashboardCrawlLauncherForTests(null);
    resetDashboardScanStateForTests();
    stopDashboardRunWatcherForTests();
    closeFastRevisionTrackersForTests();
    clearDashboardDataCacheForTests();
    rmSync(directory, { recursive: true, force: true });
    delete process.env.INTERNSHIPMATIC_ROOT;
    delete process.env.DASHBOARD_SKIP_LIVE_BOARD;
    delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    delete process.env.SCOUT_OUTPUT_DIR;
    delete process.env.GRIND_JOB_BOARD_CACHE_PATH;
    if (originalScoutEdition === undefined) delete process.env.SCOUT_EDITION;
    else process.env.SCOUT_EDITION = originalScoutEdition;
  });

  it("loads a complete analytics summary without a role-page request", async () => {
    clearFastDashboardCacheForTests();
    const captured = response();
    const build = vi.fn(() => { throw new Error("Analytics must not build role cards"); });
    setFastDashboardIndexBuildHookForTests(build);
    try {
      await requestHandler(request("GET", "/api/analytics") as never, captured as never, databasePath);
      expect(build).not.toHaveBeenCalled();
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
    }
    expect(captured.statusCode).toBe(200);
    const payload = JSON.parse(captured.body.toString("utf8")) as {
      contract: string;
      stats: { open: number; closed: number; hidden: number; new: number; updated: number };
      runs: Array<{ id: number }>;
      latestRun: { id: number };
      sources: Array<{ url: string; isConfigured: boolean }>;
      sourceResults: Array<{ url: string }>;
      failures24h: unknown[];
    };
    expect(payload.contract).toBe("dashboard.analytics.v1");
    expect(payload.stats.open).toBeGreaterThan(0);
    for (const field of ["closed", "new", "updated"] as const) expect(typeof payload.stats[field]).toBe("number");
    expect(payload.stats).not.toHaveProperty("hidden");
    expect(payload.runs[0]?.id).toBe(payload.latestRun.id);
    expect(payload.sources.some((source) => source.isConfigured)).toBe(true);
    expect(payload.sourceResults.length).toBeGreaterThan(0);
    expect(Array.isArray(payload.failures24h)).toBe(true);
    expect(payload).not.toHaveProperty("items");
    const unchanged = response();
    await requestHandler(request("GET", "/api/analytics", { "if-none-match": captured.headers.ETag! }) as never, unchanged as never, databasePath);
    expect(unchanged.statusCode).toBe(304);
    const head = response();
    await requestHandler(request("HEAD", "/api/analytics") as never, head as never, databasePath);
    expect(head.statusCode).toBe(200);
    expect(head.body.length).toBe(0);
    const missing = response();
    await requestHandler(request("GET", "/api/analytics") as never, missing as never, join(directory, "missing-analytics.db"));
    expect(missing.statusCode).toBe(503);
    const mutation = response();
    await requestHandler(request("POST", "/api/analytics") as never, mutation as never, databasePath);
    expect(mutation.statusCode).toBe(405);
  });

  it("counts every saved decision for the verified account, including historical roles outside the feed", async () => {
    const path = join(directory, "analytics-history.db");
    const initialized = new InternshipDatabase(path);
    initialized.close();
    const stored = new DatabaseSync(path);
    try {
      const insert = stored.prepare(`INSERT INTO user_listing_actions
        (user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at)
        VALUES (?, ?, 'internship', ?, ?, 'Historical', 'historical', 'Archived role', '2026-08-13')`);
      for (const [id, action] of [["old-1", "applied"], ["old-2", "applied"], ["old-3", "cant_fit"]]) {
        insert.run(DASHBOARD_TEST_USER, `internship:${id}`, id!, action!);
      }
      insert.run("another-account", "internship:other", "other", "cant_fit");
      const captured = response();
      await requestHandler(request("GET", "/api/analytics/account") as never, captured as never, path);
      expect(captured.statusCode).toBe(200);
      expect(JSON.parse(captured.body.toString())).toMatchObject({
        account: { status: "authenticated", userId: DASHBOARD_TEST_USER }, hiddenCount: 1, appliedRoleCount: 2,
      });
      const anonymous = response();
      await requestHandler(request("GET", "/api/analytics/account", { cookie: "" }) as never, anonymous as never, path);
      expect(JSON.parse(anonymous.body.toString())).toMatchObject({ account: { status: "anonymous" }, hiddenCount: null, appliedRoleCount: null });
      insert.run(DASHBOARD_TEST_USER, "internship:new-hidden", "new-hidden", "cant_fit");
      const updated = response();
      await requestHandler(request("GET", "/api/analytics/account") as never, updated as never, path);
      expect(JSON.parse(updated.body.toString())).toMatchObject({ hiddenCount: 2, appliedRoleCount: 2 });
    } finally {
      stored.close();
    }
  });

  it("averages the verified account's applications over the last seven days, including days without applications", async () => {
    const path = join(directory, "analytics-applications-per-day.db");
    const initialized = new InternshipDatabase(path);
    initialized.close();
    const stored = new DatabaseSync(path);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-28T16:00:00.000Z"));
    try {
      const insert = stored.prepare(`INSERT INTO user_listing_actions
        (user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at)
        VALUES (?, ?, 'internship', ?, ?, 'Historical', 'historical', 'Archived role', ?)`);
      const readCounts = async () => {
        const captured = response();
        await requestHandler(request("GET", "/api/analytics/account") as never, captured as never, path);
        expect(captured.statusCode).toBe(200);
        return JSON.parse(captured.body.toString()) as Record<string, unknown>;
      };
      expect(await readCounts()).toMatchObject({ appliedRoleCount: 0, applicationsPerDay: 0 });
      // Count the boundary and all application stages, without joining to the current feed.
      insert.run(DASHBOARD_TEST_USER, "internship:boundary", "boundary", "applied", "2026-10-21T16:00:00.000Z");
      insert.run(DASHBOARD_TEST_USER, "internship:recent", "recent", "applied", "2026-10-27T16:00:00.000Z");
      insert.run(DASHBOARD_TEST_USER, "internship:today", "today", "applied", "2026-10-28T16:00:00.000Z");
      stored.prepare("UPDATE user_listing_actions SET application_stage = 'rejected' WHERE listing_id = 'recent'").run();
      insert.run(DASHBOARD_TEST_USER, "internship:old", "old", "applied", "2026-10-21T15:59:59.999Z");
      insert.run(DASHBOARD_TEST_USER, "internship:future", "future", "applied", "2026-10-29T16:00:00.000Z");
      insert.run(DASHBOARD_TEST_USER, "internship:hidden", "hidden", "cant_fit", "2026-10-27T16:00:00.000Z");
      insert.run("another-account", "internship:other", "other", "applied", "2026-10-27T16:00:00.000Z");
      expect(await readCounts()).toMatchObject({ hiddenCount: 1, appliedRoleCount: 5, applicationsPerDay: 0.4 });
      const anonymous = response();
      await requestHandler(request("GET", "/api/analytics/account", { cookie: "" }) as never, anonymous as never, path);
      expect(JSON.parse(anonymous.body.toString())).toMatchObject({ applicationsPerDay: null });
    } finally {
      vi.useRealTimers();
      stored.close();
    }
  });

  it("keeps private crawl history out of public analytics", async () => {
    setDashboardEditionForTests("public");
    try {
      const captured = response();
      await requestHandler(request("GET", "/api/analytics") as never, captured as never, databasePath);
      expect(captured.statusCode).toBe(200);
      const payload = JSON.parse(captured.body.toString("utf8")) as Record<string, unknown>;
      expect(payload).toHaveProperty("stats");
      for (const field of ["latestRun", "runs", "sources", "sourceResults", "failures", "failures24h", "errors24h", "scan", "personalWorkspace"]) {
        expect(payload).not.toHaveProperty(field);
      }
    } finally {
      setDashboardEditionForTests("personal");
    }
  });

  it("keeps crawler analytics available when the account provider fails", async () => {
    const getCurrentUser = vi.fn(() => { throw new Error("Account provider unavailable"); });
    setAuthGatewayFactoryForTests((request, config, state) => ({
      ...createSupabaseAuthGateway(request, config, state), getCurrentUser,
    }));
    try {
      const crawler = response();
      await requestHandler(request("GET", "/api/analytics") as never, crawler as never, databasePath);
      expect(crawler.statusCode).toBe(200);
      expect(getCurrentUser).not.toHaveBeenCalled();
      const account = response();
      await requestHandler(request("GET", "/api/analytics/account") as never, account as never, databasePath);
      expect(account.statusCode).toBe(503);
      expect(getCurrentUser).toHaveBeenCalledOnce();
      expect(JSON.parse(account.body.toString())).not.toHaveProperty("hiddenCount");
    } finally {
      installDashboardAccountFixture();
    }
  });

  it("publishes ready jobs during a running source and separates card revisions from heartbeats", async () => {
    const path = join(directory, "ready-jobs.db");
    const source = "https://example.com/careers";
    const settings = resolveSettings({ databasePath: path, outputDirectory: join(directory, "ready-output") });
    const options: ScoutRunOptions = { sources: [source], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const database = new InternshipDatabase(path);
    const readChanges = async () => {
      const captured = response();
      await requestHandler(request("GET", "/api/changes") as never, captured as never, path);
      expect(captured.statusCode).toBe(200);
      return JSON.parse(captured.body.toString("utf8")) as { version: string; contentVersion: string; scan: { active: boolean } };
    };
    try {
      const first = makeInternship({ id: "already-visible", jobId: "READY-1" });
      database.persistRun(database.startRun(options), crawl([first]), 2);
      const runId = database.startRun(options);
      database.recordSourceStart(runId, source, new Date().toISOString());
      await readRoleList("/api/roles?view=all&tab=canada&season=all", path);
      const before = await readChanges();
      database.updateRunProgress(runId, { sourcesSettled: 0, sourcesCompleted: 0, pagesVisited: 1, potentialPostingsInspected: 1, internshipsDiscovered: 0 });
      const heartbeat = await readChanges();
      expect(heartbeat.version).not.toBe(before.version);
      expect(heartbeat.contentVersion).toBe(before.contentVersion);
      const now = new Date().toISOString();
      database.persistReadyJobs(runId, [analyzed(makeInternship({
        id: "newly-ready", jobId: "READY-2", company: "Fresh Labs",
        applicationUrl: "https://jobs.example.com/ready/2/apply", postingUrl: "https://jobs.example.com/ready/2",
        discoveredAt: now, lastVerifiedAt: now, deadline: null, salary: null,
      }))]);
      const after = await readChanges();
      expect(after.contentVersion).not.toBe(before.contentVersion);
      expect(after.scan.active).toBe(true);
      const listed = await waitForRoleList("/api/roles?view=all&tab=canada&season=all", (payload) => payload.items.some(({ id }) => id === "newly-ready"), path);
      expect(listed.payload.items.some(({ id }) => id === "newly-ready")).toBe(true);
      const payload = JSON.parse(listed.response.body.toString("utf8")) as { contentVersion: string };
      expect(payload.contentVersion).toBe(after.contentVersion);
      const raw = new DatabaseSync(path, { readOnly: true });
      try { expect(raw.prepare("SELECT settled FROM source_run_results WHERE run_id = ?").get(runId)).toMatchObject({ settled: 0 }); }
      finally { raw.close(); }
      database.markRunCancelled(runId);
    } finally { database.close(); }
  });

  it("serves the landing page at root for signed-in users and preserves listings at /jobs", async () => {
    const landing = response();
    await requestHandler(request("GET", "/", dashboardAccountHeaders()) as never, landing as never, databasePath);
    expect(landing.statusCode).toBe(200);
    expect(landing.headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(landing.headers["Cache-Control"]).toBe("no-store");
    expect(landing.body.toString("utf8")).toContain("Landing fixture");
    expect(landing.body.toString("utf8")).toMatch(/landing\.css\?v=[a-f0-9]{12}/);
    expect(landing.body.toString("utf8")).toMatch(/landing\.js\?v=[a-f0-9]{12}/);

    const listings = response();
    await requestHandler(request("GET", "/jobs") as never, listings as never, databasePath);
    expect(listings.statusCode).toBe(200);
    expect(listings.headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(listings.headers["Cache-Control"]).toBe("no-store");
    expect(listings.body.toString("utf8")).toContain("Listings fixture");
    expect(listings.body.toString("utf8")).toMatch(/styles\.css\?v=[a-f0-9]{12}/);
    expect(listings.body.toString("utf8")).toMatch(/app\.js\?v=[a-f0-9]{12}/);

    const listingsWithSlash = response();
    await requestHandler(request("HEAD", "/jobs/") as never, listingsWithSlash as never, databasePath);
    expect(listingsWithSlash.statusCode).toBe(200);
    expect(listingsWithSlash.body.byteLength).toBe(0);

    const brandMark = response();
    await requestHandler(request("GET", "/assets/brand/roleradar-mark.svg") as never, brandMark as never, databasePath);
    expect(brandMark.statusCode).toBe(200);
    expect(brandMark.headers["Content-Type"]).toBe("image/svg+xml");
    expect(brandMark.body.toString("utf8")).toContain("<svg");
  });

  it("serves applied roles with funnel stages and persists stage transitions", async () => {
    const applied = response();
    await requestHandler(request("POST", "/api/actions", {}, {
      listingType: "internship",
      listingId: "summer-2",
      action: "applied",
      company: "Beta Labs",
      title: "Software Engineering Intern",
    }) as never, applied as never, databasePath);
    expect(applied.statusCode).toBe(200);

    const initialApplications = response();
    await requestHandler(request("GET", "/api/applications") as never, initialApplications as never, databasePath);
    const initialPayload = JSON.parse(initialApplications.body.toString("utf8")) as {
      applications: Array<{ listingId: string; stage: string; status: string }>;
      counts: Record<string, number>;
    };
    expect(initialApplications.statusCode).toBe(200);
    expect(initialPayload.applications).toEqual(expect.arrayContaining([
      expect.objectContaining({ listingId: "summer-2", stage: "applied", status: "pending" }),
    ]));
    expect(initialPayload.counts.applied).toBe(1);

    const transitioned = response();
    await requestHandler(request("POST", "/api/applications/status", {}, {
      listingType: "internship",
      listingId: "summer-2",
      stage: "interview",
    }) as never, transitioned as never, databasePath);
    const transitionedPayload = JSON.parse(transitioned.body.toString("utf8")) as {
      stage: string;
      counts: Record<string, number>;
    };
    expect(transitioned.statusCode).toBe(200);
    expect(transitionedPayload.stage).toBe("interview");
    expect(transitionedPayload.counts.interview).toBe(1);

    const stored = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(stored.prepare("SELECT application_stage, application_status FROM user_listing_actions WHERE user_id = 'dashboard-test-user' AND listing_key = 'internship:summer-2'").get()).toEqual({
        application_stage: "interview",
        application_status: "pending",
      });
    } finally {
      stored.close();
    }

    const cleanup = response();
    await requestHandler(request("DELETE", "/api/actions?listingType=internship&listingId=summer-2") as never, cleanup as never, databasePath);
    expect(cleanup.statusCode).toBe(200);
  });

  it("filters and paginates compact cards server-side", async () => {
    const captured = response();
    await requestHandler(
      request("GET", "/api/roles?tab=summer&status=open&season=summer&season=unknown&limit=1") as never,
      captured as never,
      databasePath,
    );
    const payload = JSON.parse(captured.body.toString("utf8")) as Record<string, unknown>;
    const pagination = payload.pagination as { total: number; hasMore: boolean };
    const items = payload.items as Array<Record<string, unknown>>;
    const filters = payload.filters as { season: string | null; seasons: string[] };
    expect(captured.statusCode).toBe(200);
    expect(payload.contract).toBe("dashboard.roles.v1");
    expect(filters).toMatchObject({ season: null, seasons: ["summer", "unknown"] });
    expect(pagination.total).toBe(2);
    expect(pagination.hasMore).toBe(true);
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty("description");
    expect(items[0]).not.toHaveProperty("requiredQualifications");
    expect(items[0]).toHaveProperty("applicationUrl");
    expect(items[0]).toHaveProperty("canadianLocation", "Toronto, ON, Canada");
  });

  it("serves Fall and Winter tabs with matching listings and counts", async () => {
    const path = join(directory, "season-tabs.db");
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings: resolveSettings({ databasePath: path, outputDirectory: join(directory, "output") }),
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(path);
    try {
      const roles = ["Fall", "Winter", "Summer"].map((season, index) => makeInternship({
        id: season.toLowerCase(),
        jobId: `SEASON-${index}`,
        title: `Software Engineering Intern - ${season} 2027`,
        internshipTerm: season,
        postingUrl: `https://boards.greenhouse.io/northstar/jobs/season-${index}`,
        applicationUrl: `https://boards.greenhouse.io/northstar/jobs/season-${index}/apply`,
      }));
      database.persistRun(database.startRun(options), crawl(roles), 2);
    } finally {
      database.close();
    }

    for (const tab of ["fall", "winter"]) {
      const captured = response();
      await requestHandler(request("GET", `/api/roles?view=all&tab=${tab}&season=${tab}&limit=8`) as never, captured as never, path);
      const payload = JSON.parse(captured.body.toString("utf8")) as {
        items: Array<{ id: string }>;
        pagination: { total: number };
        counts: Record<string, number>;
      };
      expect(captured.statusCode).toBe(200);
      expect(payload.items.map(({ id }) => id)).toEqual([tab]);
      expect(payload.pagination.total).toBe(1);
      expect(payload.counts).toMatchObject({ fall: 1, winter: 1, summer: 1 });
    }
  });

  it("includes conservative sponsorship offer status on compact, detail, and live-board roles", async () => {
    const sponsorshipDatabasePath = join(directory, "sponsorship-dashboard.db");
    const settings = resolveSettings({ databasePath: sponsorshipDatabasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/sponsorship-careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const baseQualificationDetails = makeInternship().qualificationDetails;
    const sponsorshipRole = (
      id: string,
      sponsorship: Internship["qualificationDetails"]["sponsorship"],
      conflicts: Internship["qualificationDetails"]["conflicts"] = [],
    ) => makeInternship({
      id,
      company: `${id} Labs`,
      jobId: id,
      applicationUrl: `https://jobs.example/${id}/apply`,
      postingUrl: `https://jobs.example/${id}`,
      qualificationDetails: { ...baseQualificationDetails, sponsorship, conflicts },
    });
    const roles = [
      sponsorshipRole("sponsorship-offered", "available"),
      sponsorshipRole("sponsorship-unavailable", "unavailable"),
      sponsorshipRole("sponsorship-required", "required"),
      sponsorshipRole("sponsorship-unknown", "unknown"),
      sponsorshipRole("sponsorship-conflict", "available", [
        { key: "sponsorship", evidence: ["Visa sponsorship is available.", "Visa sponsorship is not available."] },
      ]),
    ];
    const database = new InternshipDatabase(sponsorshipDatabasePath);
    const runId = database.startRun(options);
    database.persistRun(runId, crawl(roles, "https://example.com/sponsorship-careers"), roles.length);
    database.close();

    const now = new Date().toISOString();
    const boardRefresh = vi.spyOn(GrindJobBoardClient.prototype, "getCachedSnapshot").mockReturnValue({
      sourceUrl: "https://board.example/jobs",
      status: "ready",
      jobs: [{
        id: "board-without-description",
        company: "Board Labs",
        title: "Software Engineering Intern",
        location: "Toronto, ON, Canada",
        link: "https://board.example/jobs/board-without-description",
        firstSeen: now,
        jobId: "board-without-description",
      }],
      jobCount: 1,
      freshCount: 1,
      companyCount: 1,
      companiesSynced: 1,
      companiesRefreshed: 1,
      lastAttemptAt: now,
      lastSuccessfulSyncAt: now,
      cacheTtlMinutes: 5,
      attempts: 1,
      retrievalUrl: "https://board.example/api/query",
      failures: [],
    } as never);
    clearFastDashboardCacheForTests();
    try {
      const listResponse = response();
      await requestHandler(
        request("GET", "/api/roles?tab=main&status=open&limit=100") as never,
        listResponse as never,
        sponsorshipDatabasePath,
      );
      const listPayload = JSON.parse(listResponse.body.toString("utf8")) as {
        items: Array<{ listingId?: string; id?: string; sponsorshipOfferStatus?: string }>;
      };
      const statusById: Record<string, string | undefined> = {};
      for (const item of listPayload.items) {
        const id = item.listingId ?? item.id;
        if (id) statusById[id] = item.sponsorshipOfferStatus;
      }
      expect(listResponse.statusCode).toBe(200);
      expect(statusById).toMatchObject({
        "sponsorship-offered": "offered",
        "sponsorship-unavailable": "not_offered",
        "sponsorship-required": "not_stated",
        "sponsorship-unknown": "not_stated",
        "sponsorship-conflict": "not_stated",
        "board-without-description": "not_stated",
      });

      for (const [listingId, expectedStatus] of [
        ["sponsorship-offered", "offered"],
        ["sponsorship-unavailable", "not_offered"],
        ["sponsorship-conflict", "not_stated"],
        ["board-without-description", "not_stated"],
      ] as const) {
        const listingType = listingId.startsWith("board-") ? "grind" : "internship";
        const detailResponse = response();
        await requestHandler(
          request("GET", `/api/roles/${listingType}/${listingId}`) as never,
          detailResponse as never,
          sponsorshipDatabasePath,
        );
        const detailPayload = JSON.parse(detailResponse.body.toString("utf8")) as { role: { sponsorshipOfferStatus?: string } };
        expect(detailResponse.statusCode).toBe(200);
        expect(detailPayload.role.sponsorshipOfferStatus).toBe(expectedStatus);
      }
    } finally {
      boardRefresh.mockRestore();
      clearFastDashboardCacheForTests();
    }
  });

  it("rechecks saved Canadian locations before list and detail hard filters", async () => {
    const path = join(directory, "canadian-location-recovery.db");
    const locations = ["Saint-Laurent, Montreal", "Kitchener", "Hybrid - British Columbia", "London, United Kingdom"];
    const roles = locations.map((location, index) => makeInternship({
      id: `canadian-location-${index}`,
      jobId: `LOCATION-${index}`,
      company: `Location Labs ${index}`,
      location: [location],
      normalizedLocations: [{ raw: location, country: null, provinceState: null, city: null, remote: false, remoteScope: null }],
      applicationUrl: `https://jobs.example.com/locations/${index}/apply`,
      postingUrl: `https://jobs.example.com/locations/${index}`,
    }));
    const settings = resolveSettings({ databasePath: path, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: [roles[0]!.sourceUrl], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const database = new InternshipDatabase(path);
    database.persistRun(database.startRun(options), crawl(roles), 2);
    database.close();
    try {
      for (const tab of ["main", "canada"]) {
        const page = await readRoleList(`/api/roles?tab=${tab}&status=open&limit=100`, path);
        expect(page.response.statusCode).toBe(200);
        expect(page.payload.items.map(({ id }) => id).sort()).toEqual(roles.slice(0, 3).map(({ id }) => id).sort());
      }
      for (const role of roles) {
        const detail = response();
        await requestHandler(request("GET", `/api/roles/internship/${role.id}`) as never, detail as never, path);
        expect(detail.statusCode).toBe(role === roles[3] ? 404 : 200);
        if (detail.statusCode === 200) {
          const payload = JSON.parse(detail.body.toString("utf8")) as { role: Internship };
          expect(payload.role.normalizedLocations[0]?.country).toBe("Canada");
        }
      }
    } finally {
      clearFastDashboardCacheForTests();
      clearDashboardDataCacheForTests();
    }
  });

  it("applies the shared hard filters to live-board listings", async () => {
    const now = new Date().toISOString();
    const boardRefresh = vi.spyOn(GrindJobBoardClient.prototype, "getCachedSnapshot").mockReturnValue({
      sourceUrl: "https://didtheboysgrindleetcodetoday.com/jobs",
      status: "ready",
      jobs: [
        {
          id: "board-allowed",
          company: "Board Labs",
          title: "Software Engineer Intern",
          location: "Toronto, ON, Canada",
          link: "https://board.example/jobs/allowed",
          firstSeen: now,
          jobId: "allowed",
        },
        {
          id: "board-foreign",
          company: "Foreign Labs",
          title: "Software Engineer Intern",
          location: "London, United Kingdom",
          link: "https://board.example/jobs/foreign",
          firstSeen: now,
          jobId: "foreign",
        },
        {
          id: "board-no-location",
          company: "Unknown Location Labs",
          title: "Software Engineer Intern",
          location: null,
          link: "https://board.example/jobs/no-location",
          firstSeen: now,
          jobId: "no-location",
        },
        {
          id: "board-excluded-title",
          company: "Excluded Title Labs",
          title: "Software Engineer Intern 2026",
          location: "Toronto, ON, Canada",
          link: "https://board.example/jobs/excluded-title",
          firstSeen: now,
          jobId: "excluded-title",
        },
        {
          id: "board-low-score",
          company: "Low Score Labs",
          title: "Marketing Intern",
          location: "Toronto, ON, Canada",
          link: "https://board.example/jobs/low-score",
          firstSeen: now,
          jobId: "low-score",
        },
      ],
      jobCount: 5,
      freshCount: 5,
      companyCount: 5,
      companiesSynced: 5,
      companiesRefreshed: 5,
      lastAttemptAt: now,
      lastSuccessfulSyncAt: now,
      cacheTtlMinutes: 5,
      attempts: 5,
      retrievalUrl: "https://board.example/api/query",
      failures: [],
    } as never);
    clearFastDashboardCacheForTests();
    try {
      const captured = response();
      await requestHandler(
        request("GET", "/api/roles?tab=main&status=open&limit=100") as never,
        captured as never,
        databasePath,
      );
      const payload = JSON.parse(captured.body.toString("utf8")) as {
        pagination: { total: number };
        items: Array<{ listingId?: string; id?: string }>;
      };
      const listingIds = payload.items.map((item) => item.listingId ?? item.id);
      expect(captured.statusCode).toBe(200);
      expect(listingIds).toContain("board-allowed");
      expect(listingIds).not.toEqual(expect.arrayContaining([
        "board-foreign",
        "board-no-location",
        "board-excluded-title",
        "board-low-score",
      ]));
      expect(payload.pagination.total).toBe(3);
    } finally {
      boardRefresh.mockRestore();
      clearFastDashboardCacheForTests();
    }
  });

  it("applies work-mode and location filters before pagination and varies validators", async () => {
    const location = response();
    await requestHandler(
      request("GET", "/api/roles?tab=summer&status=open&location=Toronto&limit=1") as never,
      location as never,
      databasePath,
    );
    const locationPayload = JSON.parse(location.body.toString("utf8")) as {
      filters: { location: string | null; workMode: string | null };
      pagination: { total: number; hasMore: boolean };
    };
    expect(location.statusCode).toBe(200);
    expect(locationPayload.filters).toMatchObject({ location: "toronto", workMode: null });
    expect(locationPayload.pagination).toMatchObject({ total: 2, hasMore: true });

    const remote = response();
    await requestHandler(
      request("GET", "/api/roles?tab=summer&status=open&workMode=remote&limit=1") as never,
      remote as never,
      databasePath,
    );
    const remotePayload = JSON.parse(remote.body.toString("utf8")) as {
      filters: { location: string | null; workMode: string | null };
      pagination: { total: number; hasMore: boolean };
    };
    expect(remotePayload.filters).toMatchObject({ location: null, workMode: "remote" });
    expect(remotePayload.pagination).toMatchObject({ total: 0, hasMore: false });
    expect(location.headers.ETag).not.toBe(remote.headers.ETag);

    const invalid = response();
    await requestHandler(
      request("GET", "/api/roles?workMode=teleport") as never,
      invalid as never,
      databasePath,
    );
    expect(invalid.statusCode).toBe(400);
  });

  it("exposes each configured source and the latest run's per-source status", async () => {
    const changes = response();
    await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
    const changesPayload = JSON.parse(changes.body.toString("utf8")) as {
      sources: Array<{ url: string; isConfigured: boolean; last_status: string | null }>;
      sourceResults: Array<{ url: string; settled: number; completed: number; status: string }>;
      failures: unknown[];
    };
    expect(changesPayload.sources.some((source) => source.isConfigured)).toBe(true);
    expect(changesPayload.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://example.com/careers" }),
    ]));
    expect(changesPayload.sourceResults).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://example.com/careers", settled: 1, completed: 1 }),
    ]));
    expect(Array.isArray(changesPayload.failures)).toBe(true);

    const roles = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=1") as never, roles as never, databasePath);
    const rolesPayload = JSON.parse(roles.body.toString("utf8")) as {
      sources: Array<{ url: string }>;
      sourceResults: Array<{ url: string }>;
    };
    expect(rolesPayload.sources.map((source) => source.url)).toEqual(
      expect.arrayContaining(changesPayload.sources.map((source) => source.url)),
    );
    expect(rolesPayload.sourceResults.map((source) => source.url)).toEqual(
      expect.arrayContaining(["https://example.com/careers"]),
    );
  });

  it.each(["current", "legacy"])("shows one checked source per GitHub/Useno identity for a %s URL crawl", async (variant) => {
    const targetPath = join(directory, `source-alias-${variant}.db`);
    const settings = resolveSettings({ databasePath: targetPath, outputDirectory: directory });
    const canonicalSources = [normalizeCatalogSourceUrl(ZSHAH_DASHBOARD_URL), USENO_INTERNSHIP_MASTERLIST_URL];
    const legacySources = [ZSHAH_REPOSITORY_URL, "https://www.useno.app/internship-masterlist"];
    const requested = variant === "current" ? canonicalSources : legacySources;
    const database = new InternshipDatabase(targetPath);
    const runId = database.startRun({ sources: requested, settings, filters: { categories: [], newOnly: false, minScore: 60 } });
    const results = requested.map((url) => crawl([], url));
    database.persistRun(runId, {
      ...results[0]!, sourcesRequested: 2, sourcesCompleted: 2, sourcesSuccessful: 2,
      pagesVisited: 2, completedSourceUrls: requested,
      sourceResults: results.flatMap((result) => result.sourceResults),
    }, 2);
    database.close();
    const stored = new DatabaseSync(targetPath);
    const oldDate = "2026-10-01T00:00:00.000Z";
    try {
      // Reproduce the live database: configured old URLs alongside successful
      // current URLs. Both histories must project onto one provenance row.
      for (const url of [...legacySources, ...canonicalSources]) {
        stored.prepare(`INSERT INTO sources (url, created_at, is_configured, last_crawled_at, last_status)
          VALUES (?, ?, 1, ?, 'FAILED') ON CONFLICT(url) DO UPDATE SET is_configured = 1`).run(url, oldDate, oldDate);
      }
      stored.prepare("UPDATE source_run_results SET jobs_discovered = 7 WHERE run_id = ?").run(runId);
    } finally { stored.close(); }
    clearFastDashboardCacheForTests();
    for (const endpoint of ["/api/changes", "/api/roles?tab=summer&limit=1"]) {
      const captured = response();
      await requestHandler(request("GET", endpoint) as never, captured as never, targetPath);
      expect(captured.statusCode).toBe(200);
      const payload = JSON.parse(captured.body.toString("utf8")) as {
        sources: Array<{ url: string; isConfigured: boolean; last_status: string }>;
        sourceResults: Array<{ url: string; settled: number; completed: number; jobs_discovered: number }>;
      };
      const selected = payload.sources.filter((source) => /zshah101|useno\.app/.test(source.url));
      expect(selected).toHaveLength(2);
      expect(selected.map((source) => source.url).sort()).toEqual([...canonicalSources].sort());
      expect(selected.every((source) => source.isConfigured && source.last_status === "COMPLETED")).toBe(true);
      expect(payload.sourceResults).toHaveLength(2);
      for (const url of canonicalSources) {
        expect(payload.sourceResults).toContainEqual(expect.objectContaining({ url, settled: 1, completed: 1, jobs_discovered: 7 }));
      }
    }
    // The display repair preserves the original history and configured flags.
    const history = new DatabaseSync(targetPath, { readOnly: true });
    try { expect(history.prepare("SELECT COUNT(*) AS count FROM sources WHERE is_configured = 1").get()?.count).toBe(4); }
    finally { history.close(); }
    clearFastDashboardCacheForTests();
  });

  it("returns every individual error in the past 24 hours across runs and expires them on polling", async () => {
    clearFastDashboardCacheForTests();
    const now = Date.now();
    const database = new DatabaseSync(databasePath);
    const runIds: number[] = [];
    const failures: Array<{ id: number; run_id: number; url: string; occurred_at: string }> = [];
    try {
      const sourceId = Number((database.prepare("SELECT id FROM sources WHERE url = 'https://example.com/careers'").get() as { id: number }).id);
      for (let index = 0; index < 2; index += 1) {
        const run = database.prepare(`
          INSERT INTO crawl_runs (started_at, finished_at, status, options_json)
          VALUES (@now, @now, 'COMPLETED', '{}')
        `).run({ now: new Date(now).toISOString() });
        runIds.push(Number(run.lastInsertRowid));
      }
      const insert = database.prepare(`
        INSERT INTO failed_pages (run_id, source_id, url, error_type, message, status_code, retry_count, occurred_at)
        VALUES (@runId, @sourceId, @url, 'http_error', 'Not found HTTP 404', 404, 2, @occurredAt)
      `);
      for (let index = 0; index < 117; index += 1) {
        const runId = runIds[index % 2]!;
        const url = `https://example.com/jobs/${index}`;
        // Matching messages must stay separate, including matching timestamps.
        const occurredAt = new Date(index === 116 ? now - 24 * 60 * 60_000 + 60_000 : now - (Math.floor(index / 2) + 1) * 1000).toISOString();
        const inserted = insert.run({ runId, sourceId: index === 0 ? null : sourceId, url, occurredAt });
        failures.push({ id: Number(inserted.lastInsertRowid), run_id: runId, url, occurred_at: occurredAt });
      }
      insert.run({ runId: runIds[0]!, sourceId, url: 'https://example.com/expired', occurredAt: new Date(now - 25 * 60 * 60_000).toISOString() });
      const expected = failures.toSorted((left, right) => right.occurred_at.localeCompare(left.occurred_at) || right.id - left.id);
      const validators = new Map<string, string>();
      for (const endpoint of ["/api/changes", "/api/roles?tab=summer&limit=1"]) {
        const captured = response();
        await requestHandler(request("GET", endpoint) as never, captured as never, databasePath);
        const payload = JSON.parse(captured.body.toString("utf8")) as { errors24h: number; failures24h: typeof failures };
        expect(captured.statusCode).toBe(200);
        expect(payload.errors24h).toBe(117);
        expect(payload.failures24h).toHaveLength(117);
        expect(payload.failures24h.map(({ id, run_id, url, occurred_at }) => ({ id, run_id, url, occurred_at }))).toEqual(expected);
        expect(payload.failures24h.find((failure) => failure.url.endsWith('/0'))).toMatchObject({ source_url: '(unknown)', error_type: 'http_error', message: 'Not found HTTP 404', status_code: 404, retry_count: 2 });
        validators.set(endpoint, captured.headers.ETag!);
      }
      const initial = response();
      await requestHandler(request("GET", "/api/changes") as never, initial as never, databasePath);
      const unchanged = response();
      await requestHandler(request("GET", "/api/changes", { "if-none-match": initial.headers.ETag! }) as never, unchanged as never, databasePath);
      expect(unchanged.statusCode).toBe(304);
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 120_000);
      try {
        for (const [endpoint, etag] of validators) {
          const expired = response();
          await requestHandler(request("GET", endpoint, { "if-none-match": etag }) as never, expired as never, databasePath);
          expect(expired.statusCode).toBe(200);
          const payload = JSON.parse(expired.body.toString("utf8")) as { errors24h: number; failures24h: typeof failures };
          expect(payload.errors24h).toBe(116);
          expect(payload.failures24h).toHaveLength(116);
          expect(payload.failures24h.map((failure) => failure.id)).not.toContain(failures[116]!.id);
        }
      } finally {
        clock.mockRestore();
      }
    } finally {
      for (const runId of runIds) database.prepare("DELETE FROM crawl_runs WHERE id = ?").run(runId);
      database.close();
      clearFastDashboardCacheForTests();
    }
  });

  it("keeps provenance and failures on a failed latest run instead of the last completed crawl", async () => {
    resetDashboardScanStateForTests();
    clearFastDashboardCacheForTests();
    const now = new Date().toISOString();
    const failedSource = "https://jobs.example.test/failed-latest-run";
    const database = new DatabaseSync(databasePath);
    let runId: number;
    try {
      database.prepare(`
        INSERT INTO crawl_runs (started_at, finished_at, heartbeat_at, status, options_json, sources_requested, sources_settled, error_message)
        VALUES (@startedAt, @finishedAt, NULL, 'FAILED', '{}', 19, 16, @error)
      `).run({
        startedAt: now,
        finishedAt: now,
        error: "Marked stale after exceeding the maximum crawl duration.",
      });
      runId = Number((database.prepare("SELECT MAX(id) AS id FROM crawl_runs").get() as { id: number }).id);
      database.prepare("INSERT INTO sources (url, created_at) VALUES (@url, @now) ON CONFLICT(url) DO NOTHING").run({ url: failedSource, now });
      const sourceId = Number((database.prepare("SELECT id FROM sources WHERE url = @url").get({ url: failedSource }) as { id: number }).id);
      database.prepare(`
        INSERT INTO source_run_results (run_id, source_id, settled, completed, jobs_discovered, failure_count, status)
        VALUES (@runId, @sourceId, 1, 1, 3, 1, 'partial')
      `).run({ runId, sourceId });
      database.prepare(`
        INSERT INTO failed_pages (run_id, source_id, url, error_type, message, status_code, retry_count, occurred_at)
        VALUES (@runId, @sourceId, @url, 'http_error', 'Not found HTTP 404', 404, 0, @now)
      `).run({ runId, sourceId, url: `${failedSource}/missing.md`, now });
    } finally {
      database.close();
    }

    try {
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      expect(changes.statusCode).toBe(200);
      const payload = JSON.parse(changes.body.toString("utf8")) as {
        scan: { status: string; error: string | null; runId: number | null };
        latestRun: { id: number; status: string; sources_settled: number };
        latestCompletedRun: { id: number; status: string };
        sourceResults: Array<{ url: string; status: string }>;
        failures: Array<{ source_url: string }>;
      };
      expect(payload.latestRun.id).toBe(runId);
      expect(payload.latestRun.status).toBe("FAILED");
      expect(payload.latestCompletedRun.id).not.toBe(runId);
      expect(payload.scan.status).toBe("FAILED");
      expect(payload.scan.error).toMatch(/stale/i);
      expect(payload.scan.runId).toBe(runId);
      expect(payload.sourceResults.map((source) => source.url)).toEqual([failedSource]);
      expect(payload.sourceResults[0]).toMatchObject({ url: failedSource, status: "partial" });
      expect(payload.failures.map((failure) => failure.source_url)).toEqual([failedSource]);
    } finally {
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("DELETE FROM crawl_runs WHERE id = @runId").run({ runId });
      cleanup.close();
      resetDashboardScanStateForTests();
      clearFastDashboardCacheForTests();
    }
  });

  it("labels user-terminated runs distinctly in recent crawl history", async () => {
    clearFastDashboardCacheForTests();
    const now = new Date().toISOString();
    const database = new DatabaseSync(databasePath);
    let runId: number;
    try {
      database.prepare(`
        INSERT INTO crawl_runs (started_at, finished_at, heartbeat_at, status, options_json, sources_requested, sources_settled, error_message)
        VALUES (@startedAt, @finishedAt, NULL, 'FAILED', '{}', 1, 0, 'Terminated by user.')
      `).run({ startedAt: now, finishedAt: now });
      runId = Number((database.prepare("SELECT MAX(id) AS id FROM crawl_runs").get() as { id: number }).id);
    } finally {
      database.close();
    }

    try {
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      expect(changes.statusCode).toBe(200);
      const payload = JSON.parse(changes.body.toString("utf8")) as { runs: Array<{ id: number; status: string }> };
      expect(payload.runs[0]).toMatchObject({ id: runId, status: "TERMINATED" });
    } finally {
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("DELETE FROM crawl_runs WHERE id = @runId").run({ runId });
      cleanup.close();
      clearFastDashboardCacheForTests();
    }
  });

  it("pages a later offset from the same filtered list", async () => {
    const first = response();
    await requestHandler(
      request("GET", "/api/roles?tab=summer&status=open&limit=1&offset=0") as never,
      first as never,
      databasePath,
    );
    const second = response();
    await requestHandler(
      request("GET", "/api/roles?tab=summer&status=open&limit=1&offset=1") as never,
      second as never,
      databasePath,
    );
    const firstPayload = JSON.parse(first.body.toString("utf8")) as {
      pagination: { total: number; hasMore: boolean; nextOffset: number | null };
      items: Array<{ id: string }>;
    };
    const secondPayload = JSON.parse(second.body.toString("utf8")) as {
      pagination: { total: number; hasMore: boolean; nextOffset: number | null };
      items: Array<{ id: string }>;
    };
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(firstPayload.pagination.total).toBe(2);
    expect(secondPayload.pagination.total).toBe(2);
    expect(firstPayload.items).toHaveLength(1);
    expect(secondPayload.items).toHaveLength(1);
    expect(firstPayload.items[0]?.id).not.toBe(secondPayload.items[0]?.id);
    expect(firstPayload.pagination.hasMore).toBe(true);
    expect(firstPayload.pagination.nextOffset).toBe(1);
    expect(secondPayload.pagination.hasMore).toBe(false);
    expect(secondPayload.pagination.nextOffset).toBeNull();
    expect([firstPayload.items[0]?.id, secondPayload.items[0]?.id].sort()).toEqual(["summer-1", "summer-2"]);
  });

  it("prewarms successfully without board/network work and falls back on failure", async () => {
    clearFastDashboardCacheForTests();
    const boardRefresh = vi.spyOn(GrindJobBoardClient.prototype, "getSnapshot");
    try {
      await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
      const concurrent = await Promise.all(Array.from({ length: 8 }, async () => {
        const captured = response();
        await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, captured as never, databasePath);
        return { status: captured.statusCode, body: captured.body.toString("utf8") };
      }));
      expect(concurrent.every(({ status }) => status === 200)).toBe(true);
      expect(new Set(concurrent.map(({ body }) => (JSON.parse(body) as { version: string }).version)).size).toBe(1);
      expect(boardRefresh).not.toHaveBeenCalled();

      await expect(prewarmFastDashboardIndexForTests(join(directory, "missing-prewarm.db"))).resolves.toBe(false);
    } finally {
      boardRefresh.mockRestore();
    }
  });

  it("detaches stalled prewarm verification so requests and shutdown recover", async () => {
    const artifactPath = join(directory, "output", "live", "final-report", "link-verification.json");
    mkdirSync(join(directory, "output", "live", "final-report"), { recursive: true });
    rmSync(artifactPath, { force: true });
    const fifo = spawnSync("mkfifo", [artifactPath], { stdio: "ignore" });
    if (fifo.status !== 0) throw new Error("mkfifo is required for the stalled verification regression");
    setFastPrewarmTimeoutForTests(50);
    setFastVerificationReadTimeoutForTests(50);
    clearFastDashboardCacheForTests();
    clearVerificationSnapshotCacheForTests();
    try {
      const startedAt = Date.now();
      const prewarmPromise = prewarmFastDashboardIndexForTests(databasePath);
      const requestsToMake: Array<[string, string]> = [
        ["GET", "/api/roles?tab=summer&status=open&limit=8"],
        ["GET", "/api/roles/internship/summer-1"],
        ["GET", "/api/changes"],
      ];
      const requests = await Promise.all(requestsToMake.map(async ([method, url]) => {
        const captured = response();
        await requestHandler(request(method, url) as never, captured as never, databasePath);
        return captured.statusCode;
      }));
      await expect(prewarmPromise).resolves.toBe(false);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(requests).toEqual([200, 200, 200]);
      expect(getVerificationSnapshotInflightSizeForTests()).toBe(0);

      // Closing the normal shutdown-owned revision resources while the
      // prewarm has failed must not leave artifact work or map state behind.
      closeFastRevisionTrackersForTests();

      rmSync(artifactPath, { force: true });
      writeFileSync(artifactPath, JSON.stringify({ results: [] }), "utf8");
      setFastPrewarmTimeoutForTests(500);
      await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
      expect(getVerificationSnapshotInflightSizeForTests()).toBe(0);
    } finally {
      setFastPrewarmTimeoutForTests(null);
      setFastVerificationReadTimeoutForTests(null);
      clearVerificationSnapshotCacheForTests();
      rmSync(artifactPath, { force: true });
    }
  });

  it("keeps startup and manual crawl triggers alive across prewarm outcomes and run leases", async () => {
    const settings = resolveSettings({ databasePath, outputDirectory: join(directory, "output") });
    const previousSkip = process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    let calls = 0;
    let release: (() => void) | null = null;
    const execution = new Promise<unknown>((resolve) => {
      release = () => resolve({ persisted: { runId: 9_999 } });
    });
    const settleExecution = (): void => {
      const currentRelease = release;
      if (currentRelease !== null) currentRelease();
    };
    setDashboardScoutRunnerForTests(() => execution as never);
    resetDashboardScanStateForTests();
    try {
      // A prewarm failure is a display-cache concern and must not disable the
      // independent startup run trigger.
      await expect(prewarmFastDashboardIndexForTests(join(directory, "missing-prewarm.db"))).resolves.toBe(false);
      setDashboardScoutRunnerForTests(() => {
        calls += 1;
        return execution as never;
      });
      startDashboardStartupScanForTests(databasePath, settings);
      expect(calls).toBe(1);

      // The same process and a fresh durable lease both prevent duplicate
      // crawls, without making the manual endpoint rebuild dashboard data.
      startDashboardStartupScanForTests(databasePath, settings);
      expect(calls).toBe(1);
      const duplicate = response();
      await requestHandler(request("POST", "/api/refresh") as never, duplicate as never, databasePath);
      expect(duplicate.statusCode).toBe(200);
      expect((JSON.parse(duplicate.body.toString("utf8")) as { started: boolean }).started).toBe(false);

      settleExecution();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      resetDashboardScanStateForTests();

      const lock = new DatabaseSync(databasePath);
      const fresh = new Date().toISOString();
      try {
        lock.prepare(`
          INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
          VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)
        `).run({ startedAt: fresh, heartbeatAt: fresh });
      } finally {
        lock.close();
      }
      startDashboardStartupScanForTests(databasePath, settings);
      expect(calls).toBe(1);

      const stale = new DatabaseSync(databasePath);
      const staleTime = new Date(Date.now() - 21 * 60 * 1_000).toISOString();
      try {
        stale.prepare("UPDATE crawl_runs SET started_at = @staleTime, heartbeat_at = @staleTime WHERE status = 'RUNNING'").run({ staleTime });
      } finally {
        stale.close();
      }
      const staleStart = startDashboardStartupScanForTests(databasePath, settings);
      expect(staleStart).toBe(true);
      expect(calls).toBe(2);
    } finally {
      settleExecution();
      setDashboardScoutRunnerForTests(null);
      resetDashboardScanStateForTests();
      if (previousSkip === undefined) delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
      else process.env.DASHBOARD_SKIP_STARTUP_SCAN = previousSkip;
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("UPDATE crawl_runs SET status = 'FAILED', finished_at = @finishedAt, heartbeat_at = NULL WHERE status = 'RUNNING'").run({ finishedAt: new Date().toISOString() });
      cleanup.close();
    }
  });

  it("delegates production crawls to an isolated launcher while serving the dashboard", async () => {
    const previousSkip = process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    const settings = resolveSettings({ databasePath, outputDirectory: join(directory, "output") });
    let release = (): void => undefined;
    let calls = 0;
    const execution = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    setDashboardScoutRunnerForTests(null);
    setDashboardCrawlLauncherForTests((options) => {
      calls += 1;
      expect(options.cancellationSignal).toBeDefined();
      expect(options.sources.length).toBeGreaterThan(0);
      return execution;
    });
    resetDashboardScanStateForTests();
    try {
      expect(startDashboardStartupScanForTests(databasePath, settings)).toBe(true);
      expect(calls).toBe(1);

      const landing = response();
      await requestHandler(request("GET", "/") as never, landing as never, databasePath);
      expect(landing.statusCode).toBe(200);
      expect(landing.body.toString("utf8")).toContain("Landing fixture");

      release();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } finally {
      release();
      setDashboardCrawlLauncherForTests(null);
      resetDashboardScanStateForTests();
      if (previousSkip === undefined) delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
      else process.env.DASHBOARD_SKIP_STARTUP_SCAN = previousSkip;
    }
  });

  it("starts a deduped post-run index prewarm from the durable commit callback", async () => {
    clearFastDashboardCacheForTests();
    let buildCount = 0;
    let callbackObserved = false;
    const previousSkip = process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
    setFastDashboardIndexBuildHookForTests(() => { buildCount += 1; });
    setDashboardScoutRunnerForTests((options) => {
      options.onRunCommitted?.(9_999);
      callbackObserved = true;
      return Promise.resolve({ persisted: { runId: 9_999 } }) as never;
    });
    const settings = resolveSettings({ databasePath, outputDirectory: join(directory, "output") });
    resetDashboardScanStateForTests();
    try {
      expect(startDashboardStartupScanForTests(databasePath, settings)).toBe(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      expect(callbackObserved).toBe(true);

      const captured = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, captured as never, databasePath);
      expect(captured.statusCode).toBe(200);
      expect(buildCount).toBe(1);
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
      setDashboardScoutRunnerForTests(null);
      resetDashboardScanStateForTests();
      if (previousSkip === undefined) delete process.env.DASHBOARD_SKIP_STARTUP_SCAN;
      else process.env.DASHBOARD_SKIP_STARTUP_SCAN = previousSkip;
    }
  });

  it("reconciles a durable commit across the startup prewarm-to-baseline gap", async () => {
    const startupDirectory = mkdtempSync(join(tmpdir(), "internshipmatic-dashboard-startup-gap-"));
    const startupPath = join(startupDirectory, "startup.db");
    const settings = resolveSettings({ databasePath: startupPath, outputDirectory: join(startupDirectory, "output") });
    const seed = makeInternship({
      id: "startup-gap-role",
      company: "Startup Gap Labs",
      applicationUrl: "https://boards.greenhouse.io/startup-gap/jobs/901/apply",
      postingUrl: "https://boards.greenhouse.io/startup-gap/jobs/901",
    });
    const seedDatabase = new InternshipDatabase(startupPath);
    const seedRun = seedDatabase.startRun({
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    });
    seedDatabase.persistRun(seedRun, crawl([seed]), 2);
    seedDatabase.close();

    const commitAfterPrewarm = (company = "Startup Gap Reconciled Labs"): void => {
      const child = spawnSync(process.execPath, ["--input-type=module", "--eval", `
        import { DatabaseSync } from "node:sqlite";
        const database = new DatabaseSync(${JSON.stringify(startupPath)});
        const company = ${JSON.stringify(company)};
        database.exec("BEGIN IMMEDIATE");
        try {
          const role = database.prepare("SELECT payload_json FROM internships WHERE id = 'startup-gap-role'").get();
          const payload = JSON.parse(role.payload_json);
          payload.company = company;
          database.prepare("UPDATE internships SET company = @company, normalized_company = @normalizedCompany, payload_json = @payload, content_hash = @contentHash WHERE id = 'startup-gap-role'").run({ company, normalizedCompany: company.toLocaleLowerCase(), payload: JSON.stringify(payload), contentHash: "startup-gap-" + company.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-") });
          const now = new Date().toISOString();
          database.prepare("INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested) VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)").run({ startedAt: now, heartbeatAt: now });
          const run = database.prepare("SELECT id FROM crawl_runs ORDER BY id DESC LIMIT 1").get();
          database.prepare("UPDATE crawl_runs SET status = 'COMPLETED', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = @id").run({ finishedAt: now, id: run.id });
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        } finally {
          database.close();
        }
      `], { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"] });
      expect(child.status, child.stderr.toString("utf8")).toBe(0);
    };

    let builds = 0;
    setFastDashboardIndexBuildHookForTests(() => { builds += 1; });
    try {
      clearFastDashboardCacheForTests();
      await expect(prewarmFastDashboardIndexForTests(startupPath)).resolves.toBe(true);
      builds = 0;
      // This hook is called immediately before the suppressed watcher
      // baseline, after the successful prewarm has captured its revision.
      setFastStartupWatcherBaselineGapHookForTests(commitAfterPrewarm);
      await prepareDashboardRunWatcherForTests(startupPath, true);
      expect(builds).toBe(1);

      const warmed = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, warmed as never, startupPath);
      const warmedPayload = JSON.parse(warmed.body.toString("utf8")) as { items: Array<{ company: string }> };
      expect(warmed.statusCode).toBe(200);
      expect(warmedPayload.items[0]?.company).toBe("Startup Gap Reconciled Labs");
      expect(builds).toBe(1);

      // Simulate the listener callback after preparation. The external
      // terminal commit must be observed by the already-prepared watcher;
      // replacing it here would baseline the new run and lose the prewarm.
      const beforeListenerCommit = response();
      await requestHandler(request("GET", "/api/changes") as never, beforeListenerCommit as never, startupPath);
      const beforeListenerVersion = (JSON.parse(beforeListenerCommit.body.toString("utf8")) as { version: string }).version;
      builds = 0;
      commitAfterPrewarm("Startup Gap Listener Labs");
      startDashboardRunWatcherForTests(startupPath);
      startDashboardRunWatcherForTests(startupPath);
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: true, hasTimer: true });
      // No manual watcher poll or settling delay: the listener handoff poll
      // must schedule the shared prewarm before the first concurrent reads.
      const immediateFirst = response();
      const immediateSecond = response();
      await Promise.all([
        requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, immediateFirst as never, startupPath),
        requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, immediateSecond as never, startupPath),
      ]);
      const immediateFirstPayload = JSON.parse(immediateFirst.body.toString("utf8")) as { version: string; items: Array<{ company: string }> };
      const immediateSecondPayload = JSON.parse(immediateSecond.body.toString("utf8")) as { version: string; items: Array<{ company: string }> };
      expect(immediateFirst.statusCode).toBe(200);
      expect(immediateSecond.statusCode).toBe(200);
      expect(immediateFirstPayload.items[0]?.company).toBe("Startup Gap Reconciled Labs");
      expect(immediateSecondPayload.items[0]?.company).toBe("Startup Gap Reconciled Labs");
      expect(immediateFirstPayload.version).toBe(immediateSecondPayload.version);
      expect(builds).toBe(1);

      const handedOff = await waitForRoleList(
        "/api/roles?tab=summer&status=open&limit=8",
        (payload) => payload.items[0]?.company === "Startup Gap Listener Labs",
        startupPath,
      );
      expect(handedOff.response.statusCode).toBe(200);
      expect(handedOff.payload.items[0]?.company).toBe("Startup Gap Listener Labs");
      expect(builds).toBe(1);
      const afterListenerCommit = response();
      await requestHandler(request("GET", "/api/changes") as never, afterListenerCommit as never, startupPath);
      expect((JSON.parse(afterListenerCommit.body.toString("utf8")) as { version: string }).version).not.toBe(beforeListenerVersion);

      // A second unchanged startup handoff only baselines; it does not pay a
      // redundant rebuild after the successful prewarm.
      stopDashboardRunWatcherForTests();
      clearFastDashboardCacheForTests();
      await expect(prewarmFastDashboardIndexForTests(startupPath)).resolves.toBe(true);
      builds = 0;
      await prepareDashboardRunWatcherForTests(startupPath, true);
      expect(builds).toBe(0);
      startDashboardRunWatcherForTests(startupPath);
      expect(builds).toBe(0);

      // A commit immediately after the suppressed baseline is also caught by
      // the final revision reconciliation before the watcher is armed.
      stopDashboardRunWatcherForTests();
      clearFastDashboardCacheForTests();
      await expect(prewarmFastDashboardIndexForTests(startupPath)).resolves.toBe(true);
      builds = 0;
      setFastStartupWatcherAfterBaselineHookForTests(commitAfterPrewarm);
      await prepareDashboardRunWatcherForTests(startupPath, true);
      expect(builds).toBe(1);

      // A failed/disabled startup prewarm still creates and arms the watcher;
      // the next listener start reuses it rather than creating a second timer.
      stopDashboardRunWatcherForTests();
      await prepareDashboardRunWatcherForTests(startupPath, false);
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: true, hasTimer: true });
      startDashboardRunWatcherForTests(startupPath);
    } finally {
      setFastStartupWatcherBaselineGapHookForTests(null);
      setFastStartupWatcherAfterBaselineHookForTests(null);
      setFastDashboardIndexBuildHookForTests(null);
      stopDashboardRunWatcherForTests();
      closeFastRevisionTrackersForTests();
      rmSync(startupDirectory, { recursive: true, force: true });
    }
  });

  it("reopens a failed resident SQLite reader without requiring a changed database file", async () => {
    startDashboardRunWatcherForTests(databasePath);
    const identity = getDashboardRunWatcherStateForTests().fileIdentity;
    const originalPrepare = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, "prepare")!.value as DatabaseSync["prepare"];
    const failure = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (/SELECT id, status\s+FROM crawl_runs/.test(sql)) throw new Error("database disk image is malformed");
      return originalPrepare.call(this, sql);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      pollDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ hasDatabase: false, hasTimer: true, fileIdentity: identity });
      failure.mockRestore();
      pollDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ hasDatabase: true, fileIdentity: identity });
      const analytics = response();
      await requestHandler(request("GET", "/api/analytics") as never, analytics as never, databasePath);
      expect(analytics.statusCode).toBe(200);
    } finally {
      failure.mockRestore();
      log.mockRestore();
      stopDashboardRunWatcherForTests();
    }
  });

  it("watches external scout terminal commits without rebuilding on progress", async () => {
    const watcherDirectory = mkdtempSync(join(tmpdir(), "internshipmatic-dashboard-run-watcher-"));
    const watcherPath = join(watcherDirectory, "watcher.db");
    const settings = resolveSettings({ databasePath: watcherPath, outputDirectory: join(watcherDirectory, "output") });
    const seed = makeInternship({
      id: "watcher-role",
      company: "Watcher Labs",
      applicationUrl: "https://boards.greenhouse.io/watcher/jobs/701/apply",
      postingUrl: "https://boards.greenhouse.io/watcher/jobs/701",
    });
    const seedDatabase = new InternshipDatabase(watcherPath);
    const seedRun = seedDatabase.startRun({
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    });
    seedDatabase.persistRun(seedRun, crawl([seed]), 2);
    seedDatabase.close();

    const mutateInScoutProcess = (script: string): void => {
      const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
        cwd: process.cwd(),
        stdio: ["ignore", "ignore", "pipe"],
      });
      expect(child.status, child.stderr.toString("utf8")).toBe(0);
    };
    const insertRunning = (databasePath = watcherPath): void => {
      const now = new Date().toISOString();
      mutateInScoutProcess(`
        import { DatabaseSync } from "node:sqlite";
        const database = new DatabaseSync(${JSON.stringify(databasePath)});
        database.prepare("INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested) VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)").run({ startedAt: ${JSON.stringify(now)}, heartbeatAt: ${JSON.stringify(now)} });
        database.close();
      `);
    };
    const progress = (databasePath = watcherPath): void => {
      const now = new Date().toISOString();
      mutateInScoutProcess(`
        import { DatabaseSync } from "node:sqlite";
        const database = new DatabaseSync(${JSON.stringify(databasePath)});
        database.prepare("UPDATE crawl_runs SET pages_visited = pages_visited + 1, heartbeat_at = @heartbeatAt WHERE id = (SELECT MAX(id) FROM crawl_runs)").run({ heartbeatAt: ${JSON.stringify(now)} });
        database.close();
      `);
    };
    const complete = (databasePath = watcherPath): void => {
      const now = new Date().toISOString();
      mutateInScoutProcess(`
        import { DatabaseSync } from "node:sqlite";
        const database = new DatabaseSync(${JSON.stringify(databasePath)});
        database.prepare("UPDATE crawl_runs SET status = 'COMPLETED', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = (SELECT MAX(id) FROM crawl_runs)").run({ finishedAt: ${JSON.stringify(now)} });
        database.close();
      `);
    };
    const fail = (databasePath = watcherPath): void => {
      const now = new Date().toISOString();
      mutateInScoutProcess(`
        import { DatabaseSync } from "node:sqlite";
        const database = new DatabaseSync(${JSON.stringify(databasePath)});
        database.exec("BEGIN IMMEDIATE");
        try {
          const row = database.prepare("SELECT payload_json FROM internships WHERE id = 'watcher-role'").get();
          const payload = JSON.parse(row.payload_json);
          payload.company = "Watcher Failed Labs";
          database.prepare("UPDATE internships SET company = 'Watcher Failed Labs', normalized_company = 'watcher failed labs', payload_json = @payload WHERE id = 'watcher-role'").run({ payload: JSON.stringify(payload) });
          database.prepare("UPDATE crawl_runs SET status = 'FAILED', error_message = 'controlled failure', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = (SELECT MAX(id) FROM crawl_runs)").run({ finishedAt: ${JSON.stringify(now)} });
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        } finally {
          database.close();
        }
      `);
    };

    let builds = 0;
    setFastDashboardIndexBuildHookForTests(() => { builds += 1; });
    try {
      clearFastDashboardCacheForTests();
      await expect(prewarmFastDashboardIndexForTests(watcherPath)).resolves.toBe(true);
      builds = 0;
      startDashboardRunWatcherForTests(watcherPath);
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: true });
      expect(builds).toBe(0);

      insertRunning();
      pollDashboardRunWatcherForTests();
      progress();
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(builds).toBe(0);

      complete();
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(builds).toBe(1);
      const warmed = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, warmed as never, watcherPath);
      expect(warmed.statusCode).toBe(200);
      expect(builds).toBe(1);

      // Re-observing the same terminal run is a no-op.
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(builds).toBe(1);

      // A second terminal run is observed independently and warms its new
      // durable revision; progress-only writes never enter this path.
      insertRunning();
      fail();
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(builds).toBe(2);

      // FAILED is also terminal: a failed scout can persist incremental role
      // changes before recording its durable error, so it receives the same
      // one-shot read-side prewarm treatment as COMPLETED.
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(builds).toBe(2);

      // Replacing the SQLite file (as a safe snapshot restore can do) closes
      // the old watcher handle and observes the new inode/content revision.
      const replacement = new DatabaseSync(watcherPath);
      try {
        const row = replacement.prepare("SELECT payload_json FROM internships WHERE id = 'watcher-role'").get() as { payload_json: string };
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        payload.company = "Watcher Replacement Labs";
        replacement.prepare("UPDATE internships SET company = @company, normalized_company = @normalizedCompany, payload_json = @payload, content_hash = @hash WHERE id = 'watcher-role'").run({
          company: "Watcher Replacement Labs",
          normalizedCompany: "watcher replacement labs",
          payload: JSON.stringify(payload),
          hash: "watcher-replacement",
        });
        writeFileSync(`${watcherPath}.replacement`, replacement.serialize());
      } finally {
        replacement.close();
      }
      renameSync(`${watcherPath}.replacement`, watcherPath);
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(builds).toBe(3);

      // An empty/legacy SQLite file is tolerated and retried rather than
      // taking down the resident dashboard watcher.
      const legacyPath = join(watcherDirectory, "legacy.db");
      const legacyDatabase = new DatabaseSync(legacyPath);
      legacyDatabase.close();
      startDashboardRunWatcherForTests(legacyPath);
      pollDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: true });
      stopDashboardRunWatcherForTests();

      // A temporarily missing database is recoverable without restarting the
      // resident dashboard or leaking the prior read handle.
      const missingPath = join(watcherDirectory, "recreated.db");
      stopDashboardRunWatcherForTests();
      startDashboardRunWatcherForTests(missingPath);
      pollDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: false });
      const recreatedSettings = resolveSettings({ databasePath: missingPath, outputDirectory: join(watcherDirectory, "recreated-output") });
      const recreatedDatabase = new InternshipDatabase(missingPath);
      const recreatedRun = recreatedDatabase.startRun({
        sources: ["https://example.com/careers"],
        settings: recreatedSettings,
        filters: { categories: [], newOnly: false, minScore: 60 },
      });
      recreatedDatabase.persistRun(recreatedRun, crawl([seed]), 2);
      recreatedDatabase.close();
      pollDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toMatchObject({ running: true, hasDatabase: true });
      insertRunning(missingPath);
      complete(missingPath);
      pollDashboardRunWatcherForTests();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(builds).toBe(4);
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
      stopDashboardRunWatcherForTests();
      expect(getDashboardRunWatcherStateForTests()).toEqual({ running: false, hasDatabase: false, hasTimer: false, fileIdentity: null });
      rmSync(watcherDirectory, { recursive: true, force: true });
    }
  });

  it("refreshes dynamic scan status from a prewarmed content cache", async () => {
    const database = new DatabaseSync(databasePath);
    try {
      const now = new Date().toISOString();
      database.prepare(`
        INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
        VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)
      `).run({ startedAt: now, heartbeatAt: now });
    } finally {
      database.close();
    }
    try {
      clearFastDashboardCacheForTests();
      await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
      const before = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, before as never, databasePath);
      const beforePayload = JSON.parse(before.body.toString("utf8")) as { version: string; scan: { trigger: string | null } };

      const refresh = response();
      await requestHandler(request("POST", "/api/refresh") as never, refresh as never, databasePath);
      expect(refresh.statusCode).toBe(200);

      const after = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, after as never, databasePath);
      const afterPayload = JSON.parse(after.body.toString("utf8")) as { version: string; scan: { active: boolean; trigger: string | null } };
      expect(after.statusCode).toBe(200);
      expect(afterPayload.version).not.toBe(beforePayload.version);
      expect(afterPayload.scan.active).toBe(true);
      expect(afterPayload.scan.trigger).toBe("existing");
    } finally {
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("UPDATE crawl_runs SET status = 'FAILED', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = (SELECT MAX(id) FROM crawl_runs WHERE status = 'RUNNING')").run({ finishedAt: new Date().toISOString() });
      cleanup.close();
    }
  });

  it("reuses card content when only run progress changes after prewarm", async () => {
    clearFastDashboardCacheForTests();
    await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
    const before = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, before as never, databasePath);
    const beforePayload = JSON.parse(before.body.toString("utf8")) as { version: string };

    const database = new DatabaseSync(databasePath);
    let run: { id: number; pages_visited: number };
    try {
      run = database.prepare("SELECT id, pages_visited FROM crawl_runs ORDER BY id DESC LIMIT 1").get() as { id: number; pages_visited: number };
      database.prepare("UPDATE crawl_runs SET pages_visited = @pagesVisited WHERE id = @id").run({
        pagesVisited: run.pages_visited + 1,
        id: run.id,
      });
    } finally {
      database.close();
    }
    let builds = 0;
    setFastDashboardIndexBuildHookForTests(() => { builds += 1; });
    try {
      const after = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, after as never, databasePath);
      const afterPayload = JSON.parse(after.body.toString("utf8")) as { version: string };
      expect(after.statusCode).toBe(200);
      expect(afterPayload.version).not.toBe(beforePayload.version);
      expect(builds).toBe(0);
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
      const restore = new DatabaseSync(databasePath);
      restore.prepare("UPDATE crawl_runs SET pages_visited = @pagesVisited WHERE id = @id").run({ pagesVisited: run.pages_visited, id: run.id });
      restore.close();
    }
  });

  it("rebuilds cards for a legacy payload-only role write", async () => {
    clearFastDashboardCacheForTests();
    await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
    const database = new DatabaseSync(databasePath);
    let originalPayload: string;
    try {
      const row = database.prepare("SELECT payload_json FROM internships WHERE id = 'summer-1'").get() as { payload_json: string };
      originalPayload = row.payload_json;
      const payload = JSON.parse(originalPayload) as Record<string, unknown>;
      payload.company = "Legacy Payload Change";
      database.prepare("UPDATE internships SET payload_json = @payload WHERE id = 'summer-1'").run({
        payload: JSON.stringify(payload),
      });
    } finally {
      database.close();
    }

    let builds = 0;
    setFastDashboardIndexBuildHookForTests(() => { builds += 1; });
    try {
      const changed = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=all&q=legacy%20payload%20change&limit=8") as never, changed as never, databasePath);
      const payload = JSON.parse(changed.body.toString("utf8")) as { items: Array<{ company: string }> };
      expect(changed.statusCode).toBe(200);
      expect(payload.items).toEqual([]);
      expect(builds).toBe(1);

      const fresh = await waitForRoleList(
        "/api/roles?tab=summer&status=all&q=legacy%20payload%20change&limit=8",
        (result) => result.items.some((item) => item.company === "Legacy Payload Change"),
      );
      expect(fresh.response.statusCode).toBe(200);
      expect(fresh.payload.items.map((item) => item.company)).toEqual(["Legacy Payload Change"]);
      expect(builds).toBe(1);
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
      const restore = new DatabaseSync(databasePath);
      restore.prepare("UPDATE internships SET payload_json = @payload WHERE id = 'summer-1'").run({ payload: originalPayload });
      restore.close();
    }
  });

  it("updates board status validators without rebuilding unchanged role content", async () => {
    clearFastDashboardCacheForTests();
    await expect(prewarmFastDashboardIndexForTests(databasePath)).resolves.toBe(true);
    const beforeChanges = response();
    await requestHandler(request("GET", "/api/changes") as never, beforeChanges as never, databasePath);
    const beforeVersion = (JSON.parse(beforeChanges.body.toString("utf8")) as { version: string }).version;
    let builds = 0;
    setFastDashboardIndexBuildHookForTests(() => { builds += 1; });
    const originalGetCachedSnapshot = Object.getOwnPropertyDescriptor(GrindJobBoardClient.prototype, "getCachedSnapshot")?.value as (this: GrindJobBoardClient) => ReturnType<GrindJobBoardClient["getCachedSnapshot"]>;
    const boardStatus = vi.spyOn(GrindJobBoardClient.prototype, "getCachedSnapshot").mockImplementation(function(this: GrindJobBoardClient) {
      const snapshot = Reflect.apply(originalGetCachedSnapshot, this, []);
      return {
        ...snapshot,
        status: "ready",
        lastAttemptAt: new Date().toISOString(),
        failures: [],
      };
    });
    try {
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      const changesPayload = JSON.parse(changes.body.toString("utf8")) as { version: string };
      expect(changesPayload.version).not.toBe(beforeVersion);

      const roles = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, roles as never, databasePath);
      expect(roles.statusCode).toBe(200);
      expect(builds).toBe(0);
    } finally {
      boardStatus.mockRestore();
      setFastDashboardIndexBuildHookForTests(null);
    }
  });

  it("retries when a database commit lands between version and list reads", async () => {
    let hookCalls = 0;
    setFastSnapshotReadHookForTests(() => {
      hookCalls += 1;
      const mutation = new DatabaseSync(databasePath);
      try {
        const row = mutation.prepare("SELECT payload_json FROM internships WHERE id = 'summer-1'").get() as { payload_json: string };
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        payload.company = "AAAA SNAPSHOT RACE";
        mutation.prepare(`
          UPDATE internships
          SET company = @company, normalized_company = @normalizedCompany,
              payload_json = @payload, content_hash = @contentHash
          WHERE id = 'summer-1'
        `).run({
          company: "AAAA SNAPSHOT RACE",
          normalizedCompany: "aaaa snapshot race",
          payload: JSON.stringify(payload),
          contentHash: "race-snapshot-v2",
        });
      } finally {
        mutation.close();
      }
    });
    try {
      const captured = response();
      await requestHandler(
        request("GET", "/api/roles?tab=summer&status=open&q=aaaa%20snapshot%20race&limit=8") as never,
        captured as never,
        databasePath,
      );
      const payload = JSON.parse(captured.body.toString("utf8")) as { version: string; items: Array<{ company: string }> };
      expect(captured.statusCode).toBe(200);
      expect(hookCalls).toBe(1);
      expect(payload.items).toEqual([]);

      const fresh = await waitForRoleList(
        "/api/roles?tab=summer&status=open&q=aaaa%20snapshot%20race&limit=8",
        (result) => result.items.some((item) => item.company === "AAAA SNAPSHOT RACE"),
      );
      expect(fresh.response.statusCode).toBe(200);
      expect(fresh.payload.items.map((item) => item.company)).toEqual(["AAAA SNAPSHOT RACE"]);

      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      const changesPayload = JSON.parse(changes.body.toString("utf8")) as { version: string };
      expect(changesPayload.version).toBe(fresh.payload.version);
    } finally {
      setFastSnapshotReadHookForTests(null);
    }
  });

  it("serves the last coherent list during a racing crawl build, then hands off the fresh list", async () => {
    clearFastDashboardCacheForTests();
    const originalDatabase = new DatabaseSync(databasePath);
    const original = originalDatabase.prepare(`
      SELECT payload_json, company, normalized_company, content_hash
      FROM internships WHERE id = 'summer-1'
    `).get() as {
      payload_json: string;
      company: string;
      normalized_company: string;
      content_hash: string;
    };
    originalDatabase.close();

    const warm = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, warm as never, databasePath);
    expect(warm.statusCode).toBe(200);

    // Move the database to a new content key. The first candidate build then
    // loses a deliberate commit race, while the response can use the previous
    // coherent list until a clean follow-up build completes.
    const primeMutation = new DatabaseSync(databasePath);
    try {
      const payload = JSON.parse(original.payload_json) as Record<string, unknown>;
      payload.company = "SNAPSHOT PRIME";
      primeMutation.prepare(`
        UPDATE internships
        SET company = 'SNAPSHOT PRIME', normalized_company = 'snapshot prime',
            payload_json = @payload, content_hash = 'snapshot-prime'
        WHERE id = 'summer-1'
      `).run({ payload: JSON.stringify(payload) });
    } finally {
      primeMutation.close();
    }

    let hookCalls = 0;
    setFastDashboardIndexBuildHookForTests(() => {
      hookCalls += 1;
      const mutation = new DatabaseSync(databasePath);
      try {
        const row = mutation.prepare("SELECT payload_json FROM internships WHERE id = 'summer-1'").get() as { payload_json: string };
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        const company = `SNAPSHOT BUSY ${hookCalls}`;
        payload.company = company;
        mutation.prepare(`
          UPDATE internships
          SET company = @company, normalized_company = @normalizedCompany,
              payload_json = @payload, content_hash = @contentHash
          WHERE id = 'summer-1'
        `).run({
          company,
          normalizedCompany: company.toLowerCase(),
          payload: JSON.stringify(payload),
          contentHash: `snapshot-busy-${hookCalls}`,
        });
      } finally {
        mutation.close();
      }
    });
    try {
      const captured = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, captured as never, databasePath);
      const payload = JSON.parse(captured.body.toString("utf8")) as { items: Array<{ company: string }> };
      expect(captured.statusCode).toBe(200);
      expect(hookCalls).toBe(1);
      expect(payload.items.map((item) => item.company)).toContain(original.company);

      setFastDashboardIndexBuildHookForTests(null);
      const fresh = await waitForRoleList(
        "/api/roles?tab=summer&status=open&limit=8",
        (result) => result.items.some((item) => item.company === "SNAPSHOT BUSY 1"),
      );
      expect(fresh.response.statusCode).toBe(200);
      expect(fresh.payload.items.map((item) => item.company)).toContain("SNAPSHOT BUSY 1");
    } finally {
      setFastDashboardIndexBuildHookForTests(null);
      const restore = new DatabaseSync(databasePath);
      try {
        restore.prepare(`
          UPDATE internships
          SET company = @company, normalized_company = @normalizedCompany,
              payload_json = @payload, content_hash = @contentHash
          WHERE id = 'summer-1'
        `).run({
          company: original.company,
          normalizedCompany: original.normalized_company,
          payload: original.payload_json,
          contentHash: original.content_hash,
        });
      } finally {
        restore.close();
      }
      clearFastDashboardCacheForTests();
    }
  });

  it("keeps list, detail, and changes validators coherent across run-progress commits", async () => {
    const database = new DatabaseSync(databasePath);
    const run = database.prepare(`
      SELECT id, pages_visited, heartbeat_at, error_message, status, finished_at
      FROM crawl_runs ORDER BY id DESC LIMIT 1
    `).get() as {
      id: number;
      pages_visited: number;
      heartbeat_at: string | null;
      error_message: string | null;
      status: string;
      finished_at: string | null;
    };
    database.close();

    const mutations: Array<{ column: "pages_visited" | "heartbeat_at" | "error_message" | "status" | "finished_at"; value: number | string | null }> = [
      { column: "pages_visited", value: run.pages_visited + 1 },
      { column: "heartbeat_at", value: new Date(Date.now() + 1_000).toISOString() },
      { column: "error_message", value: "run-progress race warning" },
      { column: "status", value: "FAILED" },
      { column: "finished_at", value: new Date(Date.now() + 2_000).toISOString() },
    ];

    const mutateRun = (column: string, value: number | string | null): void => {
      const mutation = new DatabaseSync(databasePath);
      try {
        mutation.prepare(`UPDATE crawl_runs SET ${column} = @value WHERE id = @id`).run({ value, id: run.id });
      } finally {
        mutation.close();
      }
    };

    try {
      for (const mutation of mutations) {
        let hookCalls = 0;
        setFastRunRevisionCaptureHookForTests(() => {
          hookCalls += 1;
          mutateRun(mutation.column, mutation.value);
        });
        const list = response();
        await requestHandler(request("GET", "/api/roles?tab=summer&status=all&limit=8") as never, list as never, databasePath);
        expect(list.statusCode, `list ${mutation.column}`).toBe(200);
        expect(hookCalls, `list hook ${mutation.column}`).toBe(1);
        const listPayload = JSON.parse(list.body.toString("utf8")) as { version: string };

        const listChanges = response();
        await requestHandler(request("GET", "/api/changes") as never, listChanges as never, databasePath);
        const listChangesPayload = JSON.parse(listChanges.body.toString("utf8")) as { version: string; latestRun: Record<string, unknown> | null };
        expect(listChanges.statusCode, `list changes ${mutation.column}`).toBe(200);
        expect(listChangesPayload.version, `list version ${mutation.column}`).toBe(listPayload.version);
        expect(listChangesPayload.latestRun?.[mutation.column], `list run field ${mutation.column}`).toBe(mutation.value);

        hookCalls = 0;
        setFastRunRevisionCaptureHookForTests(() => {
          hookCalls += 1;
          mutateRun(mutation.column, mutation.value);
        });
        const detail = response();
        await requestHandler(request("GET", "/api/roles/internship/summer-2") as never, detail as never, databasePath);
        expect(detail.statusCode, `detail ${mutation.column}`).toBe(200);
        expect(hookCalls, `detail hook ${mutation.column}`).toBe(1);
        const detailEtag = detail.headers.ETag;
        if (!detailEtag) throw new Error(`Expected detail ETag for ${mutation.column}`);
        const stableDetail = response();
        await requestHandler(request("GET", "/api/roles/internship/summer-2", { "if-none-match": detailEtag }) as never, stableDetail as never, databasePath);
        expect(stableDetail.statusCode, `detail revalidation ${mutation.column}`).toBe(304);

        hookCalls = 0;
        setFastRunRevisionCaptureHookForTests(() => {
          hookCalls += 1;
          mutateRun(mutation.column, mutation.value);
        });
        const changes = response();
        await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
        expect(changes.statusCode, `changes ${mutation.column}`).toBe(200);
        expect(hookCalls, `changes hook ${mutation.column}`).toBe(1);
        const changesPayload = JSON.parse(changes.body.toString("utf8")) as { latestRun: Record<string, unknown> | null };
        expect(changesPayload.latestRun?.[mutation.column], `changes run field ${mutation.column}`).toBe(mutation.value);
        const changesEtag = changes.headers.ETag;
        if (!changesEtag) throw new Error(`Expected changes ETag for ${mutation.column}`);
        const stableChanges = response();
        await requestHandler(request("GET", "/api/changes", { "if-none-match": changesEtag }) as never, stableChanges as never, databasePath);
        expect(stableChanges.statusCode, `changes revalidation ${mutation.column}`).toBe(304);
      }
    } finally {
      setFastRunRevisionCaptureHookForTests(null);
      mutateRun("pages_visited", run.pages_visited);
      mutateRun("heartbeat_at", run.heartbeat_at);
      mutateRun("error_message", run.error_message);
      mutateRun("status", run.status);
      mutateRun("finished_at", run.finished_at);
    }
  });

  it("matches legacy updated semantics: open, eligible, and not new", async () => {
    const fixtureDirectory = mkdtempSync(join(tmpdir(), "internshipmatic-dashboard-updated-"));
    const fixturePath = join(fixtureDirectory, "updated.db");
    const settings = resolveSettings({ databasePath: fixturePath, outputDirectory: join(fixtureDirectory, "output") });
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(fixturePath);
    try {
      const roles = [
        makeInternship({ id: "updated-open", jobId: "UPDATED-OPEN", company: "Updated Open", applicationUrl: "https://boards.greenhouse.io/updated-open/apply", postingUrl: "https://boards.greenhouse.io/updated-open" }),
        makeInternship({ id: "updated-new", jobId: "UPDATED-NEW", company: "Updated New", applicationUrl: "https://boards.greenhouse.io/updated-new/apply", postingUrl: "https://boards.greenhouse.io/updated-new" }),
        makeInternship({ id: "updated-closed", jobId: "UPDATED-CLOSED", company: "Updated Closed", applicationUrl: "https://boards.greenhouse.io/updated-closed/apply", postingUrl: "https://boards.greenhouse.io/updated-closed" }),
        makeInternship({ id: "new-closed", jobId: "NEW-CLOSED", company: "New Closed", applicationUrl: "https://boards.greenhouse.io/new-closed/apply", postingUrl: "https://boards.greenhouse.io/new-closed" }),
      ];
      const runId = database.startRun(options);
      database.persistRun(runId, crawl(roles), 2);
      database.close();
      const mutation = new DatabaseSync(fixturePath);
      try {
        mutation.exec("BEGIN IMMEDIATE");
        mutation.prepare("UPDATE internships SET lifecycle_status = 'UPDATED' WHERE id IN ('updated-open', 'updated-new', 'updated-closed', 'new-closed')").run();
        mutation.prepare("UPDATE internships SET availability_status = 'closed' WHERE id IN ('updated-closed', 'new-closed')").run();
        mutation.prepare("UPDATE run_internships SET lifecycle_status = 'UPDATED' WHERE internship_id IN ('updated-open', 'updated-closed')").run();
        mutation.exec("COMMIT");
      } catch (error) {
        try { mutation.exec("ROLLBACK"); } catch { /* preserve the mutation error */ }
        throw error;
      } finally {
        mutation.close();
      }

      const captured = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=updated&limit=100") as never, captured as never, fixturePath);
      const payload = JSON.parse(captured.body.toString("utf8")) as { pagination: { total: number }; items: Array<{ id: string }> };
      expect(captured.statusCode).toBe(200);
      expect(payload.pagination.total).toBe(1);
      expect(payload.items.map((item) => item.id)).toEqual(["updated-open"]);

      const newCaptured = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&status=new&limit=100") as never, newCaptured as never, fixturePath);
      const newPayload = JSON.parse(newCaptured.body.toString("utf8")) as { pagination: { total: number }; items: Array<{ id: string }> };
      expect(newCaptured.statusCode).toBe(200);
      expect(newPayload.pagination.total).toBe(1);
      expect(newPayload.items.map((item) => item.id)).toEqual(["updated-new"]);
    } finally {
      try { database.close(); } catch { /* already closed after persistence */ }
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it("rejects zero/out-of-range limits and reports terminal pagination", async () => {
    for (const limit of ["0", "-1", "5001", "abc"]) {
      const captured = response();
      await requestHandler(request("GET", `/api/roles?limit=${limit}`) as never, captured as never, databasePath);
      expect(captured.statusCode, `limit=${limit}`).toBe(400);
    }
    const otherTabLimit = response();
    await requestHandler(request("GET", "/api/roles?tab=main&limit=101") as never, otherTabLimit as never, databasePath);
    expect(otherTabLimit.statusCode).toBe(400);
    const invalidOffset = response();
    await requestHandler(request("GET", "/api/roles?offset=-1") as never, invalidOffset as never, databasePath);
    expect(invalidOffset.statusCode).toBe(400);

    const terminal = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=1&offset=999") as never, terminal as never, databasePath);
    const payload = JSON.parse(terminal.body.toString("utf8")) as { pagination: { hasMore: boolean; nextOffset: number | null }; items: unknown[] };
    expect(terminal.statusCode).toBe(200);
    expect(payload.items).toHaveLength(0);
    expect(payload.pagination.hasMore).toBe(false);
    expect(payload.pagination.nextOffset).toBeNull();
  });

  it("defaults all role tabs to discovery dates, including undated listings", async () => {
    clearFastDashboardCacheForTests();
    const database = new DatabaseSync(databasePath);
    const originals = database.prepare(`
      SELECT id, payload_json, content_hash, first_seen_at
      FROM internships
      WHERE id IN ('summer-1', 'summer-2')
    `).all() as Array<{
      id: string;
      payload_json: string;
      content_hash: string;
      first_seen_at: string;
    }>;
    try {
      const firstSeenById = new Map([
        ["summer-1", "2026-08-10T12:00:00.000Z"],
        ["summer-2", "2026-08-14T12:00:00.000Z"],
      ]);
      for (const original of originals) {
        const firstSeenAt = firstSeenById.get(original.id);
        if (!firstSeenAt) continue;
        const payload = JSON.parse(original.payload_json) as Record<string, unknown>;
        payload.postingDate = null;
        database.prepare(`
          UPDATE internships
          SET payload_json = @payload, content_hash = @contentHash, first_seen_at = @firstSeenAt
          WHERE id = @id
        `).run({
          id: original.id,
          payload: JSON.stringify(payload),
          contentHash: `effective-date-${original.id}`,
          firstSeenAt,
        });
      }
    } finally {
      database.close();
    }

    try {
      const captured = response();
      await requestHandler(
        request("GET", "/api/roles?tab=main&status=open&limit=100") as never,
        captured as never,
        databasePath,
      );
      const payload = JSON.parse(captured.body.toString("utf8")) as {
        filters: { sort: string };
        items: Array<{ id: string; postingDate: string | null }>;
      };
      expect(captured.statusCode).toBe(200);
      expect(payload.filters.sort).toBe("recent");
      expect(payload.items.slice(0, 2).map((item) => item.id)).toEqual(["summer-2", "summer-1"]);
      expect(payload.items.slice(0, 2).every((item) => item.postingDate === null)).toBe(true);
    } finally {
      const restore = new DatabaseSync(databasePath);
      try {
        for (const original of originals) {
          restore.prepare(`
            UPDATE internships
            SET payload_json = @payload, content_hash = @contentHash, first_seen_at = @firstSeenAt
            WHERE id = @id
          `).run({
            id: original.id,
            payload: original.payload_json,
            contentHash: original.content_hash,
            firstSeenAt: original.first_seen_at,
          });
        }
      } finally {
        restore.close();
        clearFastDashboardCacheForTests();
      }
    }
  });

  it("requires Canadian locations for winter remote roles in both the scoped Canada feed and full catalog", async () => {
    const fixtureDirectory = mkdtempSync(join(tmpdir(), "scout-canada-winter-remote-"));
    const fixturePath = join(fixtureDirectory, "dashboard.db");
    const database = new InternshipDatabase(fixturePath);
    const settings = resolveSettings({ databasePath: fixturePath, outputDirectory: fixtureDirectory });
    const roles = [
      makeInternship({ id: "canadian", company: "Maple" }),
      makeInternship({
        id: "canadian-remote-winter", company: "Willow", jobId: "remote-canada",
        location: ["Remote Canada"], normalizedLocations: [], remoteStatus: "remote", internshipTerm: "Winter",
        applicationUrl: "https://careers.example/jobs/remote-canada", postingUrl: "https://careers.example/jobs/remote-canada",
      }),
      ...[
        { id: "remote-winter", company: "Birch" },
        { id: "remote-body", company: "Cedar", internshipTerm: null, internshipYear: null, description: "Software internship for Winter 2027." },
        { id: "remote-summer", company: "Pine", internshipTerm: "Summer" },
        { id: "remote-old-winter", company: "Aspen", internshipYear: "2026" },
        { id: "hybrid-winter", company: "Oak", remoteStatus: "hybrid" as const },
      ].map((overrides, index) => makeInternship({
        location: ["Remote in USA"], normalizedLocations: [], remoteStatus: "remote", internshipTerm: "Winter",
        jobId: `remote-${index}`, applicationUrl: `https://careers.example/jobs/remote-${index}`,
        postingUrl: `https://careers.example/jobs/remote-${index}`, ...overrides,
      })),
    ];
    const runId = database.startRun({ sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 0 } });
    database.persistRun(runId, crawl(roles), 1);
    database.close();
    try {
      clearFastDashboardCacheForTests();
      for (const status of ["open", "all"]) {
        const listed = await readRoleList(`/api/roles?view=all&tab=canada&status=${status}&season=all&limit=100`, fixturePath);
        expect(listed.response.statusCode).toBe(200);
        expect(listed.payload.items.map(({ id }) => id).sort()).toEqual(["canadian", "canadian-remote-winter"]);
        const remote = listed.payload.items.find(({ id }) => id === "canadian-remote-winter") as unknown as { location: string[]; canadianLocation: string | null };
        expect(remote.location).toEqual(["Remote Canada"]);
        expect(remote.canadianLocation).toBe("Remote Canada");
      }
      const winter = await readRoleList("/api/roles?view=all&tab=canada&season=winter&workMode=remote&limit=100", fixturePath);
      expect(winter.payload.items.map(({ id }) => id)).toEqual(["canadian-remote-winter"]);
      const summer = await readRoleList("/api/roles?view=all&tab=canada&season=summer&limit=100", fixturePath);
      expect(summer.payload.items.map(({ id }) => id)).toEqual(["canadian"]);
      const worldwide = await readRoleList("/api/roles?view=all&tab=winter&season=winter&workMode=remote&limit=100", fixturePath);
      expect(worldwide.payload.items.map(({ id }) => id).sort()).toEqual([
        "canadian-remote-winter", "remote-body", "remote-old-winter", "remote-winter",
      ]);
    } finally {
      closeFastRevisionTrackersForTests();
      clearFastDashboardCacheForTests();
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it.each(["canada", "main", "summer", "fall", "winter", "internship"])("orders %s by first discovery across pages and old sort links", async (tab) => {
    const fixtureDirectory = mkdtempSync(join(tmpdir(), "scout-canada-recent-"));
    const fixturePath = join(fixtureDirectory, "dashboard.db");
    const database = new InternshipDatabase(fixturePath);
    const settings = resolveSettings({ databasePath: fixturePath, outputDirectory: fixtureDirectory });
    const now = Date.now();
    const dayAgo = new Date(now - 86_400_000).toISOString();
    const twoDaysAgo = new Date(now - 2 * 86_400_000).toISOString();
    const options: ScoutRunOptions = {
      sources: ["https://example.com/careers"], settings,
      filters: { categories: [], newOnly: false, minScore: 0 },
    };
    const runId = database.startRun(options);
    const newestPosting = makeInternship({
      id: "canada-newest-posting", company: "Maple", jobId: "maple-1",
      applicationUrl: "https://careers.maple.example/jobs/1", postingUrl: "https://careers.maple.example/jobs/1",
      internshipTerm: "Summer Fall Winter",
      postingDate: dayAgo, discoveredAt: twoDaysAgo, lastVerifiedAt: new Date(now).toISOString(),
    });
    const newestDiscovery = makeInternship({
      id: "canada-newest-discovery", company: "Birch", jobId: "birch-2",
      applicationUrl: "https://careers.birch.example/jobs/2", postingUrl: "https://careers.birch.example/jobs/2",
      internshipTerm: "Summer Fall Winter",
      postingDate: twoDaysAgo, discoveredAt: dayAgo, lastVerifiedAt: dayAgo,
    });
    const usa = makeInternship({
      id: "usa-newest-discovery", company: "Pine", jobId: "pine-3",
      applicationUrl: "https://careers.pine.example/jobs/3", postingUrl: "https://careers.pine.example/jobs/3",
      location: ["Seattle, WA, USA"], normalizedLocations: [],
      internshipTerm: "Summer Fall Winter",
      postingDate: dayAgo, discoveredAt: new Date(now).toISOString(), lastVerifiedAt: new Date(now).toISOString(),
    });
    const undated = makeInternship({
      id: "canada-undated", company: "Cedar", jobId: "cedar-4",
      applicationUrl: "https://careers.cedar.example/jobs/4", postingUrl: "https://careers.cedar.example/jobs/4",
      internshipTerm: "Summer Fall Winter",
      postingDate: new Date(now).toISOString(), discoveredAt: new Date(now).toISOString(), lastVerifiedAt: new Date(now).toISOString(),
    });
    const legacyRelative = makeInternship({
      id: "canada-legacy-age", company: "Aspen", jobId: "aspen-5",
      applicationUrl: "https://careers.aspen.example/jobs/5", postingUrl: "https://careers.aspen.example/jobs/5",
      internshipTerm: "Summer Fall Winter",
      postingDate: "1d", discoveredAt: new Date(now - 10 * 86_400_000).toISOString(), lastVerifiedAt: new Date(now).toISOString(),
    });
    database.persistRun(runId, crawl([newestPosting, newestDiscovery, usa, undated, legacyRelative]), 3);
    database.close();
    // A refreshed payload must not outrank a genuinely new discovery. The
    // durable first-seen timestamp remains the source of discovery order.
    const stored = new DatabaseSync(fixturePath);
    try {
      stored.prepare("UPDATE internships SET payload_json = json_set(payload_json, '$.discoveredAt', ?) WHERE id = ?")
        .run(new Date(now).toISOString(), newestPosting.id);
      stored.prepare("UPDATE internships SET payload_json = json_set(payload_json, '$.applicationUrl', 'https://csjobs.ca/jobs/123/copy', '$.postingUrl', 'https://csjobs.ca/jobs/123/copy') WHERE id = ?")
        .run(undated.id);
      stored.prepare("UPDATE internships SET payload_json = json_set(payload_json, '$.postingDate', '1d') WHERE id = ?")
        .run(legacyRelative.id);
    } finally {
      stored.close();
    }
    try {
      clearFastDashboardCacheForTests();
      for (const sort of ["recent", "posted", "company", "relevance", "last-seen", "season"]) {
        const query = `?tab=${tab}&location=Toronto&sort=${sort}`;
        const captured = response();
        await requestHandler(request("GET", `/api/roles${query}`) as never, captured as never, fixturePath);
        const payload = JSON.parse(captured.body.toString("utf8")) as {
          filters: { tab: string; sort: string }; items: Array<{ id: string }>;
        };
        expect(captured.statusCode).toBe(200);
        expect(payload.filters).toMatchObject({ tab, sort: "recent" });
        expect(payload.items.map(({ id }) => id)).toEqual([undated.id, newestDiscovery.id, newestPosting.id, legacyRelative.id]);
        expect(payload.items[0]).toMatchObject({ id: undated.id, postingDate: null });
      }
      const pagedIds: string[] = [];
      for (let offset = 0; offset < 4; offset += 1) {
        const page = await readRoleList(`/api/roles?tab=${tab}&location=Toronto&sort=posted&limit=1&offset=${offset}`, fixturePath);
        expect(page.response.statusCode).toBe(200);
        pagedIds.push(...page.payload.items.map(({ id }) => id));
      }
      expect(pagedIds).toEqual([undated.id, newestDiscovery.id, newestPosting.id, legacyRelative.id]);
    } finally {
      clearFastDashboardCacheForTests();
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it("keeps canonical relative, prefixed, and date-only posting sort semantics", async () => {
    const base = Date.parse("2026-08-17T12:00:00.000Z");
    expect(parseDashboardSortDate("yesterday", base)).toBe(base - 86_400_000);
    expect(parseDashboardSortDate("2 days ago", base)).toBe(base - 2 * 86_400_000);
    expect(parseDashboardSortDate("1mo", base)).toBe(base - 2_592_000_000);
    expect(parseDashboardSortDate("Posted 2026-08-17", base)).toBe(new Date(2026, 7, 17).valueOf());

    const database = new DatabaseSync(databasePath);
    try {
      const postingDates: Record<string, string> = {
        "summer-1": "yesterday",
        "summer-2": "2 days ago",
      };
      for (const [id, postingDate] of Object.entries(postingDates)) {
        const row = database.prepare("SELECT payload_json FROM internships WHERE id = @id").get({ id }) as { payload_json: string };
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        payload.postingDate = postingDate;
        database.prepare("UPDATE internships SET payload_json = @payload, content_hash = @hash WHERE id = @id").run({
          id,
          payload: JSON.stringify(payload),
          hash: `sort-${id}-${postingDate}`,
        });
      }
    } finally {
      database.close();
    }
    const captured = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=open&sort=posted&limit=100") as never, captured as never, databasePath);
    const payload = JSON.parse(captured.body.toString("utf8")) as { items: Array<{ id: string }> };
    expect(captured.statusCode).toBe(200);
    expect(payload.items.map((item) => item.id)).toEqual(["summer-1", "summer-2"]);
  });

  it("hides CSJobs inactive notices and aging saved mirrors across lists and detail", async () => {
    const fixtureDirectory = mkdtempSync(join(tmpdir(), "internshipmatic-csjobs-visibility-"));
    const fixturePath = join(fixtureDirectory, "internships.db");
    const now = Date.parse("2026-10-25T12:00:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const source = "https://github.com/mazentalsam/Canada-CS-Internships-New-Grad";
    const jobIds: Record<string, number> = { stale: 1, fresh: 2, unknown: 3, warning: 4, closed: 5, employer: 6 };
    const role = (id: string, age: number | null, overrides: Partial<Internship> = {}): Internship => makeInternship({
      id, jobId: id, company: id, sourceUrl: source, sources: [source],
      applicationUrl: `https://csjobs.ca/jobs/${jobIds[id]}`,
      postingUrl: `https://csjobs.ca/jobs/${jobIds[id]}`,
      postingDate: age === null ? null : new Date(now - age * 86_400_000).toISOString(),
      discoveredAt: new Date(now).toISOString(), lastVerifiedAt: new Date(now).toISOString(),
      ...overrides,
    });
    const roles = [
      role("stale", 22), role("fresh", 20), role("unknown", null),
      role("warning", 1, { description: "Software engineering internship — posted 47 days ago — may no longer be active." }),
      role("closed", 22, { availabilityStatus: "closed", lifecycleStatus: "REMOVED_OR_CLOSED" }),
      role("employer", 30, { applicationUrl: "https://careers.example.com/jobs/6", postingUrl: "https://careers.example.com/jobs/6" }),
    ];
    const database = new InternshipDatabase(fixturePath);
    try {
      const settings = resolveSettings({ databasePath: fixturePath, outputDirectory: fixtureDirectory });
      const runId = database.startRun({ sources: [source], settings, filters: { categories: [], newOnly: false, minScore: 0 } });
      database.persistRun(runId, crawl(roles, source), 3);
    } finally { database.close(); }
    try {
      clearFastDashboardCacheForTests();
      for (const tab of ["main", "canada", "summer", "internship"]) {
        for (const status of ["open", "all"]) {
          const result = await readRoleList(`/api/roles?tab=${tab}&status=${status}&limit=100`, fixturePath);
          expect(result.response.statusCode).toBe(200);
          expect(result.payload.items.map(({ id }) => id).sort()).toEqual(["employer", "fresh", "unknown"]);
        }
      }
      for (const id of ["stale", "warning", "closed"]) {
        const detail = response();
        await requestHandler(request("GET", `/api/roles/internship/${id}`) as never, detail as never, fixturePath);
        expect(detail.statusCode).toBe(404);
      }
      // The cached candidate must expire even without another crawl or payload change.
      clock.mockReturnValue(now + 2 * 86_400_000);
      const later = await readRoleList("/api/roles?tab=canada&status=all&limit=100", fixturePath);
      expect(later.payload.items.map(({ id }) => id).sort()).toEqual(["employer", "unknown"]);
      const detail = response();
      await requestHandler(request("GET", "/api/roles/internship/fresh") as never, detail as never, fixturePath);
      expect(detail.statusCode).toBe(404);
    } finally {
      clock.mockRestore();
      clearFastDashboardCacheForTests();
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });

  it("hides postings older than the two-calendar-month cutoff", async () => {
    const database = new DatabaseSync(databasePath);
    const row = database.prepare("SELECT payload_json, content_hash FROM internships WHERE id = @id").get({ id: "summer-2" }) as { payload_json: string; content_hash: string };
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    payload.postingDate = "2026-01-01";
    database.prepare("UPDATE internships SET payload_json = @payload, content_hash = @hash WHERE id = @id").run({
      id: "summer-2",
      payload: JSON.stringify(payload),
      hash: "old-posting-test",
    });
    database.close();

    try {
      const listResponse = response();
      await requestHandler(
        request("GET", "/api/roles?tab=main&status=open&sort=posted&limit=100") as never,
        listResponse as never,
        databasePath,
      );
      expect(listResponse.statusCode).toBe(200);
      const fresh = await waitForRoleList(
        "/api/roles?tab=main&status=open&sort=posted&limit=100",
        (result) => !result.items.some((item) => item.id === "summer-2"),
      );
      expect(fresh.response.statusCode).toBe(200);
      const oldCard = fresh.payload.items.find((item) => item.id === "summer-2");
      expect(oldCard).toBeUndefined();

      const detailResponse = response();
      await requestHandler(
        request("GET", "/api/roles/internship/summer-2") as never,
        detailResponse as never,
        databasePath,
      );
      expect(detailResponse.statusCode).toBe(200);
    } finally {
      const restore = new DatabaseSync(databasePath);
      restore.prepare("UPDATE internships SET payload_json = @payload, content_hash = @hash WHERE id = @id").run({
        id: "summer-2",
        payload: row.payload_json,
        hash: row.content_hash,
      });
      restore.close();
      clearFastDashboardCacheForTests();
    }
  });

  it("preserves tab/search/sort behavior and serves details separately", async () => {
    const listResponse = response();
    await requestHandler(
      request("GET", "/api/roles?tab=main&status=open&sort=company&q=beta&limit=10") as never,
      listResponse as never,
      databasePath,
    );
    const listPayload = JSON.parse(listResponse.body.toString("utf8")) as { items: Array<{ id: string }> };
    expect(listPayload.items.map((item) => item.id)).toEqual(["summer-2"]);

    const detailResponse = response();
    await requestHandler(
      request("GET", "/api/roles/internship/summer-1") as never,
      detailResponse as never,
      databasePath,
    );
    const detailPayload = JSON.parse(detailResponse.body.toString("utf8")) as { contract: string; role: Record<string, unknown> };
    expect(detailResponse.statusCode).toBe(200);
    expect(detailPayload.contract).toBe("dashboard.role.v1");
    expect(detailPayload.role).toHaveProperty("description");
    expect(detailPayload.role).toHaveProperty("requiredQualifications");

    const encodedDetail = response();
    await requestHandler(
      request("GET", "/api/roles/%69nternship/summer%2D1") as never,
      encodedDetail as never,
      databasePath,
    );
    expect(encodedDetail.statusCode).toBe(200);

    const malformedRoute = response();
    await requestHandler(request("GET", "/api/roles/%ZZ/summer-1") as never, malformedRoute as never, databasePath);
    expect(malformedRoute.statusCode).toBe(400);
  });

  it("looks up detail payloads without parsing unrelated role rows", async () => {
    const database = new DatabaseSync(databasePath);
    let originalPayload: string;
    try {
      // A full-index implementation would parse this malformed unrelated
      // row and either discard the snapshot or pay the cost for every row.
      // The target detail projection remains independently readable.
      const original = database.prepare("SELECT payload_json FROM internships WHERE id = 'summer-1'").get() as { payload_json: string };
      originalPayload = original.payload_json;
      database.prepare("UPDATE internships SET payload_json = 'not-json' WHERE id = 'summer-1'").run();
    } finally {
      database.close();
    }
    const captured = response();
    await requestHandler(request("GET", "/api/roles/internship/summer-2") as never, captured as never, databasePath);
    const payload = JSON.parse(captured.body.toString("utf8")) as { role: { id: string; description?: string } };
    expect(captured.statusCode).toBe(200);
    expect(payload.role.id).toBe("summer-2");
    expect(payload.role.description).toBeTruthy();
    const restore = new DatabaseSync(databasePath);
    try {
      restore.prepare("UPDATE internships SET payload_json = @payload WHERE id = 'summer-1'").run({ payload: originalPayload });
    } finally {
      restore.close();
    }
  });

  it("compresses a compact response when the client advertises gzip", async () => {
    const captured = response();
    await requestHandler(
      request("GET", "/api/roles?tab=main&status=all&limit=100", { "accept-encoding": "gzip" }) as never,
      captured as never,
      databasePath,
    );
    expect(captured.statusCode).toBe(200);
    expect(captured.headers["Content-Encoding"]).toBe("gzip");
    expect(captured.headers.Vary).toBe("Accept-Encoding, Cookie");
    expect(captured.headers["Content-Length"]).toBe(String(captured.body.byteLength));
    expect(JSON.parse(gunzipSync(captured.body).toString("utf8"))).toHaveProperty("items");
  });

  it("uses bounded response compression for live roles and skips compression on HEAD", async () => {
    const path = "/api/roles?tab=main&status=all&limit=100";
    clearResponseRepresentationCacheForTests();
    const head = response();
    await requestHandler(request("HEAD", path, { "accept-encoding": "br" }) as never, head as never, databasePath);
    expect(head.statusCode).toBe(200);
    expect(head.body).toHaveLength(0);
    expect(head.headers["Content-Length"]).toBeUndefined();
    expect(getResponseRepresentationCacheStatsForTests()).toMatchObject({ misses: 0, hits: 0 });

    const first = response();
    await requestHandler(request("GET", path, { "accept-encoding": "br" }) as never, first as never, databasePath);
    expect(first.statusCode).toBe(200);
    expect(first.headers["Content-Encoding"]).toBe("br");
    expect(JSON.parse(brotliDecompressSync(first.body).toString("utf8"))).toHaveProperty("items");
    expect(getResponseRepresentationCacheStatsForTests()).toMatchObject({ misses: 1, hits: 0 });

    const repeat = response();
    await requestHandler(request("GET", path, { "accept-encoding": "br" }) as never, repeat as never, databasePath);
    expect(repeat.body.equals(first.body)).toBe(true);
    expect(getResponseRepresentationCacheStatsForTests()).toMatchObject({ misses: 1, hits: 1 });
  });

  it("negotiates wildcard/q encodings and supports HEAD with representation length", async () => {
    const identity = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=100") as never, identity as never, databasePath);
    expect(identity.statusCode).toBe(200);
    expect(identity.headers["Content-Encoding"]).toBeUndefined();
    const repeatIdentity = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=100") as never, repeatIdentity as never, databasePath);
    expect(repeatIdentity.headers.ETag).toBe(identity.headers.ETag);

    const head = response();
    await requestHandler(request("HEAD", "/api/roles?tab=main&status=all&limit=100") as never, head as never, databasePath);
    expect(head.statusCode).toBe(200);
    expect(head.body).toHaveLength(0);
    expect(head.headers["Content-Length"]).toBe(String(identity.body.byteLength));
    expect(head.headers.Vary).toBe("Accept-Encoding, Cookie");

    const wildcard = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=100", {
      "accept-encoding": "gzip;q=0, *;q=0.8",
    }) as never, wildcard as never, databasePath);
    expect(wildcard.statusCode).toBe(200);
    expect(wildcard.headers["Content-Encoding"]).toBe("br");
    expect(wildcard.headers["Content-Length"]).toBe(String(wildcard.body.byteLength));

    const preferredGzip = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=100", {
      "accept-encoding": "br;q=0.2, gzip;q=0.9",
    }) as never, preferredGzip as never, databasePath);
    expect(preferredGzip.headers["Content-Encoding"]).toBe("gzip");
  });

  it("supports lightweight ETag polling and minimal action mutations", async () => {
    const changesResponse = response();
    await requestHandler(request("GET", "/api/changes") as never, changesResponse as never, databasePath);
    const etag = changesResponse.headers.ETag;
    expect(etag).toBeTruthy();
    if (!etag) throw new Error("Expected an ETag");
    expect(etag.startsWith("W/"), "dashboard validators are semantic weak ETags").toBe(true);
    const changesPayload = JSON.parse(changesResponse.body.toString("utf8")) as {
      latestRun: { id: number } | null;
      runs: Array<{ id: number; started_at: string; finished_at: string | null; status: string; internships_discovered: number }>;
      sources: Array<{ url: string; isConfigured: boolean }>;
      sourceResults: Array<{ url: string }>;
    };
    expect(Array.isArray(changesPayload.runs)).toBe(true);
    expect(changesPayload.runs.length).toBeGreaterThan(0);
    expect(changesPayload.runs.length).toBeLessThanOrEqual(5);
    expect(changesPayload.runs[0]?.id).toBe(changesPayload.latestRun?.id);
    expect(changesPayload.sources.some((source) => source.isConfigured)).toBe(true);
    expect(Array.isArray(changesPayload.sourceResults)).toBe(true);
    // Live source health is compact (no role cards, no coverage notes), but it
    // includes every configured URL so the Provenance panel can render rows.
    expect(changesResponse.body.byteLength).toBeLessThan(24_000);

    const unchangedResponse = response();
    await requestHandler(request("GET", "/api/changes", { "if-none-match": etag }) as never, unchangedResponse as never, databasePath);
    expect(unchangedResponse.statusCode).toBe(304);
    expect(unchangedResponse.body).toHaveLength(0);
    expect(unchangedResponse.headers["Content-Length"]).toBeUndefined();
    expect(unchangedResponse.headers.Vary).toBe("Accept-Encoding, Cookie");

    const listMatchResponse = response();
    await requestHandler(request("GET", "/api/changes", {
      "if-none-match": `"not-current", ${etag}`,
    }) as never, listMatchResponse as never, databasePath);
    expect(listMatchResponse.statusCode).toBe(304);

    const database = new DatabaseSync(databasePath);
    try {
      database.prepare("UPDATE crawl_runs SET pages_visited = pages_visited + 1 WHERE id = (SELECT MAX(id) FROM crawl_runs)").run();
    } finally {
      database.close();
    }
    const progressChanged = response();
    await requestHandler(request("GET", "/api/changes", { "if-none-match": etag }) as never, progressChanged as never, databasePath);
    expect(progressChanged.statusCode).toBe(200);
    expect(progressChanged.headers.ETag).not.toBe(etag);

    const staleDatabase = new DatabaseSync(databasePath);
    const staleTime = new Date(Date.now() - 21 * 60 * 1_000).toISOString();
    try {
      staleDatabase.prepare(`
        INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
        VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)
      `).run({ startedAt: staleTime, heartbeatAt: staleTime });
    } finally {
      staleDatabase.close();
    }
    const stale = response();
    await requestHandler(request("GET", "/api/changes") as never, stale as never, databasePath);
    const stalePayload = JSON.parse(stale.body.toString("utf8")) as { scan: { active: boolean } };
    expect(stalePayload.scan.active).toBe(false);

    const freshDatabase = new DatabaseSync(databasePath);
    try {
      freshDatabase.prepare("UPDATE crawl_runs SET heartbeat_at = @heartbeatAt WHERE id = (SELECT MAX(id) FROM crawl_runs)").run({ heartbeatAt: new Date().toISOString() });
    } finally {
      freshDatabase.close();
    }
    const fresh = response();
    const staleEtag = stale.headers.ETag;
    if (!staleEtag) throw new Error("Expected stale changes ETag");
    await requestHandler(request("GET", "/api/changes", { "if-none-match": staleEtag }) as never, fresh as never, databasePath);
    const freshPayload = JSON.parse(fresh.body.toString("utf8")) as { scan: { active: boolean } };
    expect(freshPayload.scan.active).toBe(true);
    expect(fresh.headers.ETag).not.toBe(stale.headers.ETag);
    const liveSourceDatabase = new DatabaseSync(databasePath);
    const liveSourceUrl = "https://jobs.example.test/live-source";
    try {
      const run = liveSourceDatabase.prepare("SELECT MAX(id) AS id FROM crawl_runs").get() as { id: number };
      liveSourceDatabase.prepare(`
        INSERT INTO sources (url, created_at) VALUES (@url, @createdAt)
        ON CONFLICT(url) DO NOTHING
      `).run({ url: liveSourceUrl, createdAt: new Date().toISOString() });
      const source = liveSourceDatabase.prepare("SELECT id FROM sources WHERE url = @url").get({ url: liveSourceUrl }) as { id: number };
      liveSourceDatabase.prepare(`
        INSERT INTO source_run_results (
          run_id, source_id, settled, completed, pages_visited, potential_postings_inspected,
          jobs_discovered, failure_count, started_at, status
        ) VALUES (
          @runId, @sourceId, 0, 0, 0, 0, 0, 0, @startedAt, 'source_unavailable'
        )
      `).run({ runId: run.id, sourceId: source.id, startedAt: new Date().toISOString() });
    } finally {
      liveSourceDatabase.close();
    }
    const liveSources = response();
    await requestHandler(request("GET", "/api/changes") as never, liveSources as never, databasePath);
    const livePayload = JSON.parse(liveSources.body.toString("utf8")) as {
      scan: { currentSources: Array<{ url: string }> };
      sourceResults: Array<{ url: string; settled: number }>;
      sources: Array<{ url: string }>;
    };
    expect(livePayload.scan.currentSources.map((source) => source.url)).toContain(liveSourceUrl);
    expect(livePayload.sourceResults).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: liveSourceUrl, settled: 0 }),
    ]));
    expect(livePayload.sources.map((source) => source.url)).toContain(liveSourceUrl);
    const freshEtag = fresh.headers.ETag;
    if (!freshEtag) throw new Error("Expected fresh changes ETag");
    const errorMutation = new DatabaseSync(databasePath);
    try {
      errorMutation.prepare("UPDATE crawl_runs SET error_message = 'progress warning' WHERE id = (SELECT MAX(id) FROM crawl_runs)").run();
    } finally {
      errorMutation.close();
    }
    const errorChanged = response();
    await requestHandler(request("GET", "/api/changes", { "if-none-match": freshEtag }) as never, errorChanged as never, databasePath);
    expect(errorChanged.statusCode).toBe(200);
    expect(errorChanged.headers.ETag).not.toBe(freshEtag);
    const finishedEtag = errorChanged.headers.ETag;
    if (!finishedEtag) throw new Error("Expected error mutation ETag");
    const finishedMutation = new DatabaseSync(databasePath);
    try {
      finishedMutation.prepare("UPDATE crawl_runs SET finished_at = @finishedAt WHERE id = (SELECT MAX(id) FROM crawl_runs)").run({ finishedAt: new Date().toISOString() });
    } finally {
      finishedMutation.close();
    }
    const finishedChanged = response();
    await requestHandler(request("GET", "/api/changes", { "if-none-match": finishedEtag }) as never, finishedChanged as never, databasePath);
    expect(finishedChanged.statusCode).toBe(200);
    expect(finishedChanged.headers.ETag).not.toBe(finishedEtag);

    const concurrent = await Promise.all(Array.from({ length: 8 }, async () => {
      const captured = response();
      await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=8") as never, captured as never, databasePath);
      return { status: captured.statusCode, payload: JSON.parse(captured.body.toString("utf8")) as { version: string; items?: unknown[] } };
    }));
    expect(concurrent.every(({ status }) => status === 200)).toBe(true);
    expect(new Set(concurrent.map(({ payload }) => payload.version)).size).toBe(1);
    expect(concurrent.every(({ payload }) => (payload.items?.length ?? 0) <= 8)).toBe(true);

    const actionResponse = response();
    await requestHandler(request("POST", "/api/actions", {}, {
      listingType: "internship",
      listingId: "summer-1",
      action: "cant_fit",
      company: "Acme Labs",
      title: "Software Engineering Intern",
    }) as never, actionResponse as never, databasePath);
    const actionPayload = JSON.parse(actionResponse.body.toString("utf8")) as Record<string, unknown>;
    expect(actionResponse.statusCode).toBe(200);
    expect(actionPayload).not.toHaveProperty("internships");
    expect(actionPayload).toHaveProperty("listingAction");

    const hiddenRoles = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=8") as never, hiddenRoles as never, databasePath);
    const hiddenPayload = JSON.parse(hiddenRoles.body.toString("utf8")) as {
      appliedRoleCount: number;
      stats: { hidden: number };
      items: Array<{ id?: string; listingId?: string }>;
    };
    expect(hiddenPayload.appliedRoleCount).toBe(0);
    expect(hiddenPayload.stats.hidden).toBe(1);
    expect(hiddenPayload.items.some((item) => (item.listingId ?? item.id) === "summer-1")).toBe(false);

    const hiddenFromMain = response();
    await requestHandler(request("GET", "/api/roles?tab=main&status=all&limit=100") as never, hiddenFromMain as never, databasePath);
    const hiddenFromMainPayload = JSON.parse(hiddenFromMain.body.toString("utf8")) as {
      items: Array<{ id?: string; listingId?: string }>;
    };
    expect(hiddenFromMainPayload.items.some((item) => (item.listingId ?? item.id) === "summer-1")).toBe(false);

    const hiddenDetail = response();
    await requestHandler(request("GET", "/api/roles/internship/summer-1") as never, hiddenDetail as never, databasePath);
    expect(hiddenDetail.statusCode).toBe(404);

    const hiddenLegacy = response();
    await requestHandler(request("GET", "/api/data") as never, hiddenLegacy as never, databasePath);
    expect(hiddenLegacy.statusCode).toBe(410);

    const appliedAction = response();
    await requestHandler(request("POST", "/api/actions", {}, {
      listingType: "internship",
      listingId: "summer-2",
      action: "applied",
      company: "Beta Labs",
      title: "Software Engineering Intern",
    }) as never, appliedAction as never, databasePath);
    const appliedPayload = JSON.parse(appliedAction.body.toString("utf8")) as { appliedRoleCount: number };
    expect(appliedPayload.appliedRoleCount).toBe(1);

    const appliedChanges = response();
    await requestHandler(request("GET", "/api/changes") as never, appliedChanges as never, databasePath);
    const appliedChangesPayload = JSON.parse(appliedChanges.body.toString("utf8")) as { appliedRoleCount: number };
    expect(appliedChangesPayload.appliedRoleCount).toBe(1);

    const undoApplied = response();
    await requestHandler(request("DELETE", "/api/actions?listingType=internship&listingId=summer-2") as never, undoApplied as never, databasePath);
    const undoPayload = JSON.parse(undoApplied.body.toString("utf8")) as { appliedRoleCount: number };
    expect(undoPayload.appliedRoleCount).toBe(0);

    const changedResponse = response();
    await requestHandler(request("GET", "/api/changes", { "if-none-match": etag }) as never, changedResponse as never, databasePath);
    const changedPayload = JSON.parse(changedResponse.body.toString("utf8")) as { appliedRoleCount: number };
    expect(changedResponse.statusCode).toBe(200);
    expect(changedPayload.appliedRoleCount).toBe(0);
    expect(changedResponse.headers.ETag).not.toBe(etag);
  });

  it("collapses seven existing iCIMS copies before pagination and applies one decision to their URL variants", async () => {
    const path = join(directory, "icims-copies.db");
    const date = new Date().toISOString();
    const url = "https://careers-kinaxis.icims.com/jobs/35343/intern-developer%2c-ai-solutions/job";
    const original = makeInternship({ id: "icims-0", company: "Kinaxis", title: "Intern Developer, AI Solutions", jobId: null, applicationUrl: url, postingUrl: url, discoveredAt: date, lastVerifiedAt: date });
    const copies = Array.from({ length: 7 }, (_, index) => makeInternship({ ...original, id: `icims-${index}`, applicationUrl: url.replace("35343", String(35343 + index)), postingUrl: url.replace("35343", String(35343 + index)) }));
    const distinct = makeInternship({ ...original, id: "icims-distinct", applicationUrl: url.replace("35343", "99999"), postingUrl: url.replace("35343", "99999") });
    const options: ScoutRunOptions = { sources: [original.sourceUrl], settings: resolveSettings({ databasePath: path, outputDirectory: directory }), filters: { categories: [], newOnly: false, minScore: 0 } };
    const store = new InternshipDatabase(path);
    store.persistRun(store.startRun(options), crawl([...copies, distinct]), 2);
    store.close();
    const db = new DatabaseSync(path);
    for (const [index, copy] of copies.entries()) {
      const copyUrl = index % 2 ? "https://careers-kinaxis.icims.com/jobs/35343/job" : url;
      const payload = { ...copy, applicationUrl: copyUrl, postingUrl: copyUrl };
      db.prepare("UPDATE internships SET application_url = ?, posting_url = ?, payload_json = ?, provider_identity = NULL WHERE id = ?")
        .run(copyUrl, copyUrl, JSON.stringify(payload), copy.id);
    }
    db.close();
    try {
      const first = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=1", path);
      expect((first.payload as unknown as { pagination: { total: number } }).pagination.total).toBe(2);
      const full = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      expect(full.payload.items).toHaveLength(2);
      const saved = response();
      await requestHandler(request("POST", "/api/actions", {}, { listingType: "internship", listingId: original.id, action: "cant_fit", company: original.company, title: original.title }) as never, saved as never, path);
      expect(saved.statusCode).toBe(200);
      const hidden = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      expect(hidden.payload.items.map((item) => item.id)).toEqual([distinct.id]);
    } finally { clearFastDashboardCacheForTests(); clearDashboardDataCacheForTests(); }
  });

  it("collapses resolved redirect copies and expires Skip/Applied suppression without restarting", async () => {
    const path = join(directory, "redirect-window.db");
    const now = Date.now();
    const date = new Date(now).toISOString();
    const employer = "https://jobs.ashbyhq.com/solink/c973029a-83fa-449e-b4a9-0a1514165430";
    const wrapperA = "https://grind.fyi/j?t=solink-one";
    const wrapperB = "https://grind.fyi/j?t=solink-two";
    const first = makeInternship({ id: "solink-one", company: "Solink", jobId: "grind:one", applicationUrl: wrapperA, postingUrl: wrapperA, discoveredAt: date, lastVerifiedAt: date });
    const second = makeInternship({ ...first, id: "solink-two", jobId: "grind:two", applicationUrl: wrapperB, postingUrl: wrapperB });
    const distinct = makeInternship({ ...first, id: "solink-distinct", jobId: "another-posting", applicationUrl: employer.replace("c973029a", "c973029b"), postingUrl: employer.replace("c973029a", "c973029b") });
    const options: ScoutRunOptions = { sources: [first.sourceUrl], settings: resolveSettings({ databasePath: path, outputDirectory: directory }), filters: { categories: [], newOnly: false, minScore: 0 } };
    const store = new InternshipDatabase(path);
    store.persistRun(store.startRun(options), crawl([first, second, distinct]), 2);
    store.close();
    const db = new DatabaseSync(path);
    saveListingDestination(db, wrapperA, employer);
    saveListingDestination(db, wrapperB, employer.replace("/solink/", "/Solink/"));
    db.close();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(now);
      const before = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      expect(before.response.statusCode).toBe(200);
      expect(before.payload.items).toHaveLength(2);
      const selected = before.payload.items.find((item) => item.id !== distinct.id)!;
      for (const action of ["cant_fit", "applied"] as const) {
        const saved = response();
        await requestHandler(request("POST", "/api/actions", {}, { listingType: "internship", listingId: selected.id, action, company: first.company, title: first.title }) as never, saved as never, path);
        expect(saved.statusCode).toBe(200);
        const hidden = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
        expect(hidden.payload.items.map((item) => item.id)).toEqual([distinct.id]);
      }
      vi.setSystemTime(now + LISTING_DUPLICATE_WINDOW_MS - 1);
      const beforeExpiry = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      expect(beforeExpiry.payload.items.map((item) => item.id)).toEqual([distinct.id]);
      vi.setSystemTime(now + LISTING_DUPLICATE_WINDOW_MS);
      const afterExpiry = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      expect(afterExpiry.payload.items.some((item) => item.id === selected.id)).toBe(true);
      const detail = response();
      await requestHandler(request("GET", `/api/roles/internship/${selected.id}`) as never, detail as never, path);
      expect(detail.statusCode).toBe(200);
      const history = new DatabaseSync(path, { readOnly: true });
      expect(history.prepare("SELECT action, application_stage FROM user_listing_actions").all()).toEqual([{ action: "applied", application_stage: "applied" }]);
      history.close();
    } finally { vi.useRealTimers(); clearFastDashboardCacheForTests(); clearDashboardDataCacheForTests(); }
  });

  it("groups Steel reposts before pagination and keeps CIBC/Tower decisions hidden for months while allowing a new cycle", async () => {
    const path = join(directory, "hiring-cycle-copies.db");
    const now = Date.now();
    const date = new Date(now).toISOString();
    const source = "https://example.com/careers";
    const steelUrl = "https://jobs.ashbyhq.com/steel/5fbdbebf-ddb2-4264-a941-3ab6d475208c";
    const base = { internshipTerm: null, internshipYear: null, jobId: null, discoveredAt: date, lastVerifiedAt: date };
    const steel = makeInternship({ ...base, id: "steel-direct", company: "Steel", title: "Software Engineer Intern", applicationUrl: steelUrl, postingUrl: steelUrl, postingDate: new Date(now - 10 * 86_400_000).toISOString(), internshipTerm: "Summer", internshipYear: "2027" });
    const cibcUrl = "https://cibc.wd3.myworkdayjobs.com/campus/job/Toronto-ON/Advanced-Analytics-and-AI-Co-op_2621440";
    const cibc = makeInternship({ ...base, id: "cibc-direct", company: "CIBC", title: "Advanced Analytics and AI Co-op", applicationUrl: cibcUrl, postingUrl: cibcUrl });
    const towerUrl = "https://zapply.jobs/l/d/greenhouse-towerresearchcapital-7077280?s=gh-canada-internships-2027";
    const tower = makeInternship({ ...base, id: "tower-original", company: "Tower Research Capital", title: "Machine Learning Intern", applicationUrl: towerUrl, postingUrl: towerUrl,
      location: ["Montreal"], normalizedLocations: [{ raw: "Montreal", country: "Canada", provinceState: "Quebec", city: "Montreal", remote: false, remoteScope: null }] });
    const copies = [
      makeInternship({ ...steel, id: "steel-csjobs", postingDate: date, title: "Software Engineer Intern (Summer 2027)", applicationUrl: "https://csjobs.ca/jobs/631158/software-engineer-intern-summer-2027-at-steel", postingUrl: "https://csjobs.ca/jobs/631158/software-engineer-intern-summer-2027-at-steel", location: ["Toronto, CA"], normalizedLocations: [] }),
      makeInternship({ ...cibc, id: "cibc-copy-1", applicationUrl: "https://csjobs.ca/jobs/625259/advanced-analytics-and-ai-co-op-at-cibc", postingUrl: "https://csjobs.ca/jobs/625259/advanced-analytics-and-ai-co-op-at-cibc" }),
      makeInternship({ ...cibc, id: "cibc-copy-2", applicationUrl: "https://csjobs.ca/jobs/632461/advanced-analytics-and-ai-co-op-at-cibc", postingUrl: "https://csjobs.ca/jobs/632461/advanced-analytics-and-ai-co-op-at-cibc" }),
      makeInternship({ ...tower, id: "tower-csjobs", company: "Capital de Recherche Tower", applicationUrl: "https://csjobs.ca/jobs/622126/machine-learning-intern-at-capital-de-recherche-tower", postingUrl: "https://csjobs.ca/jobs/622126/machine-learning-intern-at-capital-de-recherche-tower", location: ["Montréal, Canada"] }),
      makeInternship({ ...tower, id: "tower-direct", company: "Tower Research", applicationUrl: "https://tower-research.com/open-positions?gh_jid=7077280", postingUrl: "https://tower-research.com/open-positions?gh_jid=7077280" }),
    ];
    const options: ScoutRunOptions = { sources: [source], settings: resolveSettings({ databasePath: path, outputDirectory: directory }), filters: { categories: [], newOnly: false, minScore: 0 } };
    const store = new InternshipDatabase(path);
    store.persistRun(store.startRun(options), crawl([steel, cibc, tower, ...copies]), 2);
    store.close();
    try {
      const first = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=1", path);
      expect((first.payload as unknown as { pagination: { total: number } }).pagination.total).toBe(3);
      const full = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path);
      const steelCard = full.payload.items.find((item) => item.company === "Steel");
      expect(steelCard).toMatchObject({ postingDate: steel.postingDate });
      for (const [job, action] of [[steel, "applied"], [cibc, "cant_fit"], [tower, "cant_fit"]] as const) {
        const saved = response();
        await requestHandler(request("POST", "/api/actions", {}, { listingType: "internship", listingId: job.id, action, company: job.company, title: job.title }) as never, saved as never, path);
        expect(saved.statusCode).toBe(200);
      }
      expect((await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path)).payload.items).toHaveLength(0);
      const db = new DatabaseSync(path);
      db.prepare("DELETE FROM internships WHERE id IN (?, ?, ?)").run(steel.id, cibc.id, tower.id);
      db.close();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now + 31 * 86_400_000);
      expect((await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", path)).payload.items).toHaveLength(0);
      for (const copy of copies) {
        const detail = response();
        await requestHandler(request("GET", `/api/roles/internship/${copy.id}`) as never, detail as never, path);
        expect(detail.statusCode).toBe(404);
      }
      const next = makeInternship({ ...steel, id: "steel-next-cycle", internshipYear: "2028", discoveredAt: new Date().toISOString(), lastVerifiedAt: new Date().toISOString() });
      const nextStore = new InternshipDatabase(path);
      nextStore.persistRun(nextStore.startRun(options), crawl([next]), 2);
      nextStore.close();
      const fresh = await waitForRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", (payload) => payload.items.some((job) => job.id === next.id), path);
      expect(fresh.payload.items.map((job) => job.id)).toEqual([next.id]);
      const detail = response();
      await requestHandler(request("GET", `/api/roles/internship/${next.id}`) as never, detail as never, path);
      expect(detail.statusCode).toBe(200);
      const history = new DatabaseSync(path, { readOnly: true });
      expect(history.prepare("SELECT count(*) n FROM user_listing_actions").get()?.n).toBe(3);
      history.close();
    } finally { vi.useRealTimers(); clearFastDashboardCacheForTests(); clearDashboardDataCacheForTests(); }
  });

  it.each(["republished", "reopened"] as const)(
    "shows an applied role again when it is %s one month later",
    async (repost) => {
      const path = join(directory, `applied-${repost}.db`);
      const source = "https://boards.greenhouse.io/northstar";
      const query = "/api/roles?view=all&tab=canada&status=open";
      const date = "2026-09-14T00:00:00.000Z";
      const anniversary = "2026-10-14T00:00:00.000Z";
      const original = makeInternship({
        sourceUrl: source, sources: [source], postingDate: "2026-08-20",
        discoveredAt: date, lastVerifiedAt: date,
      });
      const options: ScoutRunOptions = {
        sources: [source], settings: resolveSettings({ databasePath: path, outputDirectory: directory }),
        filters: { categories: [], newOnly: false, minScore: 0 },
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(date));
      const store = new InternshipDatabase(path);
      const persist = (result: CrawlResult) => store.persistRun(store.startRun(options), result, 2);
      try {
        persist(crawl([original], source));
        const action = response();
        await requestHandler(request("POST", "/api/actions", {}, {
          listingType: "internship", listingId: original.id, action: "applied", company: original.company, title: original.title,
        }) as never, action as never, path);
        expect(action.statusCode).toBe(200);
        expect((await readRoleList(query, path)).payload.items).toHaveLength(0);

        vi.setSystemTime(new Date("2026-10-13T00:00:00.000Z"));
        persist(crawl([{ ...original, lastVerifiedAt: new Date().toISOString() }], source));
        expect((await readRoleList(query, path)).payload.items).toHaveLength(0);
        vi.setSystemTime(new Date(anniversary));
        persist(crawl([{ ...original, postingDate: anniversary, lastVerifiedAt: anniversary }], source));
        expect((await readRoleList(query, path)).payload.items).toHaveLength(0);
        if (repost === "reopened") {
          persist({ ...crawl([], source), closedPages: [{ url: original.postingUrl, reason: "HTTP 404", statusCode: 404 }] });
          vi.setSystemTime(new Date(Date.parse(anniversary) + 1));
        }

        const repostedAt = new Date().toISOString();
        const current = {
          ...original, lastVerifiedAt: repostedAt,
          ...(repost === "republished" ? { postingDate: anniversary, employerPostingDate: anniversary } : {}),
        };
        persist(crawl([current], source));
        const visible = await waitForRoleList(query, (payload) => payload.items.length > 0, path);
        expect(visible.payload.items).toMatchObject([{ firstSeenAt: repostedAt, isNew: true }]);
        const repostId = visible.payload.items[0]!.id;
        expect(repostId).not.toBe(original.id);
        vi.setSystemTime(new Date(Date.parse(repostedAt) + 60_000));
        persist(crawl([{ ...current, lastVerifiedAt: new Date().toISOString() }], source));
        expect((await readRoleList(query, path)).payload.items.map(({ id }) => id)).toEqual([repostId]);
        const detail = response();
        await requestHandler(request("GET", `/api/roles/internship/${repostId}`) as never, detail as never, path);
        expect(detail.statusCode).toBe(200);

        const skip = response();
        await requestHandler(request("POST", "/api/actions", {}, {
          listingType: "internship", listingId: repostId, action: "cant_fit", company: original.company, title: original.title,
        }) as never, skip as never, path);
        expect(skip.statusCode).toBe(200);
        expect((await readRoleList(query, path)).payload.items).toHaveLength(0);
        const history = new DatabaseSync(path, { readOnly: true });
        try {
          expect(history.prepare("SELECT listing_id, action, created_at FROM user_listing_actions ORDER BY created_at").all())
            .toEqual([
              { listing_id: original.id, action: "applied", created_at: date },
              { listing_id: repostId, action: "cant_fit", created_at: new Date().toISOString() },
            ]);
        } finally { history.close(); }
      } finally {
        store.close();
        vi.useRealTimers();
        clearFastDashboardCacheForTests();
        clearDashboardDataCacheForTests();
      }
    },
  );

  it("deduplicates legacy Workday copies before pagination and remembers an application after the original listing disappears", async () => {
    const workdayDatabasePath = join(directory, "workday-copies.db");
    const first = makeManulifeInternship();
    const second = makeManulifeInternship({
      id: "manulife-copy", company: "Manulife Financial", title: "Software Engineer Intern", jobId: "job_1ce073612c554f73",
      applicationUrl: "https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs/job/Waterloo-Ontario/Summer-Intern-2027---Software-Engineering_JR26081686-1",
      postingUrl: "https://earlycareerradar.com/jobs/job_1ce073612c554f73",
    });
    const different = makeManulifeInternship({
      id: "manulife-different", jobId: "JR26081684",
      applicationUrl: first.applicationUrl.replace("JR26081686", "JR26081684"),
      postingUrl: first.postingUrl.replace("JR26081686", "JR26081684"),
    });
    const settings = resolveSettings({ databasePath: workdayDatabasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: [first.sourceUrl], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const database = new InternshipDatabase(workdayDatabasePath);
    // Seed separate rows, then restore a legacy copy that predates the new
    // employer/requisition index. The dashboard must also handle old data.
    const seed = { ...second, applicationUrl: second.applicationUrl.replace("JR26081686", "JR99999999") };
    database.persistRun(database.startRun(options), crawl([first, seed, different]), 2);
    database.close();
    const legacy = new DatabaseSync(workdayDatabasePath);
    legacy.prepare("UPDATE internships SET application_url = @url, canonical_application_url = @url, provider_identity = 'provider-job:manulife|old-source-id', payload_json = @payload WHERE id = @id")
      .run({ id: second.id, url: second.applicationUrl, payload: JSON.stringify(second) });
    legacy.close();

    try {
      const page = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=1", workdayDatabasePath);
      expect(page.response.statusCode).toBe(200);
      expect(page.payload.items).toHaveLength(1);
      expect((page.payload as unknown as { pagination: { total: number } }).pagination.total).toBe(2);

      const action = response();
      await requestHandler(request("POST", "/api/actions", {}, {
        listingType: "internship", listingId: first.id, action: "applied", company: first.company, title: first.title,
      }) as never, action as never, workdayDatabasePath);
      expect(action.statusCode).toBe(200);
      const removed = new DatabaseSync(workdayDatabasePath);
      removed.prepare("DELETE FROM internships WHERE id = ?").run(first.id);
      // Prove legacy context rebuild works even without a new persisted key.
      removed.prepare("DELETE FROM user_listing_action_identities WHERE identity_key LIKE 'workday-job:%'").run();
      removed.close();

      const hidden = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", workdayDatabasePath);
      expect(hidden.payload.items.map((role) => role.id)).toEqual([different.id]);
      const detail = response();
      await requestHandler(request("GET", `/api/roles/internship/${second.id}`) as never, detail as never, workdayDatabasePath);
      expect(detail.statusCode).toBe(404);
      const saved = new DatabaseSync(workdayDatabasePath, { readOnly: true });
      expect(saved.prepare("SELECT listing_id, action, application_stage FROM user_listing_actions").all())
        .toEqual([{ listing_id: first.id, action: "applied", application_stage: "applied" }]);
      saved.close();
    } finally {
      clearFastDashboardCacheForTests();
      clearDashboardDataCacheForTests();
    }
  });

  it("deduplicates legacy CMPA source copies before Canada pagination and keeps them hidden after a decision", async () => {
    const cmpaDatabasePath = join(directory, "cmpa-copies.db");
    const source = "https://github.com/dreamworkhq/Tech-Internships-2027";
    const first = makeCmpaInternship();
    const second = makeCmpaInternship({ id: "cmpa-copy", applicationUrl: first.applicationUrl, company: "**Cmpa/Acpm**", jobId: "7e531699-916d-480c-b208-b824dab0c658" });
    const settings = resolveSettings({ databasePath: cmpaDatabasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = { sources: [source], settings, filters: { categories: [], newOnly: false, minScore: 60 } };
    const database = new InternshipDatabase(cmpaDatabasePath);
    database.persistRun(database.startRun(options), crawl([first, { ...second, applicationUrl: "https://separate.example/jobs/99999", company: "Separate Employer" }], source), 2);
    database.close();
    // Simulate records already saved before alias/aggregator normalization.
    const legacy = new DatabaseSync(cmpaDatabasePath);
    legacy.prepare("UPDATE internships SET company = @company, normalized_company = 'cmpa acpm', payload_json = @payload WHERE id = @id")
      .run({ id: second.id, company: second.company, payload: JSON.stringify(second) });
    legacy.prepare("UPDATE internships SET normalized_company = 'carrieres cmpa acpm' WHERE id = @id").run({ id: first.id });
    legacy.close();

    try {
      const page = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=1", cmpaDatabasePath);
      expect(page.response.statusCode).toBe(200);
      expect(page.payload.items).toHaveLength(1);
      const counts = page.payload as unknown as { pagination: { total: number; hasMore: boolean }; counts: { canada: number } };
      expect(counts.pagination).toMatchObject({ total: 1, hasMore: false });
      expect(counts.counts.canada).toBe(1);
      const next = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=1&offset=1", cmpaDatabasePath);
      expect(next.payload.items).toHaveLength(0);

      const full = response();
      await requestHandler(request("GET", "/api/data") as never, full as never, cmpaDatabasePath);
      expect(full.statusCode).toBe(410);

      const selected = page.payload.items[0]!;
      const action = response();
      await requestHandler(request("POST", "/api/actions", {}, {
        listingType: "internship", listingId: selected.id, action: "cant_fit", company: selected.company, title: first.title,
      }) as never, action as never, cmpaDatabasePath);
      expect(action.statusCode).toBe(200);
      const hidden = await readRoleList("/api/roles?view=all&tab=canada&status=open&limit=100", cmpaDatabasePath);
      expect(hidden.payload.items).toHaveLength(0);
    } finally {
      clearFastDashboardCacheForTests();
      clearDashboardDataCacheForTests();
    }
  });

  it("keeps a handled role hidden when a source copy has a new listing id", async () => {
    const aliasDatabasePath = join(directory, "source-copy.db");
    const sourceUrl = "https://alias.example/careers";
    const copiedRole = makeInternship({
      id: "source-copy",
      company: "Alias Labs",
      applicationUrl: "https://careers.alias.example/jobs/software-engineering-intern",
      postingUrl: "https://careers.alias.example/jobs/software-engineering-intern",
      jobId: null,
      sourceUrl,
      sources: [sourceUrl],
    });
    const settings = resolveSettings({ databasePath: aliasDatabasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = {
      sources: [sourceUrl],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const database = new InternshipDatabase(aliasDatabasePath);
    const runId = database.startRun(options);
    database.persistRun(runId, crawl([copiedRole], sourceUrl), 2);
    database.close();

    const action = response();
    await requestHandler(request("POST", "/api/actions", {}, {
      listingType: "grind",
      listingId: "handled-board-copy",
      action: "cant_fit",
      company: copiedRole.company,
      title: copiedRole.title,
      applicationUrl: copiedRole.applicationUrl,
      postingUrl: "https://boards.greenhouse.io/alias/jobs/777",
      jobId: "REQ-777",
      location: copiedRole.location.join(" · "),
    }) as never, action as never, aliasDatabasePath);
    expect(action.statusCode).toBe(200);

    // Leave one unrelated persisted identity so the detail path must rebuild
    // the action row instead of treating an empty projection as the only
    // migration signal.
    const projection = new DatabaseSync(aliasDatabasePath);
    projection.prepare("DELETE FROM user_listing_action_identities WHERE user_id = 'dashboard-test-user' AND listing_key = @listingKey").run({ listingKey: "grind:handled-board-copy" });
    projection.prepare(`
      INSERT INTO user_listing_action_identities (user_id, listing_key, identity_key, direct_job_ids_json)
      VALUES ('dashboard-test-user', 'grind:unrelated', 'listing:grind:unrelated', '[]')
    `).run();
    projection.close();

    try {
      const roles = response();
      await requestHandler(request("GET", "/api/roles?tab=main&status=open&limit=100") as never, roles as never, aliasDatabasePath);
      const rolesPayload = JSON.parse(roles.body.toString("utf8")) as { items: Array<{ listingId?: string; id?: string }> };
      expect(rolesPayload.items.some((item) => (item.listingId ?? item.id) === "source-copy")).toBe(false);

      const detail = response();
      await requestHandler(request("GET", "/api/roles/internship/source-copy") as never, detail as never, aliasDatabasePath);
      expect(detail.statusCode).toBe(404);

      const legacy = response();
      await requestHandler(request("GET", "/api/data") as never, legacy as never, aliasDatabasePath);
      expect(legacy.statusCode).toBe(410);
    } finally {
      clearFastDashboardCacheForTests();
      clearDashboardDataCacheForTests();
    }
  });

  it.each([
    { provider: "Jobright", wrapperUrl: "https://jobright.ai/jobs/info/6a91d9989864261ccd29f558",
      destinationUrl: "https://jobs.intuit.com/job/mountain-view/summer-2027-software-engineering-intern-full-stack/27595/99856180864?jr_id=6a91d9989864261ccd29f558" },
    { provider: "Zapply", wrapperUrl: "https://zapply.jobs/l/d/greenhouse-intuit-99856180864?s=gh-canada-internships-2027",
      destinationUrl: "https://jobs.intuit.com/job/mountain-view/summer-2027-software-engineering-intern-full-stack/27595/99856180864" },
  ])("replaces $provider links with the employer URL in roles and applications", async ({ provider, wrapperUrl: jobrightUrl, destinationUrl }) => {
    const jobrightDatabasePath = join(directory, `original-links-${provider}.db`);
    const sourceUrl = "https://example.com/jobright-source";
    const settings = resolveSettings({ databasePath: jobrightDatabasePath, outputDirectory: join(directory, "output") });
    const options: ScoutRunOptions = {
      sources: [sourceUrl],
      settings,
      filters: { categories: [], newOnly: false, minScore: 60 },
    };
    const internship = makeInternship({
      id: `original-links-${provider}`,
      jobId: "6a91d9989864261ccd29f558",
      sourceUrl,
      sources: [sourceUrl],
      applicationUrl: jobrightUrl,
      postingUrl: jobrightUrl,
      qualificationDetails: QualificationDetailsSchema.parse({ applicationUrl: jobrightUrl }),
    });
    const database = new InternshipDatabase(jobrightDatabasePath);
    const runId = database.startRun(options);
    database.persistRun(runId, crawl([internship], sourceUrl), 2);
    database.close();

    clearFastDashboardCacheForTests();
    clearDashboardDataCacheForTests();
    try {
      if (provider === "Zapply") {
        const unresolved = response();
        await requestHandler(request("GET", "/api/roles?tab=main&status=open&limit=100") as never, unresolved as never, jobrightDatabasePath);
        const payload = JSON.parse(unresolved.body.toString("utf8")) as { items: Array<{ id: string }> };
        expect(payload.items.some((item) => item.id === internship.id)).toBe(true);
        const unresolvedDetail = response();
        await requestHandler(request("GET", `/api/roles/internship/${internship.id}`) as never, unresolvedDetail as never, jobrightDatabasePath);
        expect(unresolvedDetail.statusCode).toBe(200);
        const db = new DatabaseSync(jobrightDatabasePath);
        // A second referring repository must consume the same exact posting cache.
        saveListingDestination(db, jobrightUrl.replace("gh-canada-internships", "gh-internships"), destinationUrl);
        db.close();
      }
      const roles = response();
      await requestHandler(
        request("GET", "/api/roles?tab=main&status=open&limit=100") as never,
        roles as never,
        jobrightDatabasePath,
      );
      const rolesPayload = JSON.parse(roles.body.toString("utf8")) as {
        items: Array<{ id?: string; listingId?: string; applicationUrl: string; postingUrl: string }>;
      };
      const role = rolesPayload.items.find((item) => (item.listingId ?? item.id) === internship.id);
      expect(roles.statusCode).toBe(200);
      expect(role).toMatchObject({ applicationUrl: destinationUrl, postingUrl: destinationUrl });
      expect(role?.applicationUrl).not.toMatch(/jobright\.ai|zapply\.(jobs|com)/);

      const detail = response();
      await requestHandler(
        request("GET", `/api/roles/internship/${internship.id}`) as never,
        detail as never,
        jobrightDatabasePath,
      );
      const detailPayload = JSON.parse(detail.body.toString("utf8")) as {
        role: {
          applicationUrl: string;
          postingUrl: string;
          qualificationDetails: { applicationUrl: string | null };
        };
      };
      expect(detail.statusCode).toBe(200);
      expect(detailPayload.role).toMatchObject({
        applicationUrl: destinationUrl,
        postingUrl: destinationUrl,
        qualificationDetails: { applicationUrl: destinationUrl },
      });

      const applied = response();
      await requestHandler(request("POST", "/api/actions", {}, {
        listingType: "internship",
        listingId: internship.id,
        action: "applied",
        company: internship.company,
        title: internship.title,
      }) as never, applied as never, jobrightDatabasePath);
      expect(applied.statusCode).toBe(200);

      const applications = response();
      await requestHandler(request("GET", "/api/applications") as never, applications as never, jobrightDatabasePath);
      const applicationsPayload = JSON.parse(applications.body.toString("utf8")) as {
        applications: Array<{ listingId: string; applicationUrl: string | null; postingUrl: string | null }>;
      };
      const application = applicationsPayload.applications.find((item) => item.listingId === internship.id);
      expect(applications.statusCode).toBe(200);
      expect(application).toMatchObject({ applicationUrl: destinationUrl, postingUrl: destinationUrl });
    } finally {
      clearFastDashboardCacheForTests();
      clearDashboardDataCacheForTests();
    }
  });

  it("changes the polling validator at local midnight for relative-date semantics", async () => {
    const beforeMidnight = new Date(2026, 7, 17, 23, 59, 59, 0);
    const afterMidnight = new Date(2026, 7, 18, 0, 0, 1, 0);
    expect(dashboardLocalDayKey(beforeMidnight.valueOf())).not.toBe(dashboardLocalDayKey(afterMidnight.valueOf()));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(beforeMidnight);
      const before = response();
      await requestHandler(request("GET", "/api/changes") as never, before as never, databasePath);
      vi.setSystemTime(afterMidnight);
      const after = response();
      await requestHandler(request("GET", "/api/changes") as never, after as never, databasePath);
      expect(before.headers.ETag).toBeTruthy();
      expect(after.headers.ETag).not.toBe(before.headers.ETag);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps cancellation state coherent across changes, refresh, and scan routes", async () => {
    const cleanupRuns = (): void => {
      const database = new DatabaseSync(databasePath);
      try {
        database.prepare("UPDATE crawl_runs SET status = 'FAILED', finished_at = @finishedAt, heartbeat_at = NULL, cancel_requested_at = NULL WHERE status = 'RUNNING'").run({ finishedAt: new Date().toISOString() });
      } finally {
        database.close();
      }
    };
    const insertRunning = (timestamp: string): number => {
      const database = new DatabaseSync(databasePath);
      try {
        const result = database.prepare(`
          INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
          VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)
        `).run({ startedAt: timestamp, heartbeatAt: timestamp });
        return Number(result.lastInsertRowid);
      } finally {
        database.close();
      }
    };
    const readScan = (captured: CapturedResponse): { active: boolean; terminationRequested: boolean; runId: number | null } => {
      const payload = JSON.parse(captured.body.toString("utf8")) as { scan?: { active: boolean; terminationRequested: boolean; runId: number | null }; status?: { active: boolean; terminationRequested: boolean; runId: number | null } };
      return payload.scan ?? payload.status ?? (() => { throw new Error("Expected scan state"); })();
    };

    cleanupRuns();
    const freshRunId = insertRunning(new Date().toISOString());
    try {
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      const refresh = response();
      await requestHandler(request("POST", "/api/refresh") as never, refresh as never, databasePath);
      const scan = response();
      await requestHandler(request("POST", "/api/scan") as never, scan as never, databasePath);
      for (const captured of [changes, refresh, scan]) {
        expect(captured.statusCode).toBe(200);
        expect(readScan(captured)).toMatchObject({ active: true, terminationRequested: false, runId: freshRunId });
      }

      const cancel = new DatabaseSync(databasePath);
      try {
        cancel.prepare("UPDATE crawl_runs SET cancel_requested_at = @requestedAt WHERE id = @runId").run({ requestedAt: new Date().toISOString(), runId: freshRunId });
      } finally {
        cancel.close();
      }
      const requestedChanges = response();
      await requestHandler(request("GET", "/api/changes") as never, requestedChanges as never, databasePath);
      expect(requestedChanges.statusCode).toBe(200);
      expect(readScan(requestedChanges)).toMatchObject({ active: true, terminationRequested: true, runId: freshRunId });

      const stale = new DatabaseSync(databasePath);
      try {
        stale.prepare("UPDATE crawl_runs SET heartbeat_at = @staleAt, cancel_requested_at = NULL WHERE id = @runId").run({
          staleAt: new Date(Date.now() - 21 * 60 * 1_000).toISOString(),
          runId: freshRunId,
        });
      } finally {
        stale.close();
      }
      const staleChanges = response();
      await requestHandler(request("GET", "/api/changes") as never, staleChanges as never, databasePath);
      expect(staleChanges.statusCode).toBe(200);
      expect(readScan(staleChanges)).toMatchObject({ active: false, terminationRequested: false });

      let starts = 0;
      setDashboardScoutRunnerForTests(() => {
        starts += 1;
        return Promise.resolve({ persisted: { runId: 20_000 + starts } } as never);
      });
      const staleRefresh = response();
      await requestHandler(request("POST", "/api/refresh") as never, staleRefresh as never, databasePath);
      expect(staleRefresh.statusCode).toBe(202);
      expect((JSON.parse(staleRefresh.body.toString("utf8")) as { started: boolean }).started).toBe(true);
      expect(readScan(staleRefresh)).toMatchObject({ active: true, terminationRequested: false });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      resetDashboardScanStateForTests();
      cleanupRuns();

      const newScan = response();
      await requestHandler(request("POST", "/api/scan") as never, newScan as never, databasePath);
      expect(newScan.statusCode).toBe(202);
      expect((JSON.parse(newScan.body.toString("utf8")) as { started: boolean }).started).toBe(true);
      expect(readScan(newScan)).toMatchObject({ active: true, terminationRequested: false });
      expect(starts).toBe(2);
    } finally {
      setDashboardScoutRunnerForTests(null);
      resetDashboardScanStateForTests();
      cleanupRuns();
    }
  });

  it("does not force a second live-board refresh when a scan is already running", async () => {
    const database = new DatabaseSync(databasePath);
    try {
      database.prepare(`
        INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
        VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 1)
      `).run({ startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() });
    } finally {
      database.close();
    }
    const previousSkip = process.env.DASHBOARD_SKIP_LIVE_BOARD;
    delete process.env.DASHBOARD_SKIP_LIVE_BOARD;
    const boardRefresh = vi.spyOn(GrindJobBoardClient.prototype, "getSnapshot");
    try {
      const captured = response();
      await requestHandler(request("POST", "/api/refresh") as never, captured as never, databasePath);
      expect(captured.statusCode).toBe(200);
      expect(boardRefresh).not.toHaveBeenCalled();
    } finally {
      boardRefresh.mockRestore();
      if (previousSkip === undefined) delete process.env.DASHBOARD_SKIP_LIVE_BOARD;
      else process.env.DASHBOARD_SKIP_LIVE_BOARD = previousSkip;
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("UPDATE crawl_runs SET status = 'FAILED', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = (SELECT MAX(id) FROM crawl_runs WHERE status = 'RUNNING')").run({
        finishedAt: new Date().toISOString(),
      });
      cleanup.close();
    }
  });

  it("separates request validation errors from unavailable database errors", async () => {
    const invalidAction = response();
    await requestHandler(request("POST", "/api/actions", {}, "not-json") as never, invalidAction as never, databasePath);
    expect(invalidAction.statusCode).toBe(400);

    const offlineGrindAction = response();
    await requestHandler(request("POST", "/api/actions", {}, {
      listingType: "grind",
      listingId: "offline-board-job",
      action: "cant_fit",
      company: "Offline Board",
      title: "Software Engineering Intern",
    }) as never, offlineGrindAction as never, databasePath);
    expect(offlineGrindAction.statusCode).toBe(200);

    const missingDatabase = response();
    await requestHandler(request("GET", "/api/roles?limit=1") as never, missingDatabase as never, join(directory, "missing.db"));
    expect(missingDatabase.statusCode).toBe(503);
  });

  it("caps live run history at the latest five crawls", async () => {
    const database = new DatabaseSync(databasePath);
    try {
      for (let index = 0; index < 6; index += 1) {
        const startedAt = new Date(Date.now() - ((6 - index) * 60_000)).toISOString();
        database.prepare(`
          INSERT INTO crawl_runs (started_at, finished_at, status, options_json, sources_requested, internships_discovered)
          VALUES (@startedAt, @finishedAt, 'COMPLETED', '{}', 1, @roles)
        `).run({ startedAt, finishedAt: startedAt, roles: index + 10 });
      }
    } finally {
      database.close();
    }

    const changes = response();
    await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
    const changesPayload = JSON.parse(changes.body.toString("utf8")) as {
      latestRun: { id: number };
      runs: Array<{ id: number; internships_discovered: number }>;
    };
    expect(changes.statusCode).toBe(200);
    expect(changesPayload.runs).toHaveLength(5);
    expect(changesPayload.runs.map((run) => run.id)).toEqual(
      [...changesPayload.runs.map((run) => run.id)].sort((left, right) => right - left),
    );
    expect(changesPayload.runs[0]?.id).toBe(changesPayload.latestRun.id);

    const roles = response();
    await requestHandler(request("GET", "/api/roles?tab=summer&status=open&limit=1") as never, roles as never, databasePath);
    const rolesPayload = JSON.parse(roles.body.toString("utf8")) as {
      latestRun: { id: number };
      runs: Array<{ id: number }>;
    };
    expect(rolesPayload.runs.map((run) => run.id)).toEqual(changesPayload.runs.map((run) => run.id));
    expect(rolesPayload.latestRun.id).toBe(changesPayload.latestRun.id);
  });

  it("publishes the in-progress source URL on the live change stream", async () => {
    const sourceUrl = "https://jobs.example.test/current-source-check";
    const startedAt = new Date().toISOString();
    const database = new DatabaseSync(databasePath);
    let runId: number;
    try {
      database.prepare(`
        INSERT INTO crawl_runs (started_at, heartbeat_at, status, options_json, sources_requested)
        VALUES (@startedAt, @heartbeatAt, 'RUNNING', '{}', 2)
      `).run({ startedAt, heartbeatAt: startedAt });
      runId = Number((database.prepare("SELECT MAX(id) AS id FROM crawl_runs").get() as { id: number }).id);
      database.prepare("INSERT INTO sources (url, created_at) VALUES (@url, @now)").run({ url: sourceUrl, now: startedAt });
      const sourceId = Number((database.prepare("SELECT id FROM sources WHERE url = @url").get({ url: sourceUrl }) as { id: number }).id);
      database.prepare(`
        INSERT INTO source_run_results (run_id, source_id, settled, completed, started_at)
        VALUES (@runId, @sourceId, 0, 0, @startedAt)
      `).run({ runId, sourceId, startedAt });
    } finally {
      database.close();
    }

    try {
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      expect(changes.statusCode).toBe(200);
      const payload = JSON.parse(changes.body.toString("utf8")) as {
        scan: { active: boolean; currentSource: { url: string } | null; currentSources: Array<{ url: string }> };
      };
      expect(payload.scan.active).toBe(true);
      expect(payload.scan.currentSource?.url).toBe(sourceUrl);
      expect(payload.scan.currentSources.map((source) => source.url)).toEqual([sourceUrl]);

      const roles = response();
      await requestHandler(request("GET", "/api/roles?tab=summer&limit=1") as never, roles as never, databasePath);
      const rolesPayload = JSON.parse(roles.body.toString("utf8")) as { scan: { currentSource: { url: string } | null } };
      expect(rolesPayload.scan.currentSource?.url).toBe(sourceUrl);
    } finally {
      const cleanup = new DatabaseSync(databasePath);
      cleanup.prepare("UPDATE crawl_runs SET status = 'FAILED', finished_at = @finishedAt, heartbeat_at = NULL WHERE id = @runId").run({
        finishedAt: new Date().toISOString(),
        runId,
      });
      cleanup.close();
    }
  });

  it("publishes an in-process source URL even when the latest stored run is already completed", async () => {
    const sourceUrl = "https://jobs.example.test/in-memory-current-source";
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDashboardScoutRunnerForTests(async (options) => {
      options.onRunStarted?.(12_345);
      options.onSourceStarted?.(sourceUrl, new Date().toISOString());
      await gate;
      return { persisted: { runId: 12_345 } } as never;
    });
    try {
      const started = response();
      await requestHandler(request("POST", "/api/refresh") as never, started as never, databasePath);
      expect(started.statusCode).toBe(202);
      const changes = response();
      await requestHandler(request("GET", "/api/changes") as never, changes as never, databasePath);
      const payload = JSON.parse(changes.body.toString("utf8")) as {
        scan: { active: boolean; currentSource: { url: string } | null; runId: number | null };
      };
      expect(payload.scan.active).toBe(true);
      expect(payload.scan.runId).toBe(12_345);
      expect(payload.scan.currentSource?.url).toBe(sourceUrl);
    } finally {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      resetDashboardScanStateForTests();
      setDashboardScoutRunnerForTests(null);
    }
  });

  it("persists a user-added source and starts a deterministic crawl with it", async () => {
    const sourceUrl = "https://custom.example/careers/?utm_source=dashboard";
    let observedSources: string[] = [];
    const execution = {
      crawl: crawl([]),
      persisted: {
        runId: 54_321,
        internships: [],
        counts: { NEW: 0, UPDATED: 0, UNCHANGED: 0, REMOVED_OR_CLOSED: 0 },
      },
      displayed: [],
      jsonPath: "",
      csvPath: "",
    };
    setDashboardScoutRunnerForTests(async (options) => {
      observedSources = options.sources;
      return execution;
    });
    resetDashboardScanStateForTests();
    try {
      const captured = response();
      await requestHandler(
        request("POST", "/api/sources", {}, { url: sourceUrl }) as never,
        captured as never,
        databasePath,
      );
      const payload = JSON.parse(captured.body.toString("utf8")) as {
        source: { url: string; created: boolean; isConfigured: boolean };
        started: boolean;
        queued: boolean;
        scan: { configuredSourceCount: number };
      };
      expect(captured.statusCode).toBe(202);
      expect(payload.source).toMatchObject({
        url: "https://custom.example/careers",
        created: true,
        isConfigured: true,
      });
      expect(payload.started).toBe(true);
      expect(payload.queued).toBe(false);
      expect(payload.scan.configuredSourceCount).toBeGreaterThan(19);
      expect(observedSources).toContain("https://custom.example/careers");

      const database = new DatabaseSync(databasePath, { readOnly: true });
      const row = database.prepare("SELECT is_configured FROM sources WHERE url = @url").get({ url: "https://custom.example/careers" }) as { is_configured: number };
      database.close();
      expect(row.is_configured).toBe(1);
    } finally {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      resetDashboardScanStateForTests();
      setDashboardScoutRunnerForTests(null);
    }
  });

  it("uses the active edition for queued scans while preserving the active scan snapshot", async () => {
    const sourceUrl = "https://queued.example/jobs";
    const createSignal = () => {
      let resolveSignal!: () => void;
      return {
        promise: new Promise<void>((resolve) => { resolveSignal = resolve; }),
        resolve: () => resolveSignal(),
      };
    };
    const activeGate = createSignal();
    const queuedGate = createSignal();
    const queuedStarted = createSignal();
    const editions: string[] = [];
    const execution: ScoutExecution = {
      crawl: crawl([]),
      persisted: {
        runId: 54_322,
        internships: [],
        counts: { NEW: 0, UPDATED: 0, UNCHANGED: 0, REMOVED_OR_CLOSED: 0 },
      },
      displayed: [],
      jsonPath: "",
      csvPath: "",
    };
    setDashboardEditionForTests("personal");
    setDashboardScoutRunnerForTests(async (options) => {
      editions.push(options.settings.edition);
      if (editions.length === 1) await activeGate.promise;
      else if (editions.length === 2) {
        queuedStarted.resolve();
        await queuedGate.promise;
      }
      return execution;
    });
    resetDashboardScanStateForTests();
    try {
      const refresh = response();
      await requestHandler(request("POST", "/api/refresh") as never, refresh as never, databasePath);
      expect(refresh.statusCode).toBe(202);
      expect(editions).toEqual(["personal"]);

      const queued = response();
      await requestHandler(request("POST", "/api/sources", {}, { url: sourceUrl }) as never, queued as never, databasePath);
      expect(queued.statusCode).toBe(202);
      expect(JSON.parse(queued.body.toString("utf8"))).toMatchObject({ started: false, queued: true });

      setDashboardEditionForTests("public");
      activeGate.resolve();
      await queuedStarted.promise;
      expect(editions).toEqual(["personal", "public"]);
    } finally {
      activeGate.resolve();
      queuedGate.resolve();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      setDashboardEditionForTests("personal");
      resetDashboardScanStateForTests();
      setDashboardScoutRunnerForTests(null);
    }
  });
});
