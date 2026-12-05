import type { Internship } from "../domain/schemas.js";
import { isExcludedJobTitle } from "../classification/titlePolicy.js";
import { hasUnavailableSponsorshipStatement } from "../parsing/qualifications.js";
import { parseLocations } from "../parsing/locations.js";
import { hasSecurityClearanceRequirement } from "../parsing/securityClearance.js";
import { hasUnavailablePageContent } from "../verification/pageContent.js";
import { isInactiveCsJobsListing } from "../verification/csJobs.js";

export { hasSecurityClearanceRequirement } from "../parsing/securityClearance.js";

type ListingContent = Pick<Internship, "title" | "description" | "responsibilities" | "requiredQualifications" | "preferredQualifications" | "educationRequirements" | "graduationRequirements" | "experienceRequirements" | "workAuthorizationRequirements" | "sponsorshipInformation" | "qualificationDetails" | "technologies" | "categories" | "internshipTerm" | "duration">;

/**
 * A listing must contain one technical keyword in its title and one placement
 * keyword somewhere in the listing before it is user-facing. Keep the source
 * vocabulary here so the CLI, dashboard, and final report use the same
 * case-insensitive rule.
 */
export const TECHNICAL_LISTING_KEYWORDS = [
  "software",
  "developer",
  "development",
  "frontend",
  "front end",
  "front-end",
  "backend",
  "back end",
  "back-end",
  "full stack",
  "full-stack",
  "fullstack",
  "web",
  "mobile",
  "iOS",
  "Android",
  "data",
  "analytics",
  "machine learning",
  "ML",
  "artificial intelligence",
  "AI",
  "AI/ML",
  "GenAI",
  "generative AI",
  "computer vision",
  "NLP",
  "natural language processing",
  "robotics",
  "autonomy",
  "autonomous",
  "perception",
  "computer science",
  "computer engineering",
  "quality assurance",
  "QA",
  "test",
  "testing",
  "automation",
  "SDET",
  "cloud",
  "DevOps",
  "DevSecOps",
  "site reliability",
  "SRE",
  "platform",
  "infrastructure",
  "systems",
  "network",
  "networking",
  "database",
  "algorithm",
  "algorithmic",
  "graphics",
  "blockchain",
  "scientific computing",
  "programming",
  "programmer",
] as const;

/**
 * These terms are intentionally not technical evidence on their own. They
 * also have a stricter title rule: a title whose only technical-list match is
 * one of these generic labels is not user-facing, even when the description
 * or metadata happens to contain another technical word.
 */
export const TITLE_ONLY_EXCLUDED_TECHNICAL_KEYWORDS = [
  "information technology",
  "IT",
  "technology",
  "technical",
] as const;

/** Specific title wording that is allowed despite containing `technical`. */
export const TITLE_ONLY_ALLOWED_TECHNICAL_TITLE_PHRASES = [
  "member of technical staff",
] as const;

export const PLACEMENT_LISTING_KEYWORDS = [
  "intern",
  "co-op",
  "coop",
  "co op",
  "student",
  "trainee",
  "placement",
  "work term",
  "PEY",
] as const;

type ListingKeywordContent = ListingContent;

const PHRASE_SEPARATOR = "[\\s\\-–—‑]+";
const TOKEN_BOUNDARY = "[\\p{L}\\p{N}_]";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordExpression(keyword: string): string {
  const normalized = keyword.normalize("NFKC").trim().toLocaleLowerCase();
  if (normalized === "intern") return "intern(?:ship)?s?";
  if (normalized === "co-op" || normalized === "coop" || normalized === "co op") return "co[\\s\\-–—‑]?ops?";
  if (normalized === "student") return "students?";
  if (normalized === "trainee") return "trainees?";
  if (normalized === "placement") return "placements?";
  if (normalized === "work term") return `work${PHRASE_SEPARATOR}terms?`;
  return normalized.split(/\s+/).map(escapeRegExp).join(PHRASE_SEPARATOR);
}

function compileKeywordPattern(keywords: readonly string[]): RegExp {
  return new RegExp(
    `(?<!${TOKEN_BOUNDARY})(?:${keywords.map(keywordExpression).join("|")})(?!${TOKEN_BOUNDARY})`,
    "iu",
  );
}

