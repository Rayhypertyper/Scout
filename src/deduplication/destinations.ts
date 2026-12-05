import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { assertSafeHttpUrl, canonicalizeUrl, isAggregatorUrl, isCompanyLandingUrl, isGithubUrl, isVanshShortLink, isZapplyApplicationUrl, normalizedJobUrl, resolvePublicHostname } from "../utils/url.js";
import { LISTING_DESTINATION_CACHE_MS } from "./window.js";

export const LISTING_DESTINATIONS_SCHEMA = `CREATE TABLE IF NOT EXISTS listing_destinations (
  source_url TEXT PRIMARY KEY,
  destination_url TEXT NOT NULL,
  resolved_at TEXT NOT NULL
);`;

export function isOpaqueApplicationRedirect(value: string): boolean {
  if (isZapplyApplicationUrl(value)) return true;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    // GitHub internship lists publish go.vansh.nyc short links instead of the
    // employer posting; resolving them lets direct copies of a role merge.
    if (isVanshShortLink(value)) return true;
    return /^(?:www\.)?grind\.fyi$/i.test(url.hostname)
      && url.pathname === "/j" && Boolean(url.searchParams.get("t"));
  } catch { return false; }
}

/** One indexed lookup; readListingDestinations reads the whole table. */
function readListingDestination(database: DatabaseSync, source: string, now = Date.now()): string | undefined {
  try {
    const row = database.prepare("SELECT destination_url FROM listing_destinations WHERE source_url = ? AND resolved_at > ?")
      .get(normalizedJobUrl(source), new Date(now - LISTING_DESTINATION_CACHE_MS).toISOString()) as { destination_url: string } | undefined;
    return row ? normalizedJobUrl(row.destination_url) : undefined;
  } catch { return undefined; }
}

export function readListingDestinations(database: DatabaseSync, now = Date.now()): Map<string, string> {
  try {
    const rows = database.prepare("SELECT source_url, destination_url FROM listing_destinations WHERE resolved_at > ?")
      .all(new Date(now - LISTING_DESTINATION_CACHE_MS).toISOString()) as Array<{ source_url: string; destination_url: string }>;
    return new Map(rows.map((row) => [normalizedJobUrl(row.source_url), normalizedJobUrl(row.destination_url)]));
  } catch { return new Map(); }
}

export function readListingDestinationsAtPath(databasePath: string): Map<string, string> {
  if (!existsSync(databasePath)) return new Map();
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    return readListingDestinations(database);
  } catch {
    return new Map();
  } finally {
    database?.close();
  }
}

export function saveListingDestination(database: DatabaseSync, source: string, destination: string, now = Date.now()): void {
  const target = assertSafeHttpUrl(destination).toString();
  if (isAggregatorUrl(target) || isOpaqueApplicationRedirect(target) || isCompanyLandingUrl(target)) return;
  database.exec(LISTING_DESTINATIONS_SCHEMA);
  database.prepare(`INSERT INTO listing_destinations VALUES (?, ?, ?)
    ON CONFLICT(source_url) DO UPDATE SET destination_url = excluded.destination_url, resolved_at = excluded.resolved_at`)
    .run(normalizedJobUrl(source), normalizedJobUrl(target), new Date(now).toISOString());
}

/** Resolve a public application redirect's Location header only. Never load
 * the employer page, submit an application, or infer identity from a title.
 * Feed/document crawling retains its existing robots policy. */
export async function resolveOpaqueApplicationRedirect(
  value: string,
  databasePath: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!isOpaqueApplicationRedirect(value)) return value;
  let database: DatabaseSync | undefined;
  try {
    if (existsSync(databasePath)) {
      database = new DatabaseSync(databasePath);
      database.exec("PRAGMA busy_timeout = 30000");
      const cached = readListingDestination(database, value);
      if (cached) return cached;
    }
    let source = assertSafeHttpUrl(value);
    const timeout = AbortSignal.timeout(8_000);
    const visited = new Set<string>();
    for (let hop = 0; hop < 5; hop += 1) {
      if (visited.has(source.href)) return value;
      visited.add(source.href);
      await resolvePublicHostname(source.hostname);
      const response = await fetcher(source, {
        method: "HEAD", redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const location = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return value;
      const target = assertSafeHttpUrl(new URL(location, source).toString());
      if (isOpaqueApplicationRedirect(target.href)) {
        // Preserve the transport slash: Zapply first redirects /l/d/id to
        // /l/d/id/, and canonicalizing between requests would loop forever.
        source = target;
        continue;
      }
      const destination = canonicalizeUrl(target.href);
      if (isAggregatorUrl(destination) || isGithubUrl(destination) || isCompanyLandingUrl(destination)
        || target.pathname === "/") return value;
      if (database) saveListingDestination(database, value, destination);
      return destination;
    }
    return value;
  } catch {
    signal?.throwIfAborted();
    // A failed lookup is not evidence of a closed or duplicate posting.
    return value;
  } finally { database?.close(); }
}
