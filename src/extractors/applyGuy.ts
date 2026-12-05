import type { PageSnapshot, RawJob } from "../domain/types.js";
import { decodeHtmlEntities, oneLine } from "../utils/text.js";
import { safeCanonicalizeUrl } from "../utils/url.js";

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(decodeHtmlEntities(value)) : "";
}

function employerUrl(value: unknown): string | null {
  const url = typeof value === "string" ? safeCanonicalizeUrl(value) : null;
  return url && !/(^|\.)applyguy\.ai$/i.test(new URL(url).hostname) ? url : null;
}

/** Apply Guy publishes a rolling 30-day feed, rather than a complete open-job inventory. */
export function extractApplyGuyInventory(snapshot: PageSnapshot): { jobs: RawJob[]; valid: boolean } {
  let payload: { jobs?: unknown };
  try {
    const value: unknown = JSON.parse(snapshot.text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { jobs: [], valid: false };
    payload = value;
  } catch {
    return { jobs: [], valid: false };
  }
  if (!Array.isArray(payload.jobs)) return { jobs: [], valid: false };
  const jobs: RawJob[] = [];
  for (const value of payload.jobs) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const company = text(row.company);
    const title = text(row.title);
    const jobId = text(row.id);
    // `url` usually opens Apply Guy's one-click flow. `listingUrl` is the
    // original employer requisition and remains usable without an account.
    const applicationUrl = employerUrl(row.listingUrl) ?? employerUrl(row.url)
      ?? safeCanonicalizeUrl(text(row.url)) ?? safeCanonicalizeUrl(snapshot.url);
    if (!company || !title || !jobId || !applicationUrl) continue;
    const location = text(row.location);
    const category = text(row.category);
    const season = text(row.season);
    const cycle = /^(?:not specified|not stated|unknown|[-—])$/i.test(season) ? "" : season;
    jobs.push({
      company, title, jobId, locations: location ? [location] : [],
      applicationUrl, postingUrl: applicationUrl,
      description: [
        `Role: ${title}.`, `Company: ${company}.`,
        location ? `Location: ${location}.` : "",
        category ? `List category: ${category}.` : "",
        cycle ? `List section: ${cycle}.` : "",
      ].filter(Boolean).join(" "),
      ...(text(row.posted) ? { postingDate: text(row.posted) } : {}),
      sourceProvider: "applyguy-json",
    });
  }
  return { jobs, valid: jobs.length === payload.jobs.length };
}
