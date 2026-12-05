import { canonicalizeUrl } from "../utils/url.js";

export const CANADA_CS_REPOSITORY_URL = "https://github.com/mazentalsam/Canada-CS-Internships-New-Grad";
export const CANADA_CS_README_URL = `${CANADA_CS_REPOSITORY_URL}/blob/main/README.md`;
export const CANADA_CS_RAW_README_URL = "https://raw.githubusercontent.com/mazentalsam/Canada-CS-Internships-New-Grad/main/README.md";

/** The current repository and README share one recurring crawl identity. */
export function isCanadaCsSource(sourceUrl: string): boolean {
  try {
    const ref = new URL(sourceUrl).searchParams.get("ref");
    if (ref && ref !== "main") return false;
    const canonical = canonicalizeUrl(sourceUrl).toLowerCase();
    return [CANADA_CS_REPOSITORY_URL, CANADA_CS_README_URL, CANADA_CS_RAW_README_URL]
      .some((url) => url.toLowerCase() === canonical);
  } catch {
    return false;
  }
}
