import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { load, type CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { describe, expect, it } from "vitest";

const listingUrl = "https://modernatx.wd1.myworkdayjobs.com/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944";
const applicationUrl = "https://modernatx.wd1.myworkdayjobs.com/en-US/M_tx/job/Laval---Canada/Intern--Quality-Assurance_R19944/apply/applyManually";
const fixture = readFileSync(resolve("tests/fixtures/browserHelperWorkday/synthetic-moderna-listing.html"), "utf8");

// This read-only DOM shim tests the shipped extractor and real selectors without
// launching another browser. It does not verify native MV3 or Workday interaction.
class FixtureElement {
  constructor(private readonly $: CheerioAPI, private readonly node: AnyNode) {}

  get innerText(): string { return this.$(this.node).text(); }
  get textContent(): string { return this.innerText; }
  getAttribute(name: string): string | null { return this.$(this.node).attr(name) ?? null; }
  getClientRects(): unknown[] { return [{}]; }
  querySelectorAll(selector: string): FixtureElement[] {
    return this.$(this.node).find(selector).toArray().map((node) => new FixtureElement(this.$, node));
  }
  querySelector(selector: string): FixtureElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): FixtureElement | null {
    const node = this.$(this.node).closest(selector)[0];
    return node ? new FixtureElement(this.$, node) : null;
  }
}

interface PostingResult {
  available: boolean;
  jobDescription?: string;
  jobCountryEvidence?: string[];
  applicationCountry?: string;
}

function helperFor(html: string, href = listingUrl) {
  const $ = load(html);
  const document = {
    querySelectorAll: (selector: string) => $(selector).toArray().map((node) => new FixtureElement($, node)),
    querySelector: (selector: string) => {
      const node = $(selector)[0];
      return node ? new FixtureElement($, node) : null;
    },
  };
  const context: {
    URL: typeof URL;
    location: URL;
    document: typeof document;
    Element: typeof FixtureElement;
    getComputedStyle: () => { display: string; visibility: string };
    ScoutAnswerContract?: { workdayJobKey(url: string): string; workdayPublicListingUrl(url: string, key: string): string };
    ScoutFormHelper?: { readWorkdayJobDescription(key: string): PostingResult };
  } = {
    URL, location: new URL(href), document, Element: FixtureElement,
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  runInNewContext(readFileSync(resolve("extension/answer-contract.js"), "utf8"), context);
  runInNewContext(readFileSync(resolve("extension/ats.js"), "utf8"), context);
  return {
    read: () => context.ScoutFormHelper!.readWorkdayJobDescription(context.ScoutAnswerContract!.workdayJobKey(href)),
    contract: context.ScoutAnswerContract!,
  };
}

describe("Moderna public Workday posting context", () => {
  it("uses only this posting's locations and excludes Similar Jobs from country and drafting context", () => {
    const result = helperFor(fixture).read();
    expect(result.available).toBe(true);
    expect(result.applicationCountry).toBe("Canada");
    expect(result.jobCountryEvidence).toEqual(["locations Laval - Canada Quality"]);
    expect(result.jobDescription).not.toContain("2 Locations");
    expect(result.jobDescription).not.toContain("Madrid");
  });

  it("keeps country unknown when only a similar job exposes a country", () => {
    const $ = load(fixture);
    $('[data-automation-id="job-posting-details"] [data-automation-id="locations"]').remove();
    $('[data-automation-id="similarJobsCard"] dd').text("Madrid - Spain");
    const result = helperFor($.html()).read();
    expect(result.applicationCountry).toBe("");
    expect(result.jobCountryEvidence).toEqual([]);
    expect(result.jobDescription).not.toContain("Spain");
  });

  it("excludes similar-job cards when a tenant does not expose a posting-details wrapper", () => {
    const $ = load(fixture);
    $('[data-automation-id="job-posting-details"]').removeAttr("data-automation-id");
    $('[data-automation-id="similarJobsCard"] dd').text("Seattle - United States");
    const result = helperFor($.html()).read();
    expect(result.applicationCountry).toBe("Canada");
    expect(result.jobCountryEvidence).toEqual(["locations Laval - Canada Quality"]);
    expect(result.jobDescription).not.toContain("United States");
  });

  it("keeps the same job identity when Workday adds the en-US locale and rejects application pages as description sources", () => {
    const { contract } = helperFor(fixture);
    const key = contract.workdayJobKey(listingUrl);
    expect(contract.workdayJobKey(applicationUrl)).toBe(key);
    expect(contract.workdayPublicListingUrl(applicationUrl, key)).toBe(applicationUrl.replace("/apply/applyManually", ""));
    expect(helperFor(fixture, applicationUrl).read().available).toBe(false);
  });
});
