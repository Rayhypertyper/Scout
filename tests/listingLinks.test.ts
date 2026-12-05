import { describe, expect, it } from "vitest";
import { applicationLink, isJobBoardUrl, safeUrl } from "../public/app/link-url.js";
import { SOURCES } from "../src/config/sources.js";
import { isJobBoardUrl as isStoredJobBoardUrl } from "../src/utils/url.js";
import { findEmployerApplyUrl } from "../src/extractors/helpers.js";

describe("listing and snapshot links", () => {
  it("disables stale Zapply links until an employer URL is available", () => {
    for (const url of ["https://zapply.jobs/l/d/job?s=gh-internships", "https://www.zapply.com/l/d/job", "https://zapply.jobs/jobs"]) {
      expect(safeUrl(url)).toBe("#");
    }
    expect(safeUrl("https://jobs.ashbyhq.com/acme/job")).toBe("https://jobs.ashbyhq.com/acme/job");
    expect(safeUrl("https://github.com/zapplyjobs/Internships-2027")).toBe("https://github.com/zapplyjobs/Internships-2027");
  });

  it("retains protocol validation and matches only the actual Zapply domains", () => {
    for (const value of [undefined, "invalid", "javascript:alert(1)", "data:text/html,hi"]) expect(safeUrl(value)).toBe("#");
    expect(safeUrl("https://zapply.jobs.example.com/job")).toBe("https://zapply.jobs.example.com/job");
  });
});

const role = { company: "Acme & Sons", title: "Software Engineer Intern (C++ / AI)" };
const employer = "https://jobs.ashbyhq.com/acme/requisition/application";

describe("Apply destinations across the entire source catalog", () => {
  it.each(SOURCES)("searches company and title only when %s is the furthest destination", (sourceUrl) => {
    expect(isJobBoardUrl(sourceUrl)).toBe(true);
    expect(isStoredJobBoardUrl(sourceUrl)).toBe(true);
    const link = applicationLink({ ...role, sourceUrl, applicationUrl: sourceUrl, postingUrl: sourceUrl });
    const url = new URL(link.url);
    expect(link.isSearch).toBe(true);
    expect(`${url.origin}${url.pathname}`).toBe("https://www.google.com/search");
    expect([...url.searchParams]).toEqual([["q", `${role.company} ${role.title}`]]);
  });

  it.each(SOURCES)("keeps a recovered employer application from %s", (sourceUrl) => {
    expect(applicationLink({ ...role, sourceUrl, applicationUrl: employer, postingUrl: sourceUrl }))
      .toEqual({ url: employer, isSearch: false });
    expect(applicationLink({ ...role, sourceUrl, applicationUrl: sourceUrl, postingUrl: employer }))
      .toEqual({ url: employer, isSearch: false });
    expect(applicationLink({ ...role, sourceUrl, applicationUrl: sourceUrl, postingUrl: sourceUrl,
      qualificationDetails: { applicationUrl: employer } }))
      .toEqual({ url: employer, isSearch: false });
  });

  it.each([
    "https://internship-radar-2027.yuxhuang.com/jobs/123",
    "https://jobright.ai/jobs/info/123", "https://zapply.jobs/l/d/123", "https://www.zapply.com/l/d/123",
    "https://www.grind.fyi/j?t=opaque", "https://raw.githubusercontent.com/acme/internships/main/README.md",
    "https://simplify.jobs/p/123/Software-Intern", "https://hiringcafe.com/job/123",
    "https://wellfound.com/jobs/123", "https://api.github.com/repos/acme/internships",
    "https://applyguy.ai/jobs?job=123",
  ])("also covers legacy snapshots and intermediate boards: %s", (applicationUrl) => {
    expect(applicationLink({ ...role, applicationUrl }).isSearch).toBe(true);
  });

  it("recovers missing application links from source provenance without inventing a role", () => {
    expect(applicationLink({ ...role, sources: [SOURCES[0]] }).isSearch).toBe(true);
    expect(applicationLink({ ...role, applicationUrl: "javascript:alert(1)", postingUrl: employer }))
      .toEqual({ url: employer, isSearch: false });
    for (const input of [{}, { company: "Acme" }, { title: "Intern" }]) {
      expect(applicationLink({ ...input, applicationUrl: SOURCES[0] })).toEqual({ url: "#", isSearch: false });
    }
    expect(applicationLink({ ...role, applicationUrl: "javascript:alert(1)" })).toEqual({ url: "#", isSearch: false });
    expect(applicationLink({ ...role, applicationUrl: "https://careers.example.com/jobs/123" }).isSearch).toBe(false);
  });

  it("matches complete hostnames and leaves employer domains intact", () => {
    for (const value of ["https://csjobs.ca.example.com/jobs/1", "https://notgrind.fyi/jobs/1",
      "https://earlycareerradar.com.evil.test/jobs/1", "https://acme.github.io/careers/123", "javascript:alert(1)"]) {
      expect(isJobBoardUrl(value)).toBe(false);
    }
  });

  it.each(SOURCES)("tries explicit employer Apply anchors on %s before falling back", (sourceUrl) => {
    const html = `<a href="/login">Apply Now</a><a href="https://levels.fyi/jobs/123">Apply</a>
      <a href="https://employer.example/careers">Careers</a><a href="${employer}">Apply for this job</a>`;
    expect(findEmployerApplyUrl(html, sourceUrl)).toBe(employer);
    expect(findEmployerApplyUrl('<a href="/login">Apply</a><a href="https://levels.fyi/jobs/123">Apply</a>', sourceUrl)).toBeNull();
  });
});
