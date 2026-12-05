import { DEALS_URL, MIN_LIKES, WEEK_MS, fetchWeeklyDeals, qualifyingDeals, type Deal } from "./source.js";

export const DEALS_REFRESH_MS = 30 * 60_000;
export const DEALS_RETRY_MS = 60_000;
export const DEALS_MANUAL_RETRY_MS = 30_000;

export function createDealsService(loader: () => Promise<Deal[]> = fetchWeeklyDeals) {
  let deals: Deal[] = [];
  let checkedAt: string | null = null;
  let attemptedAt: number | null = null;
  let error: string | null = null;
  let pending: Promise<void> | null = null;
  return {
    snapshot(now = Date.now(), refresh = true, force = false) {
      const interval = force ? DEALS_MANUAL_RETRY_MS : error ? DEALS_RETRY_MS : DEALS_REFRESH_MS;
      if (refresh && !pending && (attemptedAt === null || now - attemptedAt >= interval)) {
        attemptedAt = now;
        // Resolve outside the request. Listing requests and first paint never wait on the forum.
        pending = Promise.resolve().then(loader).then((result) => {
          deals = result;
          checkedAt = new Date(Date.now()).toISOString();
          error = null;
        }).catch((cause: unknown) => {
          error = (cause instanceof Error ? cause.message : "The deals feed is unavailable.").slice(0, 300);
        }).finally(() => { pending = null; });
      }
      return {
        sourceUrl: DEALS_URL, minLikes: MIN_LIKES, windowDays: 7,
        windowStart: new Date(now - WEEK_MS).toISOString(), windowEnd: new Date(now).toISOString(),
        checkedAt, attemptedAt: attemptedAt === null ? null : new Date(attemptedAt).toISOString(),
        nextCheckAt: attemptedAt === null ? null : new Date(attemptedAt + (error ? DEALS_RETRY_MS : DEALS_REFRESH_MS)).toISOString(),
        retryAt: attemptedAt === null ? null : new Date(attemptedAt + DEALS_MANUAL_RETRY_MS).toISOString(),
        refreshing: pending !== null,
        stale: checkedAt !== null && now - Date.parse(checkedAt) >= DEALS_REFRESH_MS,
        error, deals: qualifyingDeals(deals, now),
      };
    },
    async settled() { await pending; },
  };
}

export const dealsService = createDealsService();
