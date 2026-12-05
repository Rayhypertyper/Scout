import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INTERN_LIST_SOURCE_URL } from "../src/config/internListSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { InternListAdapter, INTERN_LIST_API_URL } from "../src/crawler/adapters/internList.js";
import { HttpClient } from "../src/crawler/http.js";
import { InternshipDatabase } from "../src/database/db.js";
import { extractJobs } from "../src/extractors/index.js";
import { runScout } from "../src/scout.js";
import { Logger } from "../src/utils/logger.js";

const ids = ["a".repeat(24), "b".repeat(24), "c".repeat(24)];
const directories: string[] = [];
const requestUrl = (input: Parameters<typeof fetch>[0]): string => typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const record = (jobId: string) => ({ jobId, properties: {
  title: "Software Engineering Intern - Summer 2027", company: "Northstar Labs", location: "Toronto, Canada",
  qualifications: "Currently pursuing a Bachelor's degree in Computer Science. Build and test TypeScript software services and Python APIs.",
}, postedAt: Date.now() });

function fixture() {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const directory = mkdtempSync(join(tmpdir(), "intern-list-api-pipeline-"));
  directories.push(directory);
  const settings = resolveSettings({ databasePath: join(directory, "test.db"), outputDirectory: directory,
    cacheTtlMs: 0, perHostDelayMs: 0, retryCount: 0, maxDepth: 0, maxPagesPerSource: 1 });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(requestUrl(input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n");
    if (url.origin === "https://www.intern-list.com" && url.pathname === "/") return new Response('<button data-job-path="/us/swe">Software</button><button data-job-path="/ca/swe">Canada</button>');
    if (`${url.origin}${url.pathname}` === INTERN_LIST_API_URL) {
      expect(init?.method).toBe("POST");
      const { category } = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { category: string };
      const feedIds = category === "intern:us:swe" ? ids.slice(0, 2) : ids.slice(1);
      const position = Number(url.searchParams.get("position"));
      const count = Number(url.searchParams.get("count"));
      return Response.json({ success: true, result: { total: feedIds.length, jobList: feedIds.slice(position, position + count).map(record) } });
    }
    throw new Error(`Unexpected request: ${url.toString()}`);
  });
  return { directory, settings, fetchMock };
}

describe("Intern List API in the scheduled crawl and history pipeline", () => {
  it.each([2, 3])("persists real roles from the full API with %i cached employer destinations", async (resolvedCount) => {
    const { settings, fetchMock } = fixture();
    const database = new InternshipDatabase(settings.databasePath);
    for (const id of ids.slice(0, resolvedCount)) database.recordJobrightDestination(`https://jobright.ai/jobs/info/${id}`, `https://careers.example.com/jobs/${id}`);
    database.close();
    const result = await runScout({ sources: [INTERN_LIST_SOURCE_URL], settings, filters: { categories: [], newOnly: false, minScore: 0 } });
    expect(result.crawl.sourceResults[0]).toMatchObject({
      jobsDiscovered: 3, inventoryCount: 3, trustedInventory: true, inventoryStatus: "trusted",
      potentialPostingsInspected: 3, pagesVisited: 5, retrievalMethod: "Intern List complete category API",
      directApplicationLinks: resolvedCount,
      coverageComplete: resolvedCount === 3, status: resolvedCount === 3 ? "success" : "partial",
    });
    expect(result.displayed).toHaveLength(3);
    expect(result.displayed.filter(({ applicationUrl }) => applicationUrl.startsWith("https://jobright.ai/"))).toHaveLength(3 - resolvedCount);
    expect(result.crawl.metrics?.browserNavigations).toBe(0);
    const read = new DatabaseSync(settings.databasePath, { readOnly: true });
    try {
      expect(read.prepare("SELECT jobs_discovered,inventory_count,trusted_inventory,pages_visited FROM source_run_results WHERE run_id=?").get(result.persisted.runId))
        .toMatchObject({ jobs_discovered: 3, inventory_count: 3, trusted_inventory: resolvedCount === 3 ? 1 : 0, pages_visited: 5 });
    } finally { read.close(); }
    const urls = fetchMock.mock.calls.map(([input]) => requestUrl(input));
    expect(urls.some((url) => /sitemap|swe-intern-list|minisites-jobs/u.test(url))).toBe(false);
  });

  it("retains public SSR records with incomplete coverage when the API fails", async () => {
    const { settings, fetchMock } = fixture();
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(requestUrl(input));
      if (`${url.origin}${url.pathname}` === INTERN_LIST_API_URL) return new Response("Unavailable", { status: 503 });
      if (url.hostname === "jobright.ai") {
        const category = url.pathname.includes("/us/") ? "intern:us:swe" : "intern:ca:swe";
        return new Response(`<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { initialActiveTab: category, initialTotal: 10, initialJobs: [{ id: ids[0], ...record(ids[0]!).properties }] } } })}</script>`);
      }
      if (url.pathname === "/") return new Response('<button data-job-path="/us/swe">Software</button><button data-job-path="/ca/swe">Canada</button>');
      if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
      return new Response('<div class="w-dyn-list"><div class="w-dyn-empty">Empty</div></div>');
    });
    const result = await new InternListAdapter(new HttpClient(settings, new Logger("error")), new Logger("error"), { maxDetailPages: 0 }).collect(INTERN_LIST_SOURCE_URL);
    expect(result.inventoryComplete).toBe(false);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.snapshots.flatMap(extractJobs)).toHaveLength(1);
  });
});
