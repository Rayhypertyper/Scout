import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { basicListingActionIdentities, compileListingActionMatcher, ensureListingActionSchema, internshipListingActionIdentities, readListingActionIdentities, readListingActionMatcherCooperatively, replaceListingActionIdentities } from "../src/database/actions.js";
import { listingCopiesMatch, listingIdentityMatches, ListingIdentityCache, ListingIdentityIndex } from "../src/deduplication/deduplicate.js";
import { LISTING_DUPLICATE_WINDOW_MS } from "../src/deduplication/window.js";
import { parseLocation } from "../src/parsing/locations.js";
import { makeInternship } from "./helpers.js";

const directories: string[] = [];
afterEach(() => { vi.useRealTimers(); directories.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })); });

function role(company: string, title: string, url: string, location = "Toronto, ON, Canada") {
  return makeInternship({ company, title, applicationUrl: url, postingUrl: url, jobId: null,
    location: [location], normalizedLocations: [parseLocation(location)], internshipTerm: null, internshipYear: null });
}

describe("source reposts across a hiring cycle", () => {
  const steel = role("Steel", "Software Engineer Intern", "https://jobs.ashbyhq.com/steel/5fbdbebf-ddb2-4264-a941-3ab6d475208c/application");
  const steelCopy = role("Steel", "Software Engineer Intern (Summer 2027)", "https://csjobs.ca/jobs/631158/software-engineer-intern-summer-2027-at-steel", "Toronto, CA");
  const cibc = role("CIBC", "Advanced Analytics and AI Co-op", "https://cibc.wd3.myworkdayjobs.com/campus/job/Toronto-ON/Advanced-Analytics-and-AI-Co-op_2621440");
  const cibcCopy = role("CIBC", cibc.title, "https://csjobs.ca/jobs/632461/advanced-analytics-and-ai-co-op-at-cibc");
  const tower = role("Tower Research Capital", "Machine Learning Intern", "https://zapply.jobs/l/d/greenhouse-towerresearchcapital-7077280?s=gh-canada-internships-2027", "Montreal");

  it("groups Steel's dated/undated copies without deleting unresolved posting evidence", () => {
    expect(listingCopiesMatch(steel, steelCopy)).toBe(true);
    expect(listingIdentityMatches(steel, steelCopy)).toBe(false);
    const index = new ListingIdentityIndex<string>(new ListingIdentityCache(), true);
    index.add("steel", steel);
    expect(index.find(steelCopy)).toBe("steel");
    expect(index.find({ ...steelCopy, applicationUrl: steelCopy.applicationUrl.replace("631158", "999999") })).toBe("steel");
  });

  it("recognizes rotating CSJobs IDs and Tower's English/French company names", () => {
    expect(listingCopiesMatch(cibc, cibcCopy)).toBe(true);
    const matcher = compileListingActionMatcher(internshipListingActionIdentities(tower)
      .map((identity) => ({ listingKey: "internship:tower", ...identity })));
    for (const copy of [
      role("Tower Research", tower.title, "https://tower-research.com/open-positions?gh_jid=7077280", "Montreal, QC"),
      role("Capital de Recherche Tower", tower.title, "https://csjobs.ca/jobs/622126/machine-learning-intern-at-capital-de-recherche-tower", "Montréal, Canada"),
      role("Tower Research Capital", tower.title, "https://www.tower-research.ca/postes-vacants?gh_jid=8286965", "Montréal, Canada"),
    ]) expect(matcher.matches(copy)).toBe(true);
  });

  it("preserves different employer requisitions, cities, teams, and explicit hiring cycles", () => {
    const otherRequisition = { ...cibc, applicationUrl: cibc.applicationUrl.replace("2621440", "2629999"), postingUrl: cibc.postingUrl.replace("2621440", "2629999") };
    expect(listingCopiesMatch(cibc, otherRequisition)).toBe(false);
    for (const copy of [
      { ...steelCopy, internshipYear: "2028" },
      { ...steelCopy, title: "Software Engineer Intern (Winter 2027)" },
      { ...steelCopy, title: "Software Engineer Intern, Infrastructure (Summer 2027)" },
      { ...steelCopy, title: "Software Engineer (Summer 2027)" },
      { ...steelCopy, location: ["Vancouver, BC, Canada"], normalizedLocations: [] },
      { ...steelCopy, location: ["Canada"], normalizedLocations: [] },
      { ...steelCopy, company: "Other Steel" },
    ]) expect(listingCopiesMatch({ ...steel, internshipTerm: "Summer", internshipYear: "2027" }, copy)).toBe(false);
  });

  it.each(["applied", "cant_fit"] as const)("remembers an orphaned %s decision for months and retains its history on expiry", async (action) => {
    const directory = mkdtempSync(join(tmpdir(), "repost-history-")); directories.push(directory);
    const db = new DatabaseSync(join(directory, "jobs.db"));
    // No internship payload survives: only the saved action and its snapshot.
    db.exec("CREATE TABLE internships (id TEXT PRIMARY KEY, payload_json TEXT)");
    ensureListingActionSchema(db);
    const now = Date.now();
    db.prepare(`INSERT INTO user_listing_actions (user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, application_url, posting_url, location, created_at)
      VALUES ('owner', 'internship:old-cibc', 'internship', 'old-cibc', ?, ?, 'cibc', ?, ?, ?, 'Toronto, ON', ?)`)
      .run(action, cibc.company, cibc.title, cibc.applicationUrl, cibc.postingUrl, new Date(now).toISOString());
    replaceListingActionIdentities(db, "internship:old-cibc", "internship", "old-cibc", cibc.company, cibc.title,
      { ...cibc, internshipTerm: "Summer", internshipYear: "2027" }, {}, "owner");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const days of [31, 60, 89]) {
        vi.setSystemTime(now + days * 86_400_000);
        const matcher = compileListingActionMatcher(readListingActionIdentities(db, "owner"));
        expect(matcher.matches(cibcCopy)).toBe(true);
        expect((await readListingActionMatcherCooperatively(db, 1, "owner")).matches(cibcCopy)).toBe(true);
        expect(matcher.matches({ ...cibcCopy, repostedAt: new Date(now + 7 * 86_400_000).toISOString() })).toBe(true);
        const repost = { ...cibcCopy, repostedAt: new Date().toISOString() };
        expect(matcher.matches(repost)).toBe(action === "cant_fit");
        expect((await readListingActionMatcherCooperatively(db, 1, "owner")).matches(repost)).toBe(action === "cant_fit");
        expect(compileListingActionMatcher(readListingActionIdentities(db, "another-user")).matches(cibcCopy)).toBe(false);
        expect(matcher.matches({ ...cibcCopy, internshipYear: "2028" })).toBe(false);
        expect(matcher.matches({ ...cibc, internshipTerm: "Winter", internshipYear: "2028" })).toBe(false);
      }
      vi.setSystemTime(now + LISTING_DUPLICATE_WINDOW_MS);
      expect(compileListingActionMatcher(readListingActionIdentities(db, "owner")).matches(cibcCopy)).toBe(false);
      expect(db.prepare("SELECT count(*) n FROM user_listing_actions").get()?.n).toBe(1);
    } finally { db.close(); }
  });

  it("uses durable URL/location context when no original listing or identity rows exist", () => {
    const identities = basicListingActionIdentities("internship", "removed", cibc.company, cibc.title, {
      applicationUrl: cibc.applicationUrl, postingUrl: cibc.postingUrl, location: "Toronto, ON",
    }).map((identity) => ({ listingKey: "internship:removed", ...identity }));
    expect(compileListingActionMatcher(identities).matches(cibcCopy)).toBe(true);
  });
});
