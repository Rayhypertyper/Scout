import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InternshipDatabase } from "../src/database/db.js";
import { compileListingActionMatcher, readListingActionIdentities, readListingActionMatcherCooperatively, readPersistedListingActionIdentities } from "../src/database/actions.js";
import { resolveSettings } from "../src/config/settings.js";
import { deduplicateJobs, listingIdentityMatches } from "../src/deduplication/deduplicate.js";
import { LISTING_DESTINATION_CACHE_MS, LISTING_DUPLICATE_WINDOW_MS, isRecentListing } from "../src/deduplication/window.js";
import { readListingDestinations, resolveOpaqueApplicationRedirect, saveListingDestination } from "../src/deduplication/destinations.js";
import type { CrawlResult, ScoutRunOptions } from "../src/domain/types.js";
import { analyzed, makeInternship } from "./helpers.js";

vi.mock("../src/utils/url.js", async (original) => ({
  ...await original<typeof import("../src/utils/url.js")>(),
  resolvePublicHostname: vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]),
}));
const directories: string[] = [];
afterEach(() => { vi.useRealTimers(); directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })); });
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "posting-window-")); directories.push(directory);
  const settings = resolveSettings({ databasePath: join(directory, "jobs.db"), outputDirectory: directory });
  const options: ScoutRunOptions = { sources: ["https://example.com/careers"], settings, filters: { categories: [], newOnly: false, minScore: 0 } };
  const store = new InternshipDatabase(settings.databasePath);
  const db = new DatabaseSync(settings.databasePath);
  const persist = (job: ReturnType<typeof makeInternship>) => {
    const jobs = [analyzed(job)];
    const source = { sourceUrl: options.sources[0]!, durationMs: 1, pagesVisited: 1, potentialPostingsInspected: 1, jobs, failures: [], closedPages: [], completed: true, coverageComplete: false };
    const result: CrawlResult = { sourcesRequested: 1, sourcesCompleted: 1, sourcesSuccessful: 1, sourcesPartiallyCompleted: 0, sourcesFailed: 0, pagesVisited: 1, potentialPostingsInspected: 1, jobs, failures: [], closedPages: [], completedSourceUrls: options.sources, sourceResults: [source] };
    return store.persistRun(store.startRun(options), result, 2);
  };
  return { store, db, persist, path: settings.databasePath };
}

