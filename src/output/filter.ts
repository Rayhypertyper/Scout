import type { CliFilters, Internship } from "../domain/schemas.js";
import { DEFAULT_SCOUT_EDITION_CONFIG, type ScoutEditionConfig } from "../config/edition.js";
import { isExcludedJobTitle } from "../classification/titlePolicy.js";
import { isAllowedPostingLocation } from "../parsing/locations.js";
import { isListingKeywordPolicyAllowed, isSecurityClearanceAllowed } from "./eligibility.js";
import { isInactiveCsJobsListing } from "../verification/csJobs.js";

function locationMatches(internship: Internship, query: string): boolean {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const aliases = normalizedQuery === "usa" || normalizedQuery === "us" || normalizedQuery === "u.s."
    ? ["united states", "usa", "u.s."]
    : normalizedQuery === "canada"
      ? ["canada", "canadian"]
      : [normalizedQuery];
  const haystack = [
    ...internship.location,
    ...internship.normalizedLocations.flatMap((location) => [
      location.country ?? "",
      location.provinceState ?? "",
      location.city ?? "",
      location.remoteScope ?? "",
    ]),
  ].join(" ").toLocaleLowerCase();
  return aliases.some((alias) => haystack.includes(alias));
}

export function filterInternships(
  internships: Internship[],
  filters: CliFilters,
  editionConfig: ScoutEditionConfig = DEFAULT_SCOUT_EDITION_CONFIG,
): Internship[] {
  return internships.filter((internship) => {
    if (isInactiveCsJobsListing(internship)) return false;
    // The title/placement keyword policy applies to every user-facing output.
    // Edition-specific compatibility and location checks remain below.
    if (!isListingKeywordPolicyAllowed(internship)) return false;
    if (editionConfig.edition === "personal") {
      if (isExcludedJobTitle(internship.title)) return false;
      if (!isSecurityClearanceAllowed(internship)) return false;
      if (!isAllowedPostingLocation(internship.normalizedLocations, internship.remoteStatus)) return false;
    }
    if (internship.relevanceScore < filters.minScore) return false;
    if (filters.newOnly && internship.lifecycleStatus !== "NEW") return false;
    if (filters.location && !locationMatches(internship, filters.location)) return false;
    if (filters.categories.length > 0 && !filters.categories.some((category) => internship.categories.includes(category))) return false;
    return true;
  });
}
