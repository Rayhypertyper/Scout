import type { PageSnapshot, RawJob } from "../domain/types.js";
import { oneLine } from "../utils/text.js";
import { assertSafeHttpUrl, canonicalizeUrl } from "../utils/url.js";

const MAX_LISTINGS = 5_000;

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

function salaryText(row: Record<string, unknown>): string {
  const amount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const minimum = amount(row.salaryMin);
  const maximum = amount(row.salaryMax);
  if (minimum === null && maximum === null || minimum !== null && maximum !== null && minimum > maximum) return "";
  const range = minimum === maximum ? String(minimum)
    : minimum !== null && maximum !== null ? `${minimum}–${maximum}`
      : minimum !== null ? `From ${minimum}` : `Up to ${maximum}`;
  const periods: Record<string, string> = { annual: "year", monthly: "month", weekly: "week", hourly: "hour" };
  const period = Object.hasOwn(periods, text(row.salaryPeriod)) ? periods[text(row.salaryPeriod)] : undefined;
  // The export provides amounts and periods, but no currency field.
  return `${range}${period ? ` per ${period}` : " (pay period not specified)"} (currency not specified)`;
}

/** Parse only published facts; a repository name is not evidence of a role's year. */
export function extractDreamworkInventory(snapshot: PageSnapshot): { jobs: RawJob[]; complete: boolean } {
  let payload: { count?: unknown; listings?: unknown };
  try {
    const value: unknown = JSON.parse(snapshot.text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { jobs: [], complete: false };
    payload = value;
  } catch {
    return { jobs: [], complete: false };
  }
  if (!Array.isArray(payload.listings)) return { jobs: [], complete: false };
  const jobs: RawJob[] = [];
  const seenIds = new Set<string>();
  for (const value of payload.listings.slice(0, MAX_LISTINGS)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const jobId = text(row.id);
    const company = text(row.company);
    const title = text(row.title);
    const url = text(row.url) || snapshot.url;
    if (!jobId || !company || !title || !url || seenIds.has(jobId)) continue;
    let postingUrl: string;
    try {
      postingUrl = canonicalizeUrl(assertSafeHttpUrl(url).href);
    } catch {
      continue;
    }
    seenIds.add(jobId);
    const location = text(row.location);
    const remoteType = text(row.remoteType);
    const workModel = ["remote", "hybrid", "onsite"].includes(remoteType) ? remoteType : "";
    const salary = salaryText(row);
    const postedAt = text(row.postedAt);
    const postingDate = postedAt && Number.isFinite(Date.parse(postedAt)) ? postedAt : "";
    jobs.push({
      jobId, company, title, locations: location ? [location] : [],
      postingUrl, applicationUrl: postingUrl,
      description: [
        `Role: ${title}.`, `Company: ${company}.`,
        location ? `Location: ${location}.` : "",
        workModel ? `Work arrangement: ${workModel}.` : "",
        salary ? `Salary: ${salary}.` : "",
        "Dreamwork's public tech inventory supplies listing metadata; employer descriptions and qualifications are not included.",
      ].filter(Boolean).join(" "),
      ...(salary ? { salary } : {}),
      ...(postingDate ? { postingDate } : {}),
      sourceProvider: "dreamwork-json",
    });
  }
  return {
    jobs,
    complete: Number.isSafeInteger(payload.count) && payload.count === payload.listings.length && jobs.length === payload.listings.length,
  };
}
