import { canonicalizeUrl } from "../utils/url.js";

export const CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL = "https://github.com/Bobwillrule/Canadian-Internship-List";
export const CANADIAN_INTERNSHIP_LIST_README_URL = `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/blob/main/README.md`;
export const CANADIAN_INTERNSHIP_LIST_RAW_README_URL = "https://raw.githubusercontent.com/Bobwillrule/Canadian-Internship-List/main/README.md";

/** Current repository and README aliases share one recurring source identity. */
export function isCanadianInternshipListSource(sourceUrl: string): boolean {
  try {
    const url = new URL(sourceUrl);
    const ref = url.searchParams.get("ref");
    if (ref && ref !== "main") return false;
    url.searchParams.delete("ref");
    const canonical = canonicalizeUrl(url.toString()).toLowerCase();
    return [
      CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL,
      CANADIAN_INTERNSHIP_LIST_README_URL,
      CANADIAN_INTERNSHIP_LIST_RAW_README_URL,
      `${CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL}/raw/refs/heads/main/README.md`,
      CANADIAN_INTERNSHIP_LIST_RAW_README_URL.replace("/main/", "/refs/heads/main/"),
    ].some((alias) => alias.toLowerCase() === canonical);
  } catch {
    return false;
  }
}
