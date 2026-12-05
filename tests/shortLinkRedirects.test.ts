import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL } from "../src/config/canadianInternshipListSource.js";
import { CANADIAN_TECH_REPOSITORY_URL } from "../src/config/canadianTechSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { InternshipCrawler } from "../src/crawler/crawler.js";
import * as listingDestinations from "../src/deduplication/destinations.js";
import { listingIdentityMatches } from "../src/deduplication/deduplicate.js";
import { Logger } from "../src/utils/logger.js";
import { normalizedJobUrl } from "../src/utils/url.js";
import { makeInternship } from "./helpers.js";

vi.mock("../src/utils/url.js", async (original) => ({
  ...await original<typeof import("../src/utils/url.js")>(),
  resolvePublicHostname: vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]),
}));

const { LISTING_DESTINATIONS_SCHEMA, isOpaqueApplicationRedirect, readListingDestinations, resolveOpaqueApplicationRedirect } = listingDestinations;
const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "short-link-redirects-"));
  directories.push(directory);
  return directory;
}

const breezy = "https://q-block-computing.breezy.hr/p/6d13d3d6cc7e-embedded-systems-developer-intern";

describe("go.vansh.nyc short links", () => {
  it("are opaque application redirects only for an https short code", () => {
    for (const url of ["https://go.vansh.nyc/1Bd", "https://go.vansh.nyc/1Bd?s=y", "https://GO.VANSH.NYC/1Bd/"]) {
      expect(isOpaqueApplicationRedirect(url)).toBe(true);
    }
    for (const url of ["http://go.vansh.nyc/1Bd", "https://go.vansh.nyc/", "https://go.vansh.nyc/a/b", "https://go.vansh.nyc.example.com/1Bd"]) {
      expect(isOpaqueApplicationRedirect(url)).toBe(false);
    }
  });

  it("caches the employer posting once for tagged and untagged copies", async () => {
    const path = join(temporaryDirectory(), "jobs.db");
    const database = new DatabaseSync(path);
    database.exec(LISTING_DESTINATIONS_SCHEMA);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: breezy } }));
    try {
      expect(await resolveOpaqueApplicationRedirect("https://go.vansh.nyc/1Bd?s=y", path, undefined, fetcher)).toBe(breezy);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: "HEAD", redirect: "manual" });
      expect(readListingDestinations(database).get(normalizedJobUrl("https://go.vansh.nyc/1Bd"))).toBe(breezy);
      expect(await resolveOpaqueApplicationRedirect("https://go.vansh.nyc/1Bd", path, undefined, fetcher)).toBe(breezy);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { database.close(); }
  });

  it("looks each link up once per crawl across lists and merges the result with the direct posting", async () => {
    const directory = temporaryDirectory();
    const table = (rows: string[]) => [
      "# Canadian Tech Internships 2027", "",
      "| Company | Role | Location | Apply | Posted |", "| --- | --- | --- | :---: | :---: |", ...rows, "",
    ].join("\n");
    const readmes = new Map([
      ["https://api.github.com/repos/Bobwillrule/Canadian-Internship-List", table([
        "| Q Block Computing | Embedded Systems Developer Intern | Ottawa, ON, Canada | [Apply](https://go.vansh.nyc/1Bd?s=y) | Oct 14, 2026 |",
        "| Northstar Labs | Software Engineering Intern | Toronto, ON, Canada | [Apply](https://go.vansh.nyc/dead?s=y) | Oct 14, 2026 |",
      ])],
      ["https://api.github.com/repos/negarprh/Canadian-Tech-Internships-2027", table([
        "| Q Block Computing | Embedded Systems Developer Intern | Ottawa, ON, Canada | [Apply](https://go.vansh.nyc/1Bd) | Oct 14, 2026 |",
        "| Northstar Labs | Software Engineering Intern | Toronto, ON, Canada | [Apply](https://go.vansh.nyc/dead) | Oct 14, 2026 |",
      ])],
    ]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const base = [...readmes.keys()].find((key) => url === key || url === `${key}/contents/README.md?ref=main`);
      if (!base) throw new Error(`Unexpected request: ${url}`);
      const body = url === base ? { default_branch: "main" }
        : { encoding: "base64", content: Buffer.from(readmes.get(base)!).toString("base64") };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const resolve = vi.spyOn(listingDestinations, "resolveOpaqueApplicationRedirect")
      .mockImplementation(async (url) => normalizedJobUrl(url) === "https://go.vansh.nyc/1Bd" ? breezy : url);
    const settings = resolveSettings({ outputDirectory: directory, databasePath: join(directory, "internships.db"),
      respectRobotsTxt: false, perHostDelayMs: 0, retryCount: 0, cacheTtlMs: 0 });

    const result = await new InternshipCrawler(settings, new Logger("error")).crawl([CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL, CANADIAN_TECH_REPOSITORY_URL]);

    expect(result.sourceResults.map(({ status, jobs }) => [status, jobs.length])).toEqual([["success", 2], ["success", 2]]);
    // One lookup per short link, although both lists publish both links.
    expect(resolve.mock.calls.map(([url]) => normalizedJobUrl(url)).toSorted())
      .toEqual(["https://go.vansh.nyc/1Bd", "https://go.vansh.nyc/dead"]);
    const qBlock = result.jobs.map(({ internship }) => internship).filter(({ company }) => company === "Q Block Computing");
    expect(qBlock).toHaveLength(1);
    expect(qBlock[0]?.applicationUrl).toBe(breezy);
    // A failed lookup keeps the short link for the Apply button.
    expect(result.jobs.find(({ internship }) => internship.company === "Northstar Labs")?.internship.applicationUrl)
      .toMatch(/^https:\/\/go\.vansh\.nyc\/dead/);
    const direct = makeInternship({ id: "q-block-direct", jobId: null, company: "Q Block Computing", title: "Embedded Systems Developer Intern",
      applicationUrl: breezy, postingUrl: breezy, internshipTerm: null, internshipYear: null });
    expect(listingIdentityMatches(qBlock[0]!, direct)).toBe(true);
  });
});
