import { canonicalizeUrl } from "../utils/url.js";

export const SURYA_REPOSITORY_URL = "https://github.com/SuryaHarikrishnan/2027-internship-tracker";
export const SURYA_README_URL = `${SURYA_REPOSITORY_URL}/blob/master/README.md`;
export const SURYA_RAW_BASE_URL = "https://raw.githubusercontent.com/SuryaHarikrishnan/2027-internship-tracker/master";
export const SURYA_JOBS_URL = `${SURYA_RAW_BASE_URL}/data/listings.json`;
export const SURYA_LISTING_CATEGORIES = [
  "software-engineering", "data-science-ai-machine-learning", "hardware-engineering",
  "quantitative-finance", "product-management", "other",
] as const;

const sourceAliases = new Set([
  SURYA_REPOSITORY_URL, SURYA_README_URL, SURYA_JOBS_URL,
  `${SURYA_RAW_BASE_URL}/README.md`,
  `${SURYA_REPOSITORY_URL}/blob/master/data/listings.json`,
  ...SURYA_LISTING_CATEGORIES.flatMap((category) => [
    `${SURYA_REPOSITORY_URL}/blob/master/listings/${category}.md`,
    `${SURYA_RAW_BASE_URL}/listings/${category}.md`,
  ]),
].map((url) => canonicalizeUrl(url).toLowerCase()));

/** Published exports and historical category sources share one recurring inventory. */
export function isSuryaSource(sourceUrl: string): boolean {
  try {
    return sourceAliases.has(canonicalizeUrl(sourceUrl).toLowerCase());
  } catch {
    return false;
  }
}