const TECHNICAL_LISTING_PATTERN = compileKeywordPattern(TECHNICAL_LISTING_KEYWORDS);
const PLACEMENT_LISTING_PATTERN = compileKeywordPattern(PLACEMENT_LISTING_KEYWORDS);
const TITLE_ONLY_EXCLUDED_TECHNICAL_PATTERN = compileKeywordPattern(TITLE_ONLY_EXCLUDED_TECHNICAL_KEYWORDS);
const TITLE_ONLY_ALLOWED_TECHNICAL_TITLE_PATTERN = compileKeywordPattern(TITLE_ONLY_ALLOWED_TECHNICAL_TITLE_PHRASES);

function listingKeywordText(listing: ListingKeywordContent): string {
  return [
    listing.title,
    listing.description,
    ...listing.responsibilities,
    ...listing.requiredQualifications,
    ...listing.preferredQualifications,
    ...listing.educationRequirements,
    ...listing.graduationRequirements,
    ...listing.experienceRequirements,
    ...listing.workAuthorizationRequirements,
    listing.sponsorshipInformation ?? "",
    ...(listing.qualificationDetails?.evidence ?? []),
    ...listing.technologies,
    ...listing.categories,
    listing.internshipTerm ?? "",
    listing.duration ?? "",
  ].join("\n").normalize("NFKC");
}

function listingTitleHasTechnicalKeyword(listing: ListingKeywordContent): boolean {
  const title = listing.title.normalize("NFKC");
  // `Member of Technical Staff` is the one explicit exception to the removed
  // generic `technical` title keyword. It still must satisfy the placement
  // requirement below to be user-facing.
  return TECHNICAL_LISTING_PATTERN.test(title)
    || TITLE_ONLY_ALLOWED_TECHNICAL_TITLE_PATTERN.test(title);
}

export interface ListingKeywordMatches {
  technical: boolean;
  placement: boolean;
}

export function listingKeywordMatches(listing: ListingKeywordContent): ListingKeywordMatches {
  const text = listingKeywordText(listing);
  return {
    technical: listingTitleHasTechnicalKeyword(listing),
    placement: PLACEMENT_LISTING_PATTERN.test(text),
  };
}

/** Return true only when both the technical and placement groups are present. */
export function hasRequiredListingKeywords(listing: ListingKeywordContent): boolean {
  // Reject an unrelated title before assembling and scanning the full posting.
  return listingTitleHasTechnicalKeyword(listing)
    && PLACEMENT_LISTING_PATTERN.test(listingKeywordText(listing));
}

/**
 * Return true when the title contains one of the excluded generic technical
 * labels, but none of the remaining technical vocabulary. This is evaluated
 * against the title only; body text cannot rescue such a title.
 */
export function hasOnlyExcludedTechnicalKeywordInTitle(listing: ListingKeywordContent): boolean {
  const title = listing.title.normalize("NFKC");
  return TITLE_ONLY_EXCLUDED_TECHNICAL_PATTERN.test(title)
    && !TITLE_ONLY_ALLOWED_TECHNICAL_TITLE_PATTERN.test(title)
    && !TECHNICAL_LISTING_PATTERN.test(title);
}

/** The shared visibility gate for listings shown to users. */
export function isListingKeywordPolicyAllowed(listing: ListingKeywordContent): boolean {
  return hasRequiredListingKeywords(listing)
    && !hasOnlyExcludedTechnicalKeywordInTitle(listing);
}

const US_CITIZENSHIP_TERM = String.raw`(?:U\.?\s*S\.?|United\s+States)\s+(?:citizen(?:s|ship)?|person(?:s)?|national(?:s)?)`;
const US_CITIZENSHIP_REQUIREMENT_PATTERNS = [
  new RegExp(String.raw`\b(?:must|need(?:s)?|require(?:s|d)?|restricted\s+to|limited\s+to|available\s+only\s+to|only)\b[^.!?;\n]{0,120}\b${US_CITIZENSHIP_TERM}\b`, "i"),
  new RegExp(String.raw`\b${US_CITIZENSHIP_TERM}\b[^.!?;\n]{0,80}\b(?:only|required|mandatory|necessary)\b`, "i"),
];

function listingAuthorizationText(listing: ListingContent): string {
  return [
    listing.title,
    listing.description,
    ...listing.responsibilities,
    ...listing.requiredQualifications,
    ...listing.preferredQualifications,
    ...listing.educationRequirements,
    ...listing.graduationRequirements,
    ...listing.experienceRequirements,
    ...listing.workAuthorizationRequirements,
    listing.sponsorshipInformation ?? "",
    ...(listing.qualificationDetails?.evidence ?? []),
    ...(listing.qualificationDetails?.degreeRequirements ?? []),
    ...(listing.qualificationDetails?.yearOfStudy ?? []),
    listing.qualificationDetails?.expectedGraduation ?? "",
    listing.qualificationDetails?.upperYearRequirement ?? "",
  ].join("\n");
}

