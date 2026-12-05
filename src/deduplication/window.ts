/** Reposts and saved decisions stop suppressing new occurrences after 90 days. */
export const LISTING_DUPLICATE_WINDOW_MS = 90 * 24 * 60 * 60 * 1_000;

/** Redirect destinations can change independently of a listing's hiring cycle. */
export const LISTING_DESTINATION_CACHE_MS = 14 * 24 * 60 * 60 * 1_000;

export function listingDuplicateCutoff(now = Date.now()): string {
  return new Date(now - LISTING_DUPLICATE_WINDOW_MS).toISOString();
}

export function isRecentListing(timestamp: string | null | undefined, now = Date.now()): boolean {
  const observed = Date.parse(timestamp ?? "");
  return Number.isFinite(observed) && observed > now - LISTING_DUPLICATE_WINDOW_MS;
}

/** Compare occurrence times with the same calendar day next month in UTC. */
export function isAtLeastOneMonthLater(timestamp: number, earlier: number): boolean {
  if (!Number.isFinite(timestamp) || !Number.isFinite(earlier)) return false;
  const anniversary = new Date(earlier);
  const day = anniversary.getUTCDate();
  anniversary.setUTCMonth(anniversary.getUTCMonth() + 1, 1);
  const lastDay = new Date(Date.UTC(anniversary.getUTCFullYear(), anniversary.getUTCMonth() + 1, 0)).getUTCDate();
  anniversary.setUTCDate(Math.min(day, lastDay));
  return timestamp >= anniversary.valueOf();
}
