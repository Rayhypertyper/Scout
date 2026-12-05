import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LISTING_DESTINATIONS_SCHEMA, isOpaqueApplicationRedirect, readListingDestinations, resolveOpaqueApplicationRedirect, saveListingDestination } from "../src/deduplication/destinations.js";
import { isAggregatorUrl, isZapplyApplicationUrl, normalizedJobUrl } from "../src/utils/url.js";
import { promoteStoredZapplyDestinations } from "../src/zapplyResolver.js";
import { InternshipDatabase } from "../src/database/db.js";
import { QualificationDetailsSchema } from "../src/domain/schemas.js";
import { makeInternship } from "./helpers.js";

vi.mock("../src/utils/url.js", async (original) => ({
  ...await original<typeof import("../src/utils/url.js")>(),
  resolvePublicHostname: vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]),
}));

const directories: string[] = [];
afterEach(() => { directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })); });
const source = "https://zapply.jobs/l/d/workday-autodesk-ext-26WD100523?s=gh-canada-internships-2027";
const destination = "https://autodesk.wd1.myworkdayjobs.com/Ext/job/Montreal/Intern_26WD100523-2";
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "zapply-redirects-"));
  directories.push(directory);
  const path = join(directory, "jobs.db");
  const database = new DatabaseSync(path);
  database.exec(LISTING_DESTINATIONS_SCHEMA);
  return { database, path };
}

describe("Zapply employer destinations", () => {
  it("recognizes both domains and shares exact identities across referring repositories", () => {
    for (const url of [source, source.replace(".jobs/", ".com/"), source.replace("zapply.jobs", "www.zapply.jobs")]) {
      expect(isAggregatorUrl(url)).toBe(true);
      expect(isOpaqueApplicationRedirect(url)).toBe(true);
      expect(isZapplyApplicationUrl(url)).toBe(true);
    }
    expect(normalizedJobUrl(source)).toBe(normalizedJobUrl(source.replace("gh-canada-internships", "gh-internships")));
    expect(normalizedJobUrl(source.replace("26WD100523", "26WD100524"))).not.toBe(normalizedJobUrl(source));
    expect(isAggregatorUrl("https://zapply.jobs.example.com/l/d/job")).toBe(false);
    expect(isOpaqueApplicationRedirect("https://zapply.jobs/jobs")).toBe(false);
  });

  it("handles relative slash redirects, caches the exact employer URL, and never requests the employer page", async () => {
    const { database, path } = setup();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 308,
      headers: { location: "/l/d/workday-autodesk-ext-26WD100523/?s=gh-canada-internships-2027" } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: destination } }));
    try {
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, fetcher)).toBe(destination);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect((fetcher.mock.calls[1]![0] as URL).href).toContain("26WD100523/?s=");
      expect(fetcher.mock.calls.every(([, options]) => options?.method === "HEAD" && options.redirect === "manual")).toBe(true);
      expect(readListingDestinations(database).get(normalizedJobUrl(source))).toBe(destination);
      expect(await resolveOpaqueApplicationRedirect(source.replace("gh-canada-internships", "gh-internships"), path, undefined, fetcher)).toBe(destination);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally { database.close(); }
  });

  it.each(["/jobs", "https://zapply.com/jobs", "https://jobright.ai/jobs/info/123", "https://github.com/jobs", "http://127.0.0.1/admin", "https://employer.example/"])("rejects fallback or unsafe destination %s", async (location) => {
    const { database, path } = setup();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location } }));
    try {
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, fetcher)).toBe(source);
      expect(readListingDestinations(database).size).toBe(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { database.close(); }
  });

  it("retains unresolved links on transport failure and stops redirect loops", async () => {
    const { database, path } = setup();
    try {
      const failure = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, failure)).toBe(source);
      const loop = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: source } }));
      expect(await resolveOpaqueApplicationRedirect(source, path, undefined, loop)).toBe(source);
      expect(loop).toHaveBeenCalledTimes(1);
      expect(readListingDestinations(database).size).toBe(0);
      const controller = new AbortController();
      controller.abort(new Error("cancelled"));
      await expect(resolveOpaqueApplicationRedirect(source, path, controller.signal, failure)).rejects.toThrow("cancelled");
    } finally { database.close(); }
  });

  it("repairs stored, nested and account application URLs while preserving history and old aliases", () => {
    const { database, path } = setup();
    database.close();
    new InternshipDatabase(path).close();
    const db = new DatabaseSync(path);
    const now = new Date().toISOString();
    const job = makeInternship({ applicationUrl: source, postingUrl: source,
      qualificationDetails: QualificationDetailsSchema.parse({ applicationUrl: source }) });
    db.prepare(`INSERT INTO crawl_runs (id, started_at, status, options_json) VALUES (1, ?, 'COMPLETED', '{}')`).run(now);
    db.prepare(`INSERT INTO internships (id, company, normalized_company, title, normalized_title, location_key,
      application_url, posting_url, payload_json, content_hash, lifecycle_status, availability_status,
      first_seen_at, last_seen_at, last_verified_at, last_seen_run_id, status_run_id)
      VALUES (?, ?, 'northstar', ?, 'intern', 'toronto', ?, ?, ?, 'old', 'NEW', 'open', ?, ?, ?, 1, 1)`)
      .run(job.id, job.company, job.title, source, source, JSON.stringify(job), now, now, now);
    db.prepare(`INSERT INTO user_listing_actions (user_id, listing_key, listing_type, listing_id, action, company, normalized_company,
      title, application_url, posting_url, created_at) VALUES ('account', 'internship:job-1', 'internship', ?, 'applied', ?, 'northstar', ?, ?, ?, ?)`)
      .run(job.id, job.company, job.title, source, source, now);
    db.prepare(`INSERT INTO user_listing_action_identities (user_id, listing_key, identity_key) VALUES ('account', 'internship:job-1', ?)`)
      .run(`url:${normalizedJobUrl(source)}`);
    try {
      saveListingDestination(db, source, destination);
      expect(promoteStoredZapplyDestinations(db)).toEqual({ listings: 1, actions: 1 });
      const row = db.prepare("SELECT * FROM internships").get()!;
      expect(row).toMatchObject({ id: job.id, application_url: destination, posting_url: destination, availability_status: "open", first_seen_at: now });
      expect(JSON.parse(String(row.payload_json))).toMatchObject({ applicationUrl: destination, postingUrl: destination,
        qualificationDetails: { applicationUrl: destination } });
      expect(db.prepare("SELECT * FROM user_listing_actions").get()).toMatchObject({ user_id: "account", action: "applied", application_url: destination, created_at: now });
      expect(db.prepare("SELECT identity_key FROM user_listing_action_identities").all().map((row) => row.identity_key))
        .toEqual(expect.arrayContaining([`url:${normalizedJobUrl(source)}`, `url:${destination}`]));
      expect(promoteStoredZapplyDestinations(db)).toEqual({ listings: 0, actions: 0 });
    } finally { db.close(); }
  });
});
