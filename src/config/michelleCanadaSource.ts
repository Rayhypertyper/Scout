import { canonicalizeUrl } from "../utils/url.js";

export const MICHELLE_CANADA_REPOSITORY_URL = "https://github.com/michelleokolie/canada-tech-internships-summer-2027";
export const MICHELLE_CANADA_BRANCH = "add-internship-bot";
export const MICHELLE_CANADA_README_URL = `${MICHELLE_CANADA_REPOSITORY_URL}/blob/${MICHELLE_CANADA_BRANCH}/README.md`;
export const MICHELLE_CANADA_OFFSEASON_README_URL = `${MICHELLE_CANADA_REPOSITORY_URL}/blob/${MICHELLE_CANADA_BRANCH}/OFFSEASON_README.md`;
export const MICHELLE_CANADA_RAW_README_URL = `https://raw.githubusercontent.com/michelleokolie/canada-tech-internships-summer-2027/${MICHELLE_CANADA_BRANCH}/README.md`;
export const MICHELLE_CANADA_RAW_OFFSEASON_README_URL = `https://raw.githubusercontent.com/michelleokolie/canada-tech-internships-summer-2027/${MICHELLE_CANADA_BRANCH}/OFFSEASON_README.md`;

/** The two published seasonal tables belong to one recurring source. */
export function isMichelleCanadaSource(sourceUrl: string): boolean {
  try {
    const url = new URL(canonicalizeUrl(sourceUrl));
    const ref = url.searchParams.get("ref");
    if (ref && ref !== MICHELLE_CANADA_BRANCH) return false;
    url.searchParams.delete("ref");
    const canonical = url.toString().toLowerCase();
    return [
      MICHELLE_CANADA_REPOSITORY_URL, MICHELLE_CANADA_README_URL, MICHELLE_CANADA_OFFSEASON_README_URL,
      MICHELLE_CANADA_RAW_README_URL, MICHELLE_CANADA_RAW_OFFSEASON_README_URL,
    ].some((alias) => alias.toLowerCase() === canonical);
  } catch {
    return false;
  }
}
