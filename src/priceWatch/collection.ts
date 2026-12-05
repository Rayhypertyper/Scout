import { load } from "cheerio";

import { COLLECTION_URL, type WatchedProduct } from "./store.js";

/** Only consume collection cards: recommendations and crossed-out prices are not offers. */
export function parseCollectionPage(html: string): { products: WatchedProduct[]; nextUrl: string | null } {
  const $ = load(html);
  const collection = $("#CollectionAjaxContent");
  if (collection.length !== 1) throw new Error("The hoodie collection could not be read.");
  const cards = collection.find(".grid-product[data-product-handle]");
  if (!cards.length && !/no products|no matches|no results|nothing found/i.test(collection.text())) {
    throw new Error("The store returned an unrecognized collection page.");
  }
  const products: WatchedProduct[] = [];
  cards.each((_index, element) => {
    const card = $(element);
    const handle = card.attr("data-product-handle") ?? "";
    const title = card.find(".grid-product__title").first().text().replace(/\s+/g, " ").trim();
    const price = card.find(".grid-product__price--current .money").first().text().trim();
    const amount = /^\$([\d,]+\.\d{2})\s+CAD$/.exec(price)?.[1];
    if (!/^[a-z0-9-]+$/.test(handle) || !title || !amount) {
      throw new Error("A hoodie price could not be verified in CAD.");
    }
    const priceCents = Math.round(Number(amount.replaceAll(",", "")) * 100);
    if (!Number.isSafeInteger(priceCents) || priceCents <= 0) throw new Error("The store returned an invalid price.");
    products.push({
      title,
      url: `https://drmersclub.com/products/${handle}`,
      priceCents,
      available: !card.hasClass("grid-product--sold-out") && !card.hasClass("sold-out")
        && card.find(".drmers-quick-sizes__opt:not([disabled])").length > 0,
    });
  });
  const nextHref = collection.find('a[rel="next"], .pagination__next a, a.pagination__next, .pagination .next a').first().attr("href");
  let nextUrl: string | null = null;
  if (nextHref) {
    const next = new URL(nextHref, COLLECTION_URL);
    if (next.origin !== "https://drmersclub.com" || next.pathname !== "/collections/hoodies"
      || !/^\d+$/.test(next.searchParams.get("page") ?? "")) {
      throw new Error("The collection returned an unexpected next page.");
    }
    // Retain the exact collection/price/currency scope on every page.
    const scoped = new URL(COLLECTION_URL);
    scoped.searchParams.set("currency", "CAD");
    scoped.searchParams.set("page", next.searchParams.get("page")!);
    nextUrl = scoped.href;
  }
  return { products, nextUrl };
}

export async function fetchCollection(fetchPage: typeof fetch = fetch): Promise<WatchedProduct[]> {
  const signal = AbortSignal.timeout(45_000);
  const first = new URL(COLLECTION_URL);
  first.searchParams.set("currency", "CAD");
  let url: string | null = first.href;
  const visited = new Set<string>();
  const products = new Map<string, WatchedProduct>();
  while (url) {
    if (visited.has(url) || visited.size >= 10) throw new Error("The collection pagination did not finish.");
    visited.add(url);
    const response = await fetchPage(url, {
      signal,
      redirect: "error",
      headers: { Accept: "text/html", "User-Agent": "ScoutPriceWatch/1.0 (personal price monitor; every 3 hours)" },
    });
    if (!response.ok) throw new Error(`The store returned HTTP ${response.status}.`);
    if (!response.body) throw new Error("The store returned an empty response.");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 4 * 1024 * 1024) {
        await response.body.cancel().catch(() => undefined);
        throw new Error("The collection response exceeded the size limit.");
      }
      chunks.push(chunk);
    }
    const page = parseCollectionPage(Buffer.concat(chunks).toString("utf8"));
    for (const product of page.products) products.set(product.url, product);
    if (products.size > 500) throw new Error("The collection exceeded the product limit.");
    url = page.nextUrl;
  }
  return [...products.values()].sort((a, b) => a.priceCents - b.priceCents || a.title.localeCompare(b.title));
}
