import { canonicalizeUrl } from "../utils/url.js";

export const APPLY_GUY_REPOSITORY_URL = "https://github.com/ApplyGuy/2027-Internships";
export const APPLY_GUY_README_URL = `${APPLY_GUY_REPOSITORY_URL}/blob/main/README.md`;
export const APPLY_GUY_JOBS_URL = "https://raw.githubusercontent.com/ApplyGuy/2027-Internships/main/data/internships.json";
export const APPLY_GUY_RAW_README_URL = "https://raw.githubusercontent.com/ApplyGuy/2027-Internships/main/README.md";

/** The repository and its published main-branch exports share one crawl identity. */
export function isApplyGuySource(sourceUrl: string): boolean {
  try {
    const canonical = canonicalizeUrl(sourceUrl).toLowerCase();
    return [APPLY_GUY_REPOSITORY_URL, APPLY_GUY_README_URL, APPLY_GUY_JOBS_URL, APPLY_GUY_RAW_README_URL,
      `${APPLY_GUY_REPOSITORY_URL}/blob/main/data/internships.json`]
      .some((url) => canonicalizeUrl(url).toLowerCase() === canonical);
  } catch {
    return false;
  }
}
