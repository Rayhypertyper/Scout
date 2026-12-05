import { describe, expect, it } from "vitest";

import { csJobsInactiveAt, isCsJobsPostingUrl, isInactiveCsJobsListing, isInactiveCsJobsPage } from "../src/verification/csJobs.js";

const url = "https://csjobs.ca/jobs/740020/embedded-software-co-op-at-zaber-technologies";
const now = Date.parse("2026-10-25T12:00:00Z");

function page(datePosted: string, postingUrl = url): string {
  return `<div id="job-stale-note" style="display:none;"></div><script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting", url: postingUrl, datePosted,
  })}</script>`;
}

describe("CSJobs inactive listings", () => {
  it("matches only CSJobs detail destinations", () => {
    expect(isCsJobsPostingUrl(url)).toBe(true);
    expect(isCsJobsPostingUrl("https://www.csjobs.ca/jobs/740020")).toBe(true);
    for (const other of ["invalid", "https://csjobs.ca/jobs", "https://csjobs.ca/internships/toronto", "https://csjobs.ca.example/jobs/740020"]) {
      expect(isCsJobsPostingUrl(other)).toBe(false);
    }
  });

  it("matches the exact 21-day boundary used by the rendered notice", () => {
    const listing = { postingUrl: url, postingDate: "2026-10-04T12:00:00Z" };
    expect(csJobsInactiveAt(listing, now)).toBe(now);
    expect(isInactiveCsJobsListing(listing, now - 1)).toBe(false);
    expect(isInactiveCsJobsListing(listing, now)).toBe(true);
    expect(isInactiveCsJobsListing({ postingUrl: url, postingDate: "2026-10-05" }, now)).toBe(false);
    expect(isInactiveCsJobsListing({ postingUrl: url, postingDate: "2026-09-08" }, now)).toBe(true);
  });

  it("anchors legacy yearless and relative feed dates to their observation", () => {
    expect(isInactiveCsJobsListing({ postingUrl: url, postingDate: "Oct 4", lastVerifiedAt: "2026-10-05T12:00:00Z" }, now)).toBe(true);
    expect(isInactiveCsJobsListing({ postingUrl: url, postingDate: "1d", discoveredAt: "2026-10-05T12:00:00Z", lastVerifiedAt: new Date(now).toISOString() }, now)).toBe(true);
    expect(isInactiveCsJobsListing({ postingUrl: url, postingDate: "Dec 15", lastVerifiedAt: "2026-01-01T12:00:00Z" }, Date.parse("2026-01-05T12:00:00Z"))).toBe(true);
  });

  it("retains unknown dates and other boards, while honoring an explicit notice", () => {
    for (const postingDate of [null, "unknown", "invalid"]) {
      expect(isInactiveCsJobsListing({ postingUrl: url, postingDate }, now)).toBe(false);
    }
    expect(isInactiveCsJobsListing({ postingUrl: "https://example.com/jobs/740020", postingDate: "2026-09-08" }, now)).toBe(false);
    expect(isInactiveCsJobsListing({ applicationUrl: url, description: "posted 47 days ago — may no longer be active." }, now)).toBe(true);
  });

  it("detects the visible notice and its JavaScript-populated static placeholder", () => {
    expect(isInactiveCsJobsPage(url, "posted 47 days ago — may no longer be active.", "", now)).toBe(true);
    expect(isInactiveCsJobsPage(url, "Software Co-op Apply Now", page("2026-09-08"), now)).toBe(true);
    expect(isInactiveCsJobsPage(url, "Software Co-op Apply Now", page("2026-10-05"), now)).toBe(false);
  });

  it("does not infer inactivity from a recommendation, report modal, or malformed metadata", () => {
    expect(isInactiveCsJobsPage(url, "Report Job Listing Job is no longer available Submit Report", page("2026-10-05"), now)).toBe(false);
    expect(isInactiveCsJobsPage(url, "Apply Now", page("2026-09-08", "https://csjobs.ca/jobs/999999"), now)).toBe(false);
    expect(isInactiveCsJobsPage(url, "Apply Now", '<div id="job-stale-note"></div><script type="application/ld+json">invalid</script>', now)).toBe(false);
    expect(isInactiveCsJobsPage(url, "", '<script>const warning = "may no longer be active";</script><div id="job-stale-note" style="display:none">may no longer be active</div>', now)).toBe(false);
    expect(isInactiveCsJobsPage("https://example.com/jobs/740020", "may no longer be active", "", now)).toBe(false);
  });
});
