import { canonicalizeUrl } from "../utils/url.js";

const LISTING_PATH = "/jobs/title/software-engineer/level/internship";

export const LEVELS_FYI_SOURCE_URL = levelsFyiSourceUrl(`https://www.levels.fyi${LISTING_PATH}?locationSlugs=united-states,canada&postedAfterTimeType=days&postedAfterValue=14&sortBy=date_published`);

export function isLevelsFyiSource(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && /^(?:www\.)?levels\.fyi$/i.test(url.hostname)
      && url.pathname.replace(/\/+$/, "") === LISTING_PATH;
  } catch { return false; }
}

/** A selected job and page number are UI state, not separate crawl sources. */
export function levelsFyiSourceUrl(value: string): string {
  if (!isLevelsFyiSource(value)) return value;
  const url = new URL(canonicalizeUrl(value));
  url.protocol = "https:";
  url.hostname = "www.levels.fyi";
  for (const key of ["jobId", "page", "offset"]) url.searchParams.delete(key);
  for (const [key, value] of url.searchParams) {
    if (key.endsWith("Slugs")) url.searchParams.set(key, [...new Set(value.split(",").filter(Boolean))].toSorted().join(","));
  }
  url.searchParams.set("sortBy", "date_published");
  return canonicalizeUrl(url.href);
}
