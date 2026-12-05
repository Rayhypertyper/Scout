import { load } from "cheerio";

export const DEALS_URL = "https://forums.redflagdeals.com/hot-deals-f9/?st=7&sk=tt&sd=d";
export const WEEK_MS = 7 * 24 * 60 * 60_000;
export const MIN_LIKES = 10;

export interface Deal {
  id: string;
  title: string;
  url: string;
  likes: number;
  postedAt: string;
  retailer: string | null;
  expired: boolean;
}

export function qualifyingDeals(deals: readonly Deal[], now = Date.now()): Deal[] {
  const unique = new Map<string, Deal>();
  for (const deal of deals) {
    const posted = Date.parse(deal.postedAt);
    if (Number.isFinite(posted) && posted >= now - WEEK_MS && posted <= now
      && Number.isSafeInteger(deal.likes) && deal.likes >= MIN_LIKES) unique.set(deal.id, deal);
  }
  return [...unique.values()].sort((a, b) => b.likes - a.likes || Date.parse(b.postedAt) - Date.parse(a.postedAt) || a.id.localeCompare(b.id));
}

/** Forum display dates are Toronto wall time; never use the server's local zone. */
export function forumDate(value: string): string | null {
  const text = value.trim().replace(/(\d)(?:st|nd|rd|th)\b/g, "$1");
  if (/^\d{10,13}$/.test(text)) {
    const date = new Date(Number(text) * (text.length === 10 ? 1000 : 1));
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const date = new Date(text);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  const match = /\b([A-Z][a-z]{2})\s+(\d{1,2}),?\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)\b/i.exec(text);
  if (!match) return null;
  const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[1]!.toLowerCase());
  const hour = Number(match[4]);
  if (month < 0 || hour < 1 || hour > 12 || Number(match[5]) > 59 || Number(match[2]) > 31) return null;
  const wall = Date.UTC(Number(match[3]), month, Number(match[2]), hour % 12 + (match[6]!.toLowerCase() === "pm" ? 12 : 0), Number(match[5]));
  let utc = wall;
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  for (let pass = 0; pass < 2; pass++) {
    const parts = Object.fromEntries(format.formatToParts(utc).map((part) => [part.type, part.value]));
    const rendered = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    utc += wall - rendered;
  }
  return new Date(utc).toISOString();
}

function forumUrl(href: string, base: string): URL {
  const url = new URL(href, base);
  if (url.origin !== "https://forums.redflagdeals.com" || url.username || url.password) throw new Error("The deals feed returned an unexpected link.");
  return url;
}

