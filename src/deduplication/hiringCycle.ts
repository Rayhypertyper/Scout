import { normalizeRoleIdentity } from "../utils/text.js";

export interface HiringCycleInput {
  title?: string | null;
  internshipTerm?: string | null;
  internshipYear?: string | null;
}

export function listingHiringCycle(input: HiringCycleInput): { years: string[]; terms: string[] } {
  // A graduation cohort is not the year of the internship.
  const title = (input.title ?? "").replace(/\b20\d{2}\s+(?:graduates?|graduating|graduation)\b/gi, "");
  const years = [...new Set((input.internshipYear || title).match(/\b20\d{2}\b/g) ?? [])];
  const terms = [...new Set(((input.internshipTerm || title).toLowerCase().match(/\b(?:winter|spring|summer|fall|autumn)\b/g) ?? [])
    .map((term) => term === "autumn" ? "fall" : term))];
  return { years, terms };
}

export function listingHiringCyclesConflict(left: HiringCycleInput, right: HiringCycleInput): boolean {
  const a = listingHiringCycle(left);
  const b = listingHiringCycle(right);
  return (a.years.length > 0 && b.years.length > 0 && !a.years.some((year) => b.years.includes(year)))
    || (a.terms.length > 0 && b.terms.length > 0 && !a.terms.some((term) => b.terms.includes(term)));
}

/** Ignore presentation of a hiring term while retaining team/specialty/cohort qualifiers. */
export function listingRoleTitle(input: HiringCycleInput): string {
  return normalizeRoleIdentity(input.title ?? "")
    .replace(/\b(?:winter|spring|summer|fall|autumn)\b/g, "")
    .replace(/\b20\d{2}\b(?!\s+(?:graduates?|graduating|graduation)\b)/g, "")
    .replace(/\s+/g, " ").trim();
}
