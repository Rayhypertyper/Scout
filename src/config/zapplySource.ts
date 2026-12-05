import { canonicalizeUrl } from "../utils/url.js";

export const ZAPPLY_REPOSITORY_URL = "https://github.com/zapplyjobs/Internships-2027";
export const ZAPPLY_README_URL = `${ZAPPLY_REPOSITORY_URL}/blob/main/README.md`;
export const ZAPPLY_RAW_README_URL = "https://raw.githubusercontent.com/zapplyjobs/Internships-2027/main/README.md";

export const ZAPPLY_CANADA_REPOSITORY_URL = "https://github.com/zapplyjobs/Canada-Internships-2027";
export const ZAPPLY_CANADA_README_URL = `${ZAPPLY_CANADA_REPOSITORY_URL}/blob/main/README.md`;
export const ZAPPLY_CANADA_RAW_README_URL = "https://raw.githubusercontent.com/zapplyjobs/Canada-Internships-2027/main/README.md";

interface ZapplySource {
  repositoryUrl: string;
  readmeUrl: string;
  rawReadmeUrl: string;
}

const sources: ZapplySource[] = [
  { repositoryUrl: ZAPPLY_REPOSITORY_URL, readmeUrl: ZAPPLY_README_URL, rawReadmeUrl: ZAPPLY_RAW_README_URL },
  { repositoryUrl: ZAPPLY_CANADA_REPOSITORY_URL, readmeUrl: ZAPPLY_CANADA_README_URL, rawReadmeUrl: ZAPPLY_CANADA_RAW_README_URL },
];

/** README aliases share their repository's identity; the two inventories stay separate. */
export function getZapplySource(sourceUrl: string): ZapplySource | null {
  try {
    const canonical = canonicalizeUrl(sourceUrl).toLowerCase();
    return sources.find(({ repositoryUrl, readmeUrl, rawReadmeUrl }) => [repositoryUrl, readmeUrl, rawReadmeUrl]
      .some((url) => url.toLowerCase() === canonical)) ?? null;
  } catch {
    return null;
  }
}

export function isZapplySource(sourceUrl: string): boolean {
  return getZapplySource(sourceUrl) !== null;
}
