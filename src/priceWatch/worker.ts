import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fetchCollection } from "./collection.js";
import { CHECK_INTERVAL_MS, RETRY_INTERVAL_MS, priceWatchPath, readPriceWatchState, writePriceWatchState, type WatchedProduct } from "./store.js";

/** Separate launchd process. No crawler, dashboard, database, browser or .env imports. */
export async function checkPrices(
  path: string,
  options: { now?: number; fetchProducts?: () => Promise<WatchedProduct[]>; force?: boolean } = {},
): Promise<boolean> {
  const now = options.now ?? Date.now();
  const previous = await readPriceWatchState(path);
  // Calendar ticks also catch up after sleep. Most ticks only read this small
  // cache; successful store checks remain three hours apart, failed ones retry sooner.
  const interval = previous?.error ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS;
  // Allow small launchd timer/startup jitter so a few milliseconds cannot skip a cycle.
  if (!options.force && previous && now - Date.parse(previous.attemptedAt) < interval - 60_000) return false;
  const attemptedAt = new Date(now).toISOString();
  try {
    const products = await (options.fetchProducts ?? fetchCollection)();
    await writePriceWatchState(path, { version: 1, products, checkedAt: attemptedAt, attemptedAt, error: null });
  } catch (error) {
    await writePriceWatchState(path, {
      version: 1,
      products: previous?.products ?? [],
      checkedAt: previous?.checkedAt ?? null,
      attemptedAt,
      error: (error instanceof Error ? error.message : "Price check failed.").slice(0, 300),
    });
    return false;
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = priceWatchPath(resolve(process.env.INTERNSHIPMATIC_ROOT ?? process.cwd()));
  const checked = await checkPrices(path, { force: process.argv.includes("--force") });
  const state = await readPriceWatchState(path);
  if (checked || state?.error) console.log(`[PRICE WATCH] ${state?.error ?? `Checked ${state?.products.length ?? 0} hoodies.`}`);
  if (state?.error) process.exitCode = 1;
}
