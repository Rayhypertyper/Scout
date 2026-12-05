import { load } from "cheerio";

import { normalizePostingDate } from "../parsing/postingDate.js";

// CSJobs' job-details.js displays its stale notice at 21 elapsed days.
const CSJOBS_STALE_AFTER_MS = 21 * 86_400_000;
const INACTIVE_NOTICE = /\bmay\s+no\s+longer\s+be\s+active\b/i;

interface CsJobsListing {
  applicationUrl?: string;
  postingUrl?: string;
  postingDate?: string | null;
  discoveredAt?: string;
  lastVerifiedAt?: string;
  description?: string;
  responsibilities?: string[];
}

export function isCsJobsPostingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /^(?:www\.)?csjobs\.ca$/i.test(url.hostname) && /^\/jobs\/\d+(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

/** Keep the board's date for availability even when it is hidden as an employer posting date. */
export function csJobsInactiveAt(listing: CsJobsListing, now = Date.now()): number | null {
  if (![listing.applicationUrl, listing.postingUrl].some((url) => url && isCsJobsPostingUrl(url))) return null;
  if (INACTIVE_NOTICE.test([listing.description, ...(listing.responsibilities ?? [])].join("\n"))) return 0;
  const observedAt = /^[A-Za-z]{3,9}\s+\d{1,2}$/.test(listing.postingDate ?? "")
    ? listing.lastVerifiedAt ?? listing.discoveredAt
    : listing.discoveredAt;
  const normalized = normalizePostingDate(listing.postingDate, observedAt ?? now);
  return normalized === null ? null : Date.parse(normalized) + CSJOBS_STALE_AFTER_MS;
}

export function isInactiveCsJobsListing(listing: CsJobsListing, now = Date.now()): boolean {
  const inactiveAt = csJobsInactiveAt(listing, now);
  return inactiveAt !== null && now >= inactiveAt;
}

/** Static HTML leaves the notice empty; its JobPosting date drives the rendered warning. */
export function isInactiveCsJobsPage(url: string, text: string, html = "", now = Date.now()): boolean {
  if (!isCsJobsPostingUrl(url)) return false;
  const $ = load(html || text);
  const visible = $("body").clone();
  visible.find("script, style, noscript, [hidden], [aria-hidden='true']").remove();
  visible.find("[style]").each((_index, element) => {
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test($(element).attr("style") ?? "")) $(element).remove();
  });
  if (INACTIVE_NOTICE.test(visible.text())) return true;
  if ($("#job-stale-note").length === 0) return false;
  const jobId = new URL(url).pathname.split("/")[2];
  const postings: Record<string, unknown>[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(collect); return; }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    const type = object["@type"];
    if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) postings.push(object);
    if (object["@graph"]) collect(object["@graph"]);
  };
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    try { collect(JSON.parse($(element).text())); } catch { /* Ignore malformed optional metadata. */ }
  }
  return postings.some((posting) => {
    if (typeof posting.url === "string" && (!isCsJobsPostingUrl(posting.url)
      || new URL(posting.url).pathname.split("/")[2] !== jobId)) return false;
    return typeof posting.datePosted === "string"
      && isInactiveCsJobsListing({ postingUrl: url, postingDate: posting.datePosted }, now);
  });
}
