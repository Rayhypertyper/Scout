import { readFile, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

export const COLLECTION_URL = "https://drmersclub.com/collections/hoodies?filter.v.price.gte=0.00&filter.v.price.lte=130.00";
export const CHECK_INTERVAL_MS = 3 * 60 * 60_000;
export const RETRY_INTERVAL_MS = 15 * 60_000;
export const THRESHOLD_CENTS = 13_000;

const productSchema = z.object({
  title: z.string().min(1).max(300),
  url: z.url().refine((value) => {
    const url = new URL(value);
    return url.origin === "https://drmersclub.com" && /^\/products\/[a-z0-9-]+$/.test(url.pathname);
  }),
  priceCents: z.number().int().positive(),
  available: z.boolean(),
});
export type WatchedProduct = z.infer<typeof productSchema>;

const stateSchema = z.object({
  version: z.literal(1),
  checkedAt: z.iso.datetime().nullable(),
  attemptedAt: z.iso.datetime(),
  error: z.string().max(300).nullable(),
  products: z.array(productSchema).max(500),
});
export type PriceWatchState = z.infer<typeof stateSchema>;

export function priceWatchPath(root: string): string {
  return join(root, "output", "price-watch", "drmers-hoodies.json");
}

export async function readPriceWatchState(path: string): Promise<PriceWatchState | null> {
  try {
    const file = await readFile(path);
    if (file.length > 256 * 1024) return null;
    return stateSchema.parse(JSON.parse(file.toString("utf8")));
  } catch {
    return null;
  }
}

export async function writePriceWatchState(path: string, state: PriceWatchState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(stateSchema.parse(state)), { mode: 0o600 });
  await rename(temporary, path);
}

export function priceWatchSnapshot(state: PriceWatchState | null, now = Date.now()) {
  const products = state?.products ?? [];
  return {
    collectionUrl: COLLECTION_URL,
    currency: "CAD",
    thresholdCents: THRESHOLD_CENTS,
    intervalHours: 3,
    checkedAt: state?.checkedAt ?? null,
    nextCheckAt: state ? new Date(Date.parse(state.attemptedAt) + (state.error ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS)).toISOString() : null,
    stale: Boolean(state?.checkedAt && now - Date.parse(state.checkedAt) > CHECK_INTERVAL_MS + 10 * 60_000),
    error: state?.error ?? null,
    lowestPriceCents: products.length ? Math.min(...products.map((product) => product.priceCents)) : null,
    matches: products.filter((product) => product.priceCents < THRESHOLD_CENTS),
  };
}
