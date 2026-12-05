import { canonicalizeUrl } from "../utils/url.js";

export const CANADIAN_TECH_REPOSITORY_URL = "https://github.com/negarprh/Canadian-Tech-Internships-2027";
export const CANADIAN_TECH_README_URL = `${CANADIAN_TECH_REPOSITORY_URL}/blob/main/README.md`;
export const CANADIAN_TECH_RAW_README_URL = "https://raw.githubusercontent.com/negarprh/Canadian-Tech-Internships-2027/main/README.md";

/** Only the current 2027 inventory shares this recurring source identity. */
export function isCanadianTechSource(sourceUrl: string): boolean {
  try {
    const url = new URL(sourceUrl);
    const ref = url.searchParams.get("ref");
    if (ref && ref !== "main") return false;
    url.searchParams.delete("ref");
    const canonical = canonicalizeUrl(url.toString()).toLowerCase();
    return [CANADIAN_TECH_REPOSITORY_URL, CANADIAN_TECH_README_URL, CANADIAN_TECH_RAW_README_URL]
      .some((url) => url.toLowerCase() === canonical);
  } catch {
    return false;
  }
}
