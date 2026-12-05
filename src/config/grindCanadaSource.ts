import { canonicalizeUrl } from "../utils/url.js";

export const GRIND_CANADA_REPOSITORY_URL = "https://github.com/grind-fyi/Software-Internships-Canada";
export const GRIND_CANADA_README_URL = `${GRIND_CANADA_REPOSITORY_URL}/blob/master/README.md`;
export const GRIND_CANADA_RAW_README_URL = "https://raw.githubusercontent.com/grind-fyi/Software-Internships-Canada/master/README.md";

/** The daily repository and its published README share one recurring identity. */
export function isGrindCanadaSource(sourceUrl: string): boolean {
  try {
    const canonical = canonicalizeUrl(sourceUrl).toLowerCase();
    return [GRIND_CANADA_REPOSITORY_URL, GRIND_CANADA_README_URL, GRIND_CANADA_RAW_README_URL]
      .some((url) => url.toLowerCase() === canonical);
  } catch {
    return false;
  }
}
