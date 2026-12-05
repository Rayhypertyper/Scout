import { canonicalizeUrl } from "../utils/url.js";

export const INTERN_ATLAS_REPOSITORY_URL = "https://github.com/sonak11/internatlas";
export const INTERN_ATLAS_README_URL = `${INTERN_ATLAS_REPOSITORY_URL}/blob/main/README.md`;
export const INTERN_ATLAS_JOBS_URL = "https://raw.githubusercontent.com/sonak11/internatlas/main/generated/exports/internships.json";

/** Keep the default-branch repository and published export on one schedule. */
export function isInternAtlasSource(sourceUrl: string): boolean {
  try {
    const canonical = canonicalizeUrl(sourceUrl);
    return [INTERN_ATLAS_REPOSITORY_URL, INTERN_ATLAS_README_URL, INTERN_ATLAS_JOBS_URL,
      `${INTERN_ATLAS_REPOSITORY_URL}/blob/main/generated/exports/internships.json`,
      "https://raw.githubusercontent.com/sonak11/internatlas/main/README.md"]
      .some((url) => canonicalizeUrl(url) === canonical);
  } catch {
    return false;
  }
}
