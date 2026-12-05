import type { PageSnapshot, RawJob } from "../domain/types.js";
import { decodeHtmlEntities, oneLine } from "../utils/text.js";
import { safeCanonicalizeUrl } from "../utils/url.js";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(decodeHtmlEntities(value)) : "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function salaryFrom(value: unknown): string {
  const pay = object(value);
  const currency = text(pay.currency);
  const minimum = positiveNumber(pay.hourly_min);
  const maximum = positiveNumber(pay.hourly_max);
  if (minimum !== null || maximum !== null) {
    const range = minimum !== null && maximum !== null
      ? minimum === maximum ? `${minimum}` : `${minimum}–${maximum}`
      : minimum !== null ? `from ${minimum}` : `up to ${maximum!}`;
    return [currency, `${range} per hour`].filter(Boolean).join(" ");
  }
  const monthly = positiveNumber(pay.monthly);
  return monthly === null ? "" : [currency, `${monthly} per month`].filter(Boolean).join(" ");
}

/** Validate every row, including inactive ones, before claiming full coverage. */
export function extractInternAtlasInventory(snapshot: PageSnapshot): { jobs: RawJob[]; complete: boolean } {
  let payload: Record<string, unknown>;
  try { payload = object(JSON.parse(snapshot.text) as unknown); } catch { return { jobs: [], complete: false }; }
  if (!Array.isArray(payload.internships)) return { jobs: [], complete: false };
  const jobs: RawJob[] = [];
  const ids = new Set<string>();
  let validRows = 0;
  for (const value of payload.internships) {
    const row = object(value);
    const company = text(object(row.company).name);
    const title = text(row.role);
    const jobId = text(row.id);
    // Relative links must not turn into application links on raw GitHub.
    const applicationUrl = safeCanonicalizeUrl(text(row.apply_url) || snapshot.url);
    const status = text(row.status);
    const mode = text(row.work_mode);
    const season = text(row.season);
    if (!company || !title || !jobId || ids.has(jobId) || !applicationUrl
      || !["open", "closed", "not-yet-open", "unverified"].includes(status)
      || !["remote", "hybrid", "onsite"].includes(mode)
      || !["summer", "fall", "winter", "spring"].includes(season)
      || typeof row.year !== "number" || !Number.isSafeInteger(row.year) || row.year < 2024 || row.year > 2035
      || !Array.isArray(row.locations)) continue;
    const locations = row.locations.flatMap((value) => {
      const location = object(value);
      const country = text(location.country);
      return country ? [[text(location.city), text(location.state), country].filter(Boolean).join(", ")] : [];
    });
    if (locations.length !== row.locations.length || (mode !== "remote" && locations.length === 0)) continue;
    ids.add(jobId);
    validRows += 1;
    if (status === "closed" || status === "not-yet-open") continue;

    const tech = object(row.tech);
    const eligibility = object(row.eligibility);
    const dates = object(row.dates);
    const required = strings(tech.required_skills);
    const preferred = strings(tech.preferred_skills);
    const degrees = strings(eligibility.degree_levels);
    const graduationYears = Array.isArray(eligibility.graduation_years)
      ? eligibility.graduation_years.filter((year): year is number => typeof year === "number" && Number.isSafeInteger(year)) : [];
    const qualifications = [
      ...required,
      degrees.length > 0 ? `Eligible degree levels: ${degrees.join(", ")}.` : "",
      graduationYears.length > 0 ? `Graduation years: ${graduationYears.join(", ")}.` : "",
      eligibility.citizenship_required === true ? "Citizenship is required." : "",
      eligibility.security_clearance_required === true ? "Security clearance is required." : "",
      eligibility.visa_sponsorship === "yes" ? "Visa sponsorship is available."
        : eligibility.visa_sponsorship === "no" ? "Visa sponsorship is not available."
          : eligibility.visa_sponsorship === "case-by-case" ? "Visa sponsorship is considered case by case." : "",
      positiveNumber(eligibility.min_gpa) !== null ? `Minimum GPA: ${eligibility.min_gpa as number}.` : "",
    ].filter(Boolean);
    const salary = salaryFrom(row.compensation);
    const term = `${season[0]!.toUpperCase()}${season.slice(1)}`;
    const duration = typeof row.length_weeks === "number" && Number.isSafeInteger(row.length_weeks)
      && row.length_weeks > 0 && row.length_weeks <= 52 ? `${row.length_weeks} weeks` : "";
    const skills = [...strings(tech.languages), ...strings(tech.frameworks), ...strings(tech.cloud_platforms)];
    const description = [
      `Role: ${title}.`, `Company: ${company}.`,
      locations.length > 0 ? `Location: ${locations.join("; ")}.` : "",
      `Work mode: ${mode}.`, `Source-listed internship cycle: ${term} ${row.year}.`,
      text(row.category) ? `List category: ${text(row.category)}.` : "",
      duration ? `Internship duration: ${duration}.` : "",
      salary ? `Salary: ${salary}.` : "",
      skills.length > 0 ? `Technologies: ${skills.join(", ")}.` : "",
      text(row.notes),
      qualifications.length > 0 ? `Required qualifications:\n${qualifications.join("\n")}` : "",
      preferred.length > 0 ? `Preferred qualifications:\n${preferred.join("\n")}` : "",
    ].filter(Boolean).join("\n");
    jobs.push({
      company, title, jobId, description,
      locations: locations.length > 0 ? locations : ["Remote"],
      applicationUrl, postingUrl: applicationUrl,
      requiredQualifications: qualifications, preferredQualifications: preferred,
      internshipTerm: term, internshipYear: String(row.year),
      ...(duration ? { duration } : {}),
      ...(salary ? { salary } : {}),
      ...(text(dates.posted) ? { postingDate: text(dates.posted) } : {}),
      ...(text(dates.deadline) ? { deadline: text(dates.deadline) } : {}),
      sourceProvider: "internatlas-json",
    });
  }
  return {
    jobs,
    complete: Number.isSafeInteger(payload.count) && payload.count === payload.internships.length
      && validRows === payload.internships.length,
  };
}
