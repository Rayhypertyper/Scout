import type { DatabaseSync } from "node:sqlite";

import { PERSONAL_LISTING_RETENTION_MS } from "../config/listingRetention.js";
import { providerJobIdentityKeys } from "../deduplication/deduplicate.js";
import { readListingDestinations } from "../deduplication/destinations.js";
import { InternshipSchema, type Internship } from "../domain/schemas.js";
import { parsePostingDate } from "../parsing/postingDate.js";
import { sha256 } from "../utils/hash.js";
import { isCompanyLandingUrl, normalizedJobUrl, safeCanonicalizeUrl } from "../utils/url.js";
import { compileListingActionMatcher, readListingActionIdentities } from "./actions.js";

export const EXPIRED_LISTING_SCHEMA = `
CREATE TABLE IF NOT EXISTS expired_listing_identities (
  identity_hash BLOB PRIMARY KEY,
  first_seen_ms INTEGER NOT NULL,
  previous_posted_ms INTEGER NOT NULL
) WITHOUT ROWID;
`;

interface ExpiredListing {
  first_seen_ms: number;
  previous_posted_ms: number;
}

function listingIdentityHashes(job: Internship, destinations: Map<string, string>): string[] {
  const urls = [job.applicationUrl, job.postingUrl].map(normalizedJobUrl);
  const resolved = urls.map((url) => destinations.get(url) ?? url);
  const source = normalizedJobUrl(job.sourceUrl);
  const listingUrls = [...urls, ...resolved].filter((url) => url !== source && !isCompanyLandingUrl(url));
  return [...new Set([
    `id:${job.id}`,
    ...listingUrls.map((url) => `url:${url}`),
    ...providerJobIdentityKeys(job),
    ...providerJobIdentityKeys({ ...job, applicationUrl: resolved[0]!, postingUrl: resolved[1]! }),
  ])].map(sha256);
}

export function findExpiredListing(database: DatabaseSync, job: Internship, destinations: Map<string, string>): ExpiredListing | undefined {
  const hashes = listingIdentityHashes(job, destinations).map((hash) => Buffer.from(hash, "hex"));
  return database.prepare(`
    SELECT first_seen_ms, previous_posted_ms FROM expired_listing_identities
    WHERE identity_hash IN (${hashes.map(() => "?").join(", ")})
    ORDER BY first_seen_ms DESC LIMIT 1
  `).get(...hashes) as ExpiredListing | undefined;
}

export function hasExpiredListingUrl(database: DatabaseSync, value: string): boolean {
  const url = safeCanonicalizeUrl(value);
  if (!url || isCompanyLandingUrl(url)) return false;
  const hash = Buffer.from(sha256(`url:${normalizedJobUrl(url)}`), "hex");
  return database.prepare("SELECT 1 FROM expired_listing_identities WHERE identity_hash = ?").get(hash) !== undefined;
}

export function expiredListingIdLookup(database: DatabaseSync): (listing: Pick<Internship, "id" | "discoveredAt">) => boolean {
  const lookup = database.prepare(`
    SELECT 1 FROM expired_listing_identities WHERE identity_hash = ?
      AND (first_seen_ms >= ? OR NOT EXISTS (SELECT 1 FROM internships WHERE id = ?))
  `);
  return ({ id, discoveredAt }) => {
    const firstSeen = Date.parse(discoveredAt);
    return lookup.get(Buffer.from(sha256(`id:${id}`), "hex"), Number.isFinite(firstSeen) ? firstSeen : null, id) !== undefined;
  };
}

/** Delete listing payloads within the caller's write transaction. */
export function expireUnappliedListings(database: DatabaseSync, now: number): number {
  const cutoff = now - PERSONAL_LISTING_RETENTION_MS;
  const rows = database.prepare(`
    SELECT id, first_seen_at, CASE WHEN json_valid(payload_json) THEN payload_json ELSE 'null' END AS payload_json
    FROM internships
    WHERE julianday(first_seen_at) < julianday(?)
  `).all(new Date(cutoff).toISOString()) as Array<{
    id: string;
    first_seen_at: string;
    payload_json: string;
  }>;
  if (rows.length === 0) return 0;

  const appliedIds = new Set(database.prepare(`
    SELECT CASE listing_type WHEN 'grind' THEN 'grind:' || listing_id ELSE listing_id END AS id
    FROM user_listing_actions WHERE action = 'applied'
    UNION SELECT CASE listing_type WHEN 'grind' THEN 'grind:' || listing_id ELSE listing_id END
    FROM listing_actions WHERE action = 'applied'
    UNION SELECT CASE listing_type WHEN 'grind' THEN 'grind:' || listing_id ELSE listing_id END
    FROM legacy_listing_actions_quarantine WHERE action = 'applied'
  `).all().map(({ id }) => id));
  const accounts = database.prepare("SELECT DISTINCT user_id FROM user_listing_actions WHERE action = 'applied'")
    .all() as Array<{ user_id: string }>;
  const matchers = [undefined, ...accounts.map(({ user_id }) => user_id)].map((userId) =>
    compileListingActionMatcher(readListingActionIdentities(database, userId, true)));
  const destinations = readListingDestinations(database, now);
  const remember = database.prepare(`
    INSERT INTO expired_listing_identities (identity_hash, first_seen_ms, previous_posted_ms) VALUES (?, ?, ?)
    ON CONFLICT(identity_hash) DO UPDATE SET first_seen_ms = excluded.first_seen_ms,
      previous_posted_ms = excluded.previous_posted_ms
    WHERE excluded.first_seen_ms > expired_listing_identities.first_seen_ms
  `);
  const deleteSightings = database.prepare("DELETE FROM listing_sightings WHERE internship_id = ?");
  const deleteListing = database.prepare("DELETE FROM internships WHERE id = ?");
  let deleted = 0;
  for (const row of rows) {
    if (appliedIds.has(row.id)) continue;
    const firstSeen = Date.parse(row.first_seen_at);
    if (!Number.isFinite(firstSeen) || firstSeen >= cutoff) continue;
    const job = InternshipSchema.safeParse(JSON.parse(row.payload_json)).data;
    if (job) {
      const applicationUrl = destinations.get(normalizedJobUrl(job.applicationUrl)) ?? job.applicationUrl;
      const postingUrl = destinations.get(normalizedJobUrl(job.postingUrl)) ?? job.postingUrl;
      const resolved = applicationUrl !== job.applicationUrl || postingUrl !== job.postingUrl
        ? { ...job, applicationUrl, postingUrl } : null;
      if (matchers.some((matcher) => matcher.matches(job) || (resolved !== null && matcher.matches(resolved)))) continue;
    }
    const previousPosted = parsePostingDate(job?.repostedAt ?? job?.employerPostingDate ?? job?.postingDate, firstSeen) ?? firstSeen;
    const hashes = job ? listingIdentityHashes({ ...job, id: row.id }, destinations) : [sha256(`id:${row.id}`)];
    for (const hash of hashes) remember.run(Buffer.from(hash, "hex"), firstSeen, previousPosted);
    deleteSightings.run(row.id);
    deleted += Number(deleteListing.run(row.id).changes);
  }
  return deleted;
}
