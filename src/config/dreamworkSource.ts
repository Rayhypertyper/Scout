import { canonicalizeUrl } from "../utils/url.js";

export const DREAMWORK_REPOSITORY_URL = "https://github.com/dreamworkhq/Tech-Internships-2027";
export const DREAMWORK_README_URL = `${DREAMWORK_REPOSITORY_URL}/blob/main/README.md`;
/** Public tech inventory corresponding to the repository's main README. */
export const DREAMWORK_JOBS_URL = "https://raw.githubusercontent.com/dreamworkhq/Tech-Internships-2027/main/data/listings.json";

export function isDreamworkSource(sourceUrl: string): boolean {
  try {
    const canonical = canonicalizeUrl(sourceUrl);
    return [DREAMWORK_REPOSITORY_URL, DREAMWORK_README_URL]
      .some((url) => canonicalizeUrl(url) === canonical);
  } catch {
    return false;
  }
}
