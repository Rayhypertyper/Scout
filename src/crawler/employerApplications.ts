import type { RawJob } from "../domain/types.js";
import { parseLocation } from "../parsing/locations.js";
import { parsePostingDate } from "../parsing/postingDate.js";
import { normalizeCompanyIdentity, normalizeIdentity } from "../utils/text.js";
import { employerJobIdentityKey, extractJobId, isAggregatorUrl, isAtsUrl, isCompanyLandingUrl, normalizedJobUrl, safeCanonicalizeUrl } from "../utils/url.js";

export interface EmployerApplicationCandidate {
  company: string;
  title: string;
  applicationUrl: string;
  locations: string[];
  description: string;
  postingDate: string | null;
}

const POSTING_DATE_TOLERANCE_MS = 7 * 24 * 60 * 60 * 1_000;

function cityKeys(locations: readonly string[]): Set<string> {
  return new Set(locations.flatMap((value) => {
    const { country, provinceState, city } = parseLocation(value);
    return country && provinceState && city ? [normalizeIdentity(`${country} ${provinceState} ${city}`)] : [];
  }));
}

function roleKey(company: string, title: string): string {
  return JSON.stringify([normalizeCompanyIdentity(company), normalizeIdentity(title)]);
}

export function verifiedApplicationIdentity(url: string): string | null {
  if (isAggregatorUrl(url) || isCompanyLandingUrl(url)) return null;
  return employerJobIdentityKey(url) ?? (isAtsUrl(url) && extractJobId(url) ? normalizedJobUrl(url) : null);
}

export class EmployerApplicationIndex {
  private readonly byRole = new Map<string, Array<EmployerApplicationCandidate & { identity: string }>>();

  public constructor(candidates: readonly EmployerApplicationCandidate[]) {
    for (const candidate of candidates) {
      const url = safeCanonicalizeUrl(candidate.applicationUrl);
      const identity = url ? verifiedApplicationIdentity(url) : null;
      if (!url || !identity) continue;
      const key = roleKey(candidate.company, candidate.title);
      const bucket = this.byRole.get(key) ?? [];
      bucket.push({ ...candidate, applicationUrl: url, identity });
      this.byRole.set(key, bucket);
    }
  }

  public find(job: RawJob): string | null {
    if (!job.company || !job.title) return null;
    const candidates = this.byRole.get(roleKey(job.company, job.title));
    if (!candidates?.length) return null;
    const cities = cityKeys(job.locations ?? []);
    if (!cities.size) return null;
    const sourceText = [job.description, ...(job.responsibilities ?? []), ...(job.requiredQualifications ?? [])].filter(Boolean).join("\n");
    const sourceDate = parsePostingDate(job.postingDate);
    const matched = new Map<string, string>();
    for (const candidate of candidates) {
      if (![...cityKeys(candidate.locations)].some((city) => cities.has(city))) continue;
      const id = extractJobId(candidate.applicationUrl);
      const requisition = id && /^(?:\d{6,}|[a-z]{1,5}[-_]?\d{5,}|[a-f0-9]{8}-[a-f0-9-]{27,})$/i.test(id)
        && sourceText.toLowerCase().split(/[^a-z0-9_-]+/i).includes(id.toLowerCase());
      const date = parsePostingDate(candidate.postingDate);
      const samePublicationWindow = sourceDate !== null && date !== null && Math.abs(sourceDate - date) <= POSTING_DATE_TOLERANCE_MS;
      if (!requisition && (!samePublicationWindow || !sharesDescription(sourceText, candidate.description))) continue;
      matched.set(candidate.identity, candidate.applicationUrl);
      if (matched.size > 1) return null;
    }
    return matched.values().next().value ?? null;
  }
}

function sharesDescription(source: string, employer: string): boolean {
  const content = normalizeIdentity(employer);
  return source.split(/(?:[.!?](?=\s)|\n)+/u)
    .map(normalizeIdentity)
    .some((text) => text.length >= 120 && text.split(" ").length >= 16 && content.includes(text));
}