describe("hiring-cycle posting identity", () => {
  it("expires at exactly 90 days and rejects missing dates", () => {
    const now = Date.parse("2026-10-15T12:00:00Z");
    expect(LISTING_DUPLICATE_WINDOW_MS).toBe(90 * 86_400_000);
    expect(isRecentListing(new Date(now - LISTING_DUPLICATE_WINDOW_MS + 1).toISOString(), now)).toBe(true);
    expect(isRecentListing(new Date(now - LISTING_DUPLICATE_WINDOW_MS).toISOString(), now)).toBe(false);
    expect(isRecentListing(undefined, now)).toBe(false);
  });

  it("keeps seven repeated iCIMS observations as one posting across runs and URL variants", () => {
    const { store, db, persist } = setup();
    try {
      const url = "https://careers-kinaxis.icims.com/jobs/35343/intern-developer%2c-ai-solutions/job";
      const now = new Date().toISOString();
      const first = makeInternship({ company: "Kinaxis", jobId: null, title: "Intern Developer, AI Solutions", applicationUrl: url, postingUrl: url, discoveredAt: now, lastVerifiedAt: now });
      expect(listingIdentityMatches(first, first)).toBe(true);
      for (let index = 0; index < 7; index += 1) {
        const copyUrl = index % 2 === 0 ? url : "https://careers-kinaxis.icims.com/jobs/35343/job";
        persist({ ...first, id: `icims-copy-${index}`, applicationUrl: copyUrl, postingUrl: copyUrl });
      }
      expect(db.prepare("SELECT COUNT(*) n FROM internships").get()?.n).toBe(1);
      expect(store.classifyListing(first.sourceUrl, { canonicalUrl: url }).record?.internshipId).toBe("icims-copy-0");
      const distinct = { ...first, applicationUrl: url.replace("35343", "35344"), postingUrl: url.replace("35343", "35344") };
      const otherEmployer = { ...first, applicationUrl: url.replace("careers-kinaxis", "careers-other"), postingUrl: url.replace("careers-kinaxis", "careers-other") };
      expect(listingIdentityMatches(first, distinct)).toBe(false);
      expect(listingIdentityMatches(first, otherEmployer)).toBe(false);
      expect(deduplicateJobs([analyzed(first), analyzed({ ...first, id: "copy" }), analyzed(distinct), analyzed(otherEmployer)])).toHaveLength(3);
    } finally { db.close(); store.close(); }
  });

  it.each([89, 90, 91])("uses a literal 90-day cutoff when a URL is rediscovered after %i days", (days) => {
    const { store, db, persist } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.parse("2026-10-20T12:00:00Z");
    vi.setSystemTime(now);
    try {
      const oldDate = new Date(now - days * 86_400_000).toISOString();
      const old = makeInternship({ discoveredAt: oldDate, lastVerifiedAt: oldDate });
      persist(old);
      store.recordListingAction("internship", old.id, "applied", old.company, old.title);
      db.prepare("UPDATE listing_actions SET created_at = ?").run(oldDate);
      const fresh = { ...old, discoveredAt: new Date(now).toISOString(), lastVerifiedAt: new Date(now).toISOString() };
      expect(compileListingActionMatcher(readListingActionIdentities(db)).matches(fresh)).toBe(days < 90);
      persist(fresh);
      expect(db.prepare("SELECT COUNT(*) n FROM internships").get()?.n).toBe(days < 90 ? 1 : 2);
      expect(store.getListingActions()).toHaveLength(1);
    } finally { db.close(); store.close(); }
  });

  it("refreshes legacy iCIMS identity indexes and preserves decisions when the display slug changes", () => {
    const { store, db, persist, path } = setup();
    try {
      const date = new Date().toISOString();
      const url = "https://careers-kinaxis.icims.com/jobs/35343/intern-developer%2c-ai-solutions/job";
      const first = makeInternship({ company: "Kinaxis", applicationUrl: url, postingUrl: url, discoveredAt: date, lastVerifiedAt: date });
      persist(first);
      store.recordListingAction("internship", first.id, "applied", first.company, first.title);
      db.prepare("UPDATE internships SET provider_identity = 'provider-job:icims|legacy-source-id'").run();
      const reopened = new InternshipDatabase(path);
      reopened.close();
      expect(db.prepare("SELECT provider_identity FROM internships").get()?.provider_identity).toBe("icims-job:careers-kinaxis.icims.com|35343");
      const copyUrl = "https://careers-kinaxis.icims.com/jobs/35343/job";
      const copy = { ...first, id: "later-copy", applicationUrl: copyUrl, postingUrl: copyUrl };
      persist(copy);
      expect(db.prepare("SELECT COUNT(*) n FROM internships").get()?.n).toBe(1);
      const matcher = compileListingActionMatcher(readListingActionIdentities(db));
      expect(matcher.matches(copy)).toBe(true);
      expect(matcher.matches({ ...copy, applicationUrl: copyUrl.replace("careers-kinaxis", "careers-other"), postingUrl: copyUrl.replace("careers-kinaxis", "careers-other") })).toBe(false);
      expect(store.getListingActions()).toHaveLength(1);
    } finally { db.close(); store.close(); }
  });

  it("keeps different postings for the same company and title", () => {
    const first = makeInternship();
    const other = makeInternship({ applicationUrl: first.applicationUrl.replace("100", "101"), postingUrl: first.postingUrl.replace("100", "101") });
    expect(listingIdentityMatches(first, other)).toBe(false);
    expect(listingIdentityMatches({ company: "Acme", title: "Intern", location: "Toronto" }, { company: "Acme", title: "Intern", location: "Toronto" })).toBe(false);
    expect(deduplicateJobs([analyzed(first), analyzed(other)])).toHaveLength(2);
    const slugA = { ...first, jobId: null, applicationUrl: "https://careers.example.com/toronto/jobs/software-intern-2027", postingUrl: "https://careers.example.com/toronto/jobs/software-intern-2027" };
    const slugB = { ...slugA, applicationUrl: slugA.applicationUrl.replace("toronto", "ottawa"), postingUrl: slugA.postingUrl.replace("toronto", "ottawa") };
    expect(listingIdentityMatches(slugA, slugB)).toBe(false);
    expect(deduplicateJobs([analyzed(slugA), analyzed(slugB)])).toHaveLength(2);
  });

  it("keeps old observations out of batch merging and creates a new occurrence when a URL is reused", () => {
    const { store, db, persist } = setup();
    try {
      const oldDate = new Date(Date.now() - LISTING_DUPLICATE_WINDOW_MS - 60_000).toISOString();
      const freshDate = new Date().toISOString();
      const old = makeInternship({ discoveredAt: oldDate, lastVerifiedAt: oldDate });
      const fresh = makeInternship({ discoveredAt: freshDate, lastVerifiedAt: freshDate });
      persist(old);
      expect(store.classifyListing(old.sourceUrl, { canonicalUrl: old.postingUrl })).toMatchObject({ disposition: "new", record: null });
      persist(fresh);
      const rows = db.prepare("SELECT id, first_seen_at FROM internships ORDER BY first_seen_at").all();
      expect(rows).toHaveLength(2);
      expect(rows[0]?.id).toBe(old.id);
      expect(rows[1]?.id).not.toBe(old.id);
      expect(rows[1]?.first_seen_at).toBe(fresh.discoveredAt);
      persist({ ...fresh, lastVerifiedAt: new Date(Date.now() + 60_000).toISOString() });
      expect(db.prepare("SELECT COUNT(*) AS n FROM internships").get()?.n).toBe(2);
      expect(deduplicateJobs([analyzed(old), analyzed(fresh)])).toHaveLength(2);
    } finally { db.close(); store.close(); }
  });

  it.each(["applied", "cant_fit"] as const)("expires %s aliases but preserves the saved history", async (action) => {
    const { store, db, persist } = setup();
    try {
      const job = makeInternship({ discoveredAt: new Date().toISOString(), lastVerifiedAt: new Date().toISOString() });
      persist(job); store.recordListingAction("internship", job.id, action, job.company, job.title);
      const cutoff = new Date(Date.now() - LISTING_DUPLICATE_WINDOW_MS);
      db.prepare("UPDATE listing_actions SET created_at = ?").run(new Date(cutoff.getTime() + 60_000).toISOString());
      expect(compileListingActionMatcher(readListingActionIdentities(db)).matches(job)).toBe(true);
      expect((await readListingActionMatcherCooperatively(db, 1)).matches(job)).toBe(true);
      db.prepare("UPDATE listing_actions SET created_at = ?").run(cutoff.toISOString());
      expect(readPersistedListingActionIdentities(db)).toHaveLength(0);
      expect(compileListingActionMatcher(readListingActionIdentities(db)).matches(job)).toBe(false);
      expect((await readListingActionMatcherCooperatively(db, 1)).matches(job)).toBe(false);
      expect(store.getListingActions()).toHaveLength(1);
    } finally { db.close(); store.close(); }
  });

  it("resolves rotating Grind links, caches only fourteen days, and never follows the employer link", async () => {
    const { store, db, path } = setup();
    const source = "https://grind.fyi/j?t=first-public-token";
    const destination = "https://jobs.ashbyhq.com/Solink/c973029a-83fa-449e-b4a9-0a1514165430/application";
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { location: destination } }));
    try {
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, fetcher)).toBe(destination);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "HEAD", redirect: "manual" });
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, fetcher)).toBe(destination.toLowerCase().replace("/application", ""));
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(readListingDestinations(db, Date.now() + LISTING_DESTINATION_CACHE_MS + 1).size).toBe(0);
      db.prepare("UPDATE listing_destinations SET resolved_at = ?").run(new Date(Date.now() - LISTING_DESTINATION_CACHE_MS).toISOString());
      await resolveOpaqueApplicationRedirect(source, path, undefined, fetcher);
      expect(fetcher).toHaveBeenCalledTimes(2);
      const unsafe = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } }));
      expect(await resolveOpaqueApplicationRedirect("https://grind.fyi/j?t=other", path, undefined, unsafe)).toBe("https://grind.fyi/j?t=other");
    } finally { db.close(); store.close(); }
  });

  it("matches recent decisions in either redirect direction and consolidates legacy copies on recrawl", async () => {
    const { store, db, persist } = setup();
    try {
      const source = "https://grind.fyi/j?t=procogia-copy";
      const destination = "https://procogia.com/about-us/careers?gh_jid=5448664008";
      const now = new Date().toISOString();
      const wrapper = makeInternship({ id: "wrapper", company: "ProCogia", jobId: "grind:old", applicationUrl: source, postingUrl: source, discoveredAt: now, lastVerifiedAt: now });
      const direct = makeInternship({ ...wrapper, id: "direct", applicationUrl: destination, postingUrl: destination, jobId: "5448664008" });
      persist(wrapper); persist(direct);
      store.recordListingAction("internship", wrapper.id, "cant_fit", wrapper.company, wrapper.title);
      saveListingDestination(db, source, destination);
      expect(compileListingActionMatcher(readListingActionIdentities(db)).matches(direct)).toBe(true);
      expect((await readListingActionMatcherCooperatively(db, 1)).matches(direct)).toBe(true);
      persist(direct);
      expect(db.prepare("SELECT COUNT(*) AS n FROM internships").get()?.n).toBe(1);
    } finally { db.close(); store.close(); }
  });
});
