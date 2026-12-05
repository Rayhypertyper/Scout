import type { PageSnapshot, RawJob } from "../domain/types.js";
import { decodeHtmlEntities, oneLine } from "../utils/text.js";
import { safeCanonicalizeUrl } from "../utils/url.js";

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(decodeHtmlEntities(value)) : "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function postingDate(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1_000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** The JSON array includes historical/hidden jobs that the published tables omit. */
export function extractSuryaInventory(snapshot: PageSnapshot): { jobs: RawJob[]; valid: boolean } {
  let payload: unknown;
  try { payload = JSON.parse(snapshot.text) as unknown; } catch { return { jobs: [], valid: false }; }
  if (!Array.isArray(payload)) return { jobs: [], valid: false };

  const jobs: RawJob[] = [];
  const ids = new Set<string>();
  let valid = true;
  for (const value of payload) {
    if (!value || typeof value !== "object" || Array.isArray(value)) { valid = false; continue; }
    const row = value as Record<string, unknown>;
    // Match the publisher's default-true flags, while rejecting unexpected types.
    if ([row.active, row.is_visible].some((flag) => flag !== undefined && typeof flag !== "boolean")) {
      valid = false;
      continue;
    }
    if (row.active === false || row.is_visible === false) continue;
    const company = text(row.company_name);
    const title = text(row.title);
    const jobId = text(row.id);
    const applicationUrl = safeCanonicalizeUrl(text(row.url) || snapshot.url);
    if (!company || !title || !jobId || !applicationUrl || ids.has(jobId)
      || !Array.isArray(row.locations) || row.locations.some((location) => typeof location !== "string")) {
      valid = false;
      continue;
    }
    ids.add(jobId);
    const locations = strings(row.locations);
    const category = text(row.category);
    const terms = strings(row.terms).filter((term) => /\b(?:spring|summer|fall|autumn|winter)\b/i.test(term));
    const season = /^(?:spring|summer|fall|autumn|winter)(?:\/(?:spring|summer|fall|autumn|winter))*$/i.test(text(row.season)) ? text(row.season) : "";
    const degrees = strings(row.degrees);
    const sponsorship = row.sponsorship === "U.S. Citizenship is Required" ? "Requires U.S. citizenship."
      : row.sponsorship === "Does Not Offer Sponsorship" ? "Work visa sponsorship is not available."
        : row.sponsorship === "Offers Sponsorship" ? "The source states that visa sponsorship is offered." : "";
    const posted = postingDate(row.date_posted);
    jobs.push({
      company, title, jobId, locations, applicationUrl, postingUrl: applicationUrl,
      description: [
        `Role: ${title}.`, `Company: ${company}.`,
        locations.length > 0 ? `Location: ${locations.join("; ")}.` : "",
        category ? `List category: ${category}.` : "",
        terms.length > 0 ? `List section: ${terms.join(", ")}.` : season ? `List section: ${season}.` : "",
        degrees.length > 0 ? `Listed degree levels: ${degrees.join(", ")}.` : "",
        sponsorship,
      ].filter(Boolean).join(" "),
      ...(posted ? { postingDate: posted } : {}),
      sourceProvider: "surya-json",
    });
  }
  return { jobs, valid };
}