export function hasUSCitizenshipRequirement(text: string): boolean {
  return US_CITIZENSHIP_REQUIREMENT_PATTERNS.some((pattern) => pattern.test(text));
}

export function isCanadianPostingLocation(
  normalizedLocations: Internship["normalizedLocations"],
  remoteStatus: Internship["remoteStatus"],
  rawLocations: string[] = [],
): boolean {
  const isCanadian = (location: Internship["normalizedLocations"][number]): boolean => {
    const country = location.country?.trim().toLocaleLowerCase();
    const scope = location.remoteScope?.trim().toLocaleLowerCase();
    return country === "canada"
      || scope === "canada"
      || scope === "north-america";
  };
  const isExplicitlyNonCanadian = (location: Internship["normalizedLocations"][number]): boolean => {
    const country = location.country?.trim().toLocaleLowerCase();
    const scope = location.remoteScope?.trim().toLocaleLowerCase();
    return (country !== null && country !== undefined && country !== "" && country !== "canada")
      || (location.remote && scope !== null && scope !== undefined
        && scope !== "canada" && scope !== "north-america");
  };

  // Raw location text is the best defense against stale normalized metadata.
  // If it explicitly names a country/region, use that evidence first; fall
  // back to the stored normalized projection for sparse aggregator records.
  const locationText = rawLocations.length > 0
    ? rawLocations
    : normalizedLocations.map(({ raw }) => raw).filter(Boolean);
  if (locationText.length > 0) {
    const parsedRaw = parseLocations(locationText).normalized;
    if (parsedRaw.some(isCanadian)) return true;
    if (parsedRaw.some(isExplicitlyNonCanadian)) return false;
  }
  if (normalizedLocations.some(isCanadian)) return true;
  if (normalizedLocations.some(isExplicitlyNonCanadian)) return false;
  // A remote-only record with no scoped location is not Canadian evidence.
  // The caller handles a completely location-less legacy record separately.
  void remoteStatus;
  return false;
}

export function isSecurityClearanceAllowed(
  listing: ListingContent & {
    normalizedLocations?: Internship["normalizedLocations"];
    remoteStatus?: Internship["remoteStatus"];
    location?: string[];
    canadianLocation?: string | null;
  },
): boolean {
  const text = listingAuthorizationText(listing);
  if (!hasSecurityClearanceRequirement(text)) return true;
  const normalizedLocations = (listing as { normalizedLocations?: Internship["normalizedLocations"] }).normalizedLocations;
  const remoteStatus = (listing as { remoteStatus?: Internship["remoteStatus"] }).remoteStatus ?? "unknown";
  const rawLocations = listing.location ?? [];
  // Without any location evidence we cannot determine that the role is
  // non-Canadian. Preserve old/minimal callers and let the normal location
  // gate decide whether such a posting can be shown at all.
  if ((!normalizedLocations || normalizedLocations.length === 0) && rawLocations.length === 0) {
    return true;
  }
  return isCanadianPostingLocation(normalizedLocations ?? [], remoteStatus, rawLocations);
}

export function isListingWorkAuthorizationAllowed(listing: ListingContent): boolean {
  const text = listingAuthorizationText(listing);
  return listing.qualificationDetails.sponsorship !== "unavailable"
    && !hasUnavailableSponsorshipStatement(text)
    && !hasUSCitizenshipRequirement(text);
}

export function isListingContentAllowed(
  listing: ListingContent & {
    normalizedLocations?: Internship["normalizedLocations"];
    remoteStatus?: Internship["remoteStatus"];
    applicationUrl?: string;
    postingUrl?: string;
    postingDate?: string | null;
    discoveredAt?: string;
    lastVerifiedAt?: string;
  },
): boolean {
  return isListingKeywordPolicyAllowed(listing)
    && !isInactiveCsJobsListing(listing)
    && isListingWorkAuthorizationAllowed(listing)
    && isSecurityClearanceAllowed(listing)
    && !isExcludedJobTitle(listing.title)
    && !hasUnavailablePageContent([listing.title, listing.description, ...listing.responsibilities].join("\n"));
}