/** Only thread rows qualify; never infer likes or posting dates from reply counts. */
export function parseDealsPage(html: string, pageUrl = DEALS_URL): { deals: Deal[]; nextUrl: string | null } {
  const $ = load(html);
  const titles = $("a.topic_title_link, a.topictitle, .thread_title a[href], .topic-title a[href]");
  if (!titles.length) throw new Error("RedFlagDeals did not return a readable deal list.");
  const deals: Deal[] = [];
  const seen = new Set<string>();
  titles.each((_index, element) => {
    const link = $(element);
    const row = link.closest("li.topic, li.row, tr, .topic, .thread");
    if (!row.length || row.is(".sticky, .announcement") || row.find(".topic_type_sticky, .topic_type_announce").length) return;
    const url = forumUrl(link.attr("href") ?? "", pageUrl);
    const id = /-(\d+)\/?$/.exec(url.pathname)?.[1] ?? url.searchParams.get("t");
    if (!id || !/^\d+$/.test(id) || seen.has(id)) return;
    seen.add(id);
    url.hash = "";
    url.search = "";
    if (url.pathname === "/viewtopic.php") url.searchParams.set("t", id);
    const score = row.find("[data-likes], [data-score], .thread_score .total_count, .thread_votes .total_count, .thread_voting .total_count, .total_count, .topic_votes, .vote-count").first();
    const scoreText = (score.attr("data-likes") ?? score.attr("data-score") ?? score.text()).trim().replaceAll(",", "");
    // Missing/changed vote markup is an unavailable feed, never a fabricated zero.
    if (!/^[+-]?\d+$/.test(scoreText)) throw new Error("The deal likes could not be read. The source layout may have changed.");
    const likes = Number(scoreText);
    if (!Number.isSafeInteger(likes)) throw new Error("The deals feed returned an invalid like count.");
    const time = row.find("[data-topic-created], .first-post-time, .thread_date, .thread_time, .thread_meta time, .topic-poster time, time").first();
    const postedAt = forumDate(time.attr("data-topic-created") ?? time.attr("datetime") ?? time.attr("data-timestamp") ?? time.attr("title") ?? time.text());
    if (!postedAt) throw new Error("The original deal posting date could not be read.");
    const title = link.text().replace(/\s+/g, " ").trim();
    if (!title || title.length > 1000) throw new Error("The deals feed returned an invalid title.");
    const retailer = row.find(".thread_retailer, .retailer").first().text().trim() || /^\[([^\]]+)\]/.exec(title)?.[1] || null;
    deals.push({ id, title, url: url.href, likes, postedAt, retailer, expired: row.is(".expired, .topic_expired") || row.find(".expired, .topic_expired").length > 0 || /^\[expired\]/i.test(title) });
  });
  if (!deals.length) throw new Error("No dated deal threads could be read from RedFlagDeals.");
  const next = $("a[rel='next'], .pagination .next a, .pagination a.next, a.next-page").first().attr("href");
  let nextUrl: string | null = null;
  if (next) {
    const url = forumUrl(next, pageUrl);
    if (url.pathname !== "/hot-deals-f9/" && !/^\/hot-deals-f9-\d+\.html$/.test(url.pathname)) throw new Error("The deals feed returned an unexpected next page.");
    url.searchParams.set("st", "7");
    url.searchParams.set("sk", "tt");
    url.searchParams.set("sd", "d");
    nextUrl = url.href;
  }
  return { deals, nextUrl };
}

/** HTTP only. A partial scan is never published as a complete week's results. */
export async function fetchWeeklyDeals(fetchPage: typeof fetch = fetch): Promise<Deal[]> {
  const signal = AbortSignal.timeout(120_000);
  const visited = new Set<string>();
  const deals: Deal[] = [];
  let url: string | null = DEALS_URL;
  while (url) {
    if (visited.size >= 100 || visited.has(url)) throw new Error("The weekly deal scan did not finish. Please try again later.");
    visited.add(url);
    let response: Response;
    try {
      response = await fetchPage(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: "manual",
        headers: { Accept: "text/html", "User-Agent": "ScoutDeals/1.0 (weekly Hot Deals reader; cached for 30 minutes)" },
      });
    } catch (cause) {
      const error = cause instanceof Error ? cause : null;
      const detail = error?.cause && typeof error.cause === "object" && "code" in error.cause
        ? String(error.cause.code) : "";
      const reason = /ENOTFOUND|EAI_AGAIN/.test(detail) ? "Its address could not be resolved."
        : /TIMEOUT|ETIMEDOUT/.test(detail) || error?.name === "TimeoutError" || error?.name === "AbortError" ? "The connection timed out."
          : /CERT|TLS|SSL/.test(detail) ? "A secure connection could not be established."
            : "Check this computer’s internet connection and try again.";
      throw new Error(`Could not connect to RedFlagDeals. ${reason}`, { cause });
    }
    if (!response.ok) throw new Error(`RedFlagDeals returned HTTP ${response.status}. Please try again later.`);
    if (!response.body) throw new Error("RedFlagDeals returned an empty response.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 4 * 1024 * 1024) throw new Error("The deals page exceeded the size limit.");
      chunks.push(chunk);
    }
    const page = parseDealsPage(Buffer.concat(chunks).toString("utf8"), url);
    deals.push(...page.deals);
    url = page.nextUrl;
    if (url) await new Promise<void>((resolve) => { setTimeout(resolve, 300); });
  }
  return deals;
}
