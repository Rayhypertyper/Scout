import { readListingDestinations } from "../deduplication/destinations.js";
import { isAtLeastOneMonthLater, listingDuplicateCutoff } from "../deduplication/window.js";
import type { DatabaseSync } from "node:sqlite";

import { ensureAccountActionSchema, listingActionReadTable } from "./accountActions.js";

import { isSourceListingUrl, ListingIdentityCache, ListingIdentityIndex, providerJobIdentityKeys, type ListingIdentityInput } from "../deduplication/deduplicate.js";
import { listingHiringCyclesConflict } from "../deduplication/hiringCycle.js";
import { APPLICATION_STAGES } from "../domain/applicationStages.js";
import { InternshipSchema, type Internship } from "../domain/schemas.js";
import { parseLocation } from "../parsing/locations.js";
import { normalizeCompanyIdentity, normalizeIdentity, normalizeRoleIdentity, uniqueStrings } from "../utils/text.js";
import { extractJobId, isCompanyLandingUrl, normalizedJobUrl, organizationTokenFromUrl, employerJobIdentityKey } from "../utils/url.js";
import { sha256 } from "../utils/hash.js";

export type ListingAction = "applied" | "cant_fit";
export type ListingType = "internship" | "grind";

export interface ListingActionRecord {
  listingKey: string;
  listingType: ListingType;
  listingId: string;
  action: ListingAction;
  company: string;
  title: string;
  createdAt: string;
}

export function listingActionKey(listingType: ListingType, listingId: string): string {
  return `${listingType}:${listingId}`;
}

export interface ListingActionIdentity {
  identityKey: string;
  directJobIds: string[];
}

export interface StoredListingActionIdentity {
  listingKey: string;
  identityKey: string;
  directJobIds: string[];
  decision?: { action: ListingAction; createdAt: string };
}

export interface ListingActionContext {
  applicationUrl?: string | null;
  postingUrl?: string | null;
  jobId?: string | null;
  location?: string | null;
  internshipTerm?: string | null;
  internshipYear?: string | null;
}

/**
 * Fill action context from the server-owned listing payload when the browser
 * sends an incomplete request. This keeps the decision durable even when an
 * older dashboard bundle omitted the action button data attributes.
 */
export function mergeListingActionContext(
  context: ListingActionContext,
  internship?: Internship | null,
): ListingActionContext {
  return {
    applicationUrl: context.applicationUrl ?? internship?.applicationUrl ?? null,
    postingUrl: context.postingUrl ?? internship?.postingUrl ?? null,
    jobId: context.jobId ?? internship?.jobId ?? null,
    location: context.location ?? (internship && internship.location.length > 0 ? internship.location.join(" · ") : null),
  };
}

interface ListingActionContextRow {
  application_url: string | null;
  posting_url: string | null;
  job_id: string | null;
  location: string | null;
}

interface ListingActionIdentityRow {
  listing_key: string;
  identity_key: string;
  direct_job_ids_json: string;
  action: ListingAction;
  created_at: string;
}

function effectiveLocations(internship: Internship): Internship["normalizedLocations"] {
  return internship.normalizedLocations.map((location) => {
    const reparsed = parseLocation(location.raw);
    return {
      ...location,
      country: location.country ?? reparsed.country,
      provinceState: location.provinceState ?? reparsed.provinceState,
      city: location.city ?? reparsed.city,
      remote: location.remote || reparsed.remote,
      remoteScope: location.remoteScope ?? reparsed.remoteScope,
    };
  });
}

function internshipLocationKeys(internship: Internship): string[] {
  const normalized = effectiveLocations(internship)
    .filter(({ country, provinceState, city }) => Boolean(country || provinceState || city))
    .map(({ country, provinceState, city }) => [country, provinceState, city]
      .map((value) => normalizeIdentity(value ?? ""))
      .join("|"));
  return uniqueStrings(normalized);
}

function internshipLocationIdentity(internship: Internship): string {
  const normalized = effectiveLocations(internship).map((location) => [
    location.country,
    location.provinceState,
    location.city,
    location.remote ? location.remoteScope ?? "remote" : "onsite",
  ].map((value) => normalizeIdentity(value ?? "")).join("|")).filter(Boolean).sort();
  return normalized.length > 0 ? normalized.join(";") : internship.location.map(normalizeIdentity).sort().join("|");
}

function internshipCityLocationKeys(internship: Internship): string[] {
  return uniqueStrings(effectiveLocations(internship)
    .filter(({ country, city }) => Boolean(country && city))
    .map(({ country, city, remote, remoteScope }) => [
      country,
      city,
      remote ? remoteScope ?? "remote" : "onsite",
    ].map((value) => normalizeIdentity(value ?? "")).join("|")));
}

function actionJobIdAliases(jobIds: string[]): string[] {
  return uniqueStrings(jobIds.flatMap((id) => {
    const aliases = [id, id.replace(/(\d{3,})[-_]\d+$/, "$1")];
    // Workday can expose the same requisition as RQ225401, as
    // RQ225401-1, or embedded in a longer title slug. Keep the complete
    // value for safety, but also retain the stable requisition token so an
    // action taken from one source hides its Workday copy from another.
    for (const match of id.matchAll(/(?:^|[_-])((?:(?:jr|req|rq)[-_]?[a-z0-9]+|r[-_]?\d[a-z0-9]*)(?:_[a-z0-9]+)?)(?:[-_]\d+)?/gi)) {
      const token = match[1];
      if (token) aliases.push(token);
    }
    return aliases;
  }));
}

function isGenericListingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const path = url.pathname.replace(/\/+$/, "").toLocaleLowerCase() || "/";
    if (path === "/" || /\/(?:career|careers|jobs?|job-search|search)$/.test(path)) {
      return extractJobId(value) === null;
    }
    // Greenhouse's embedded application endpoint is a reusable form shell;
    // its token is the listing identity, not the URL path itself.
    return /\/embed\/job_app$/.test(path);
  } catch {
    return false;
  }
}

function embeddedListingJobId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "").toLocaleLowerCase();
    const token = parsed.searchParams.get("token");
    return /\/embed\/job_app$/.test(path) && token ? `embedded:${sha256(token).slice(0, 24)}` : null;
  } catch {
    return null;
  }
}

function embeddedListingJobIds(urls: string[]): string[] {
  return uniqueStrings(urls.map(embeddedListingJobId).filter((value): value is string => Boolean(value)));
}

function embeddedListingIdentities(url: string, directJobIds: string[]): ListingActionIdentity[] {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "").toLocaleLowerCase();
    if (!/\/embed\/job_app$/.test(path)) return [];
    const token = parsed.searchParams.get("token");
    if (!token) return [];
    const organization = normalizeIdentity(parsed.searchParams.get("for") ?? organizationTokenFromUrl(url));
    if (!organization) return [];
    // Do not persist the form token itself. A digest keeps the identity
    // stable across source copies without retaining a credential-like value.
    return [{
      identityKey: `embedded-job:${organization}|${sha256(token).slice(0, 24)}`,
      directJobIds,
    }];
  } catch {
    return [];
  }
}

function actionUrlIdentities(urls: string[], directJobIds: string[]): ListingActionIdentity[] {
  return urls.flatMap((url) => [
    ...(employerJobIdentityKey(url) ? [{ identityKey: employerJobIdentityKey(url)!, directJobIds }] : []),
    ...(isGenericListingUrl(url)
      ? []
      : (() => {
        try {
          return uniqueStrings([normalizedJobUrl(url), url]).map((identityUrl) => ({
            identityKey: `url:${identityUrl}`,
            directJobIds,
          }));
        } catch {
          return [];
        }
      })()),
    ...embeddedListingIdentities(url, directJobIds),
  ]);
}

function actionDirectJobIds(internship: Internship): string[] {
  const urls = [internship.applicationUrl, internship.postingUrl];
  const specificUrls = urls.filter((url) => !isGenericListingUrl(url) && !isSourceListingUrl(url));
  // A generic careers page or embedded form shell is not a requisition ID.
  // Treating an aggregator slug as a direct ID makes an otherwise identical
  // employer ATS copy look like a different job.
  return actionJobIdAliases(uniqueStrings([
    ...specificUrls.map((url) => extractJobId(url) ?? ""),
    ...(specificUrls.length > 0 && !urls.some(isSourceListingUrl) ? [internship.jobId ?? ""] : []),
    ...embeddedListingJobIds(urls),
  ].filter((id) => id.startsWith("embedded:") || /\d/.test(id)).map((id) => id.toLocaleLowerCase())));
}

function contextJobIds(context: ListingActionContext): string[] {
  const urls = [context.applicationUrl, context.postingUrl].filter((value): value is string => Boolean(value));
  return actionJobIdAliases(uniqueStrings([
    ...(!urls.some(isSourceListingUrl) ? [context.jobId ?? ""] : []),
    ...urls.filter((url) => !isSourceListingUrl(url)).map((url) => extractJobId(url) ?? ""),
  ].filter((id) => /\d/.test(id)).map((id) => id.toLocaleLowerCase())));
}

function contextUrlIdentities(context: ListingActionContext, directJobIds: string[]): ListingActionIdentity[] {
  const urls = [context.applicationUrl, context.postingUrl].filter((value): value is string => Boolean(value));
  return [
    ...actionUrlIdentities(urls, directJobIds),
    ...urls.flatMap((url) => {
      const token = organizationTokenFromUrl(url);
      return directJobIds.map((id) => ({ identityKey: `provider-job:${token}|${id}`, directJobIds }));
    }),
  ];
}

function contextFromRow(row: ListingActionContextRow): ListingActionContext {
  return {
    applicationUrl: row.application_url,
    postingUrl: row.posting_url,
    jobId: row.job_id,
    location: row.location,
  };
}

function hasActionContext(context: ListingActionContext): boolean {
  return Boolean(context.applicationUrl || context.postingUrl || context.jobId || context.location);
}

function actionProviderJobIdentityKeys(internship: Internship): string[] {
  const directJobIds = actionDirectJobIds(internship);
  return uniqueStrings([internship.applicationUrl, internship.postingUrl].flatMap((url) => {
    const token = organizationTokenFromUrl(url);
    return directJobIds.map((id) => `provider-job:${token}|${id}`);
  }).filter((value) => !value.endsWith("|")));
}

function uniqueActionIdentities(identities: ListingActionIdentity[]): ListingActionIdentity[] {
  const seen = new Set<string>();
  return identities.filter((identity) => {
    if (!identity.identityKey || seen.has(identity.identityKey)) return false;
    seen.add(identity.identityKey);
    return true;
  });
}

const POSTING_CONTEXT_PREFIX = "posting-context:";

function postingContextIdentity(input: ListingIdentityInput): ListingActionIdentity {
  return { identityKey: `${POSTING_CONTEXT_PREFIX}${JSON.stringify(input)}`, directJobIds: [] };
}

function readPostingContext(identity: ListingActionIdentity): ListingIdentityInput | null {
  if (!identity.identityKey.startsWith(POSTING_CONTEXT_PREFIX)) return null;
  try {
    const input = JSON.parse(identity.identityKey.slice(POSTING_CONTEXT_PREFIX.length)) as Record<string, unknown>;
    if (!input || typeof input !== "object") return null;
    if (["company", "title", "applicationUrl", "postingUrl", "jobId", "internshipTerm", "internshipYear"]
      .some((key) => input[key] !== undefined && input[key] !== null && typeof input[key] !== "string")) return null;
    if (input.location !== undefined && input.location !== null && typeof input.location !== "string"
      && !(Array.isArray(input.location) && input.location.every((value) => typeof value === "string"))) return null;
    return input;
  } catch { return null; }
}

function isAuthoritativeActionIdentity(identityKey: string): boolean {
  if (identityKey.startsWith("url:")) return !isGenericListingUrl(identityKey.slice("url:".length));
  return identityKey.startsWith("provider-job:")
    || identityKey.startsWith("workday-job:")
    || identityKey.startsWith("icims-job:")
    || identityKey.startsWith("embedded-job:");
}

function employerIdentityKeys(identities: readonly ListingActionIdentity[]): Set<string> {
  return new Set(identities.map(({ identityKey }) => identityKey).filter((key) => key.startsWith("workday-job:") || key.startsWith("icims-job:")));
}

function conflictingEmployerIdentities(left: Set<string>, right: Set<string>): boolean {
  return left.size > 0 && right.size > 0 && ![...left].some((key) => right.has(key));
}

/**
 * Identity aliases used for user decisions. These deliberately span source
 * URLs: a role found on a company page, an ATS, or an aggregator should share
 * a decision when the job identity is otherwise the same.
 */
export function internshipListingActionIdentities(internship: Internship): ListingActionIdentity[] {
  const company = normalizeCompanyIdentity(internship.company);
  const title = normalizeRoleIdentity(internship.title);
  const location = internshipLocationIdentity(internship);
  const directJobIds = actionDirectJobIds(internship);
  const identities: ListingActionIdentity[] = [
    postingContextIdentity({ company: internship.company, title: internship.title,
      applicationUrl: internship.applicationUrl, postingUrl: internship.postingUrl,
      jobId: internship.jobId, location: internship.location,
      internshipTerm: internship.internshipTerm, internshipYear: internship.internshipYear }),
    { identityKey: `role:${company}|${title}|${location}`, directJobIds },
    ...actionUrlIdentities([internship.applicationUrl, internship.postingUrl], directJobIds),
    ...internshipLocationKeys(internship).map((key) => ({
      identityKey: `role-location:${company}|${title}|${key}`,
      directJobIds,
    })),
    ...internshipCityLocationKeys(internship).map((key) => ({
      identityKey: `role-city:${company}|${title}|${key}`,
      directJobIds,
    })),
    ...uniqueStrings(internship.location.map(normalizeIdentity)).map((key) => ({
      identityKey: `role-location-raw:${company}|${title}|${key}`,
      directJobIds,
    })),
    ...uniqueStrings([
      ...providerJobIdentityKeys(internship),
      ...actionProviderJobIdentityKeys(internship),
    ]).map((key) => ({ identityKey: key, directJobIds })),
  ];
  if (!location) identities.push({ identityKey: `role-title:${company}|${title}|`, directJobIds });
  if (internship.jobId && /\d/.test(internship.jobId)) {
    for (const jobId of actionJobIdAliases([internship.jobId.toLocaleLowerCase()])) {
      identities.push({ identityKey: `job:${company}|${jobId}`, directJobIds });
    }
  }
  return uniqueActionIdentities(identities);
}

/** Best-effort aliases for a listing that is not stored as a full internship. */
export function basicListingActionIdentities(
  listingType: ListingType,
  listingId: string,
  company: string,
  title: string,
  context: ListingActionContext = {},
): ListingActionIdentity[] {
  const normalizedCompany = normalizeCompanyIdentity(company);
  const normalizedTitle = normalizeRoleIdentity(title);
  const directJobIds = contextJobIds(context);
  const contextLocation = normalizeIdentity(context.location ?? "");
  const parsedLocation = context.location ? parseLocation(context.location) : null;
  const contextCity = parsedLocation?.country && parsedLocation.city
    ? [parsedLocation.country, parsedLocation.city, parsedLocation.remote ? parsedLocation.remoteScope ?? "remote" : "onsite"]
      .map((value) => normalizeIdentity(value))
      .join("|")
    : null;
  const contextRoleLocation = parsedLocation && (parsedLocation.country || parsedLocation.provinceState || parsedLocation.city)
    ? [parsedLocation.country, parsedLocation.provinceState, parsedLocation.city, parsedLocation.remote ? parsedLocation.remoteScope ?? "remote" : "onsite"]
      .map((value) => normalizeIdentity(value ?? ""))
      .join("|")
    : contextLocation;
  return uniqueActionIdentities([
    postingContextIdentity({ company, title, ...context }),
    ...(contextRoleLocation
      ? [{ identityKey: `role:${normalizedCompany}|${normalizedTitle}|${contextRoleLocation}`, directJobIds }]
      : []),
    ...(contextLocation
      ? [{ identityKey: `role-location-raw:${normalizedCompany}|${normalizedTitle}|${contextLocation}`, directJobIds }]
      : [{ identityKey: `role-title:${normalizedCompany}|${normalizedTitle}|`, directJobIds }]),
    ...(contextCity ? [{ identityKey: `role-city:${normalizedCompany}|${normalizedTitle}|${contextCity}`, directJobIds }] : []),
    ...contextUrlIdentities(context, directJobIds),
    { identityKey: `listing:${listingType}:${listingId}`, directJobIds: [] },
  ]);
}

export function actionIdentitiesForListing(
  listingType: ListingType,
  listingId: string,
  company: string,
  title: string,
  internship?: Internship | null,
  context: ListingActionContext = {},
): ListingActionIdentity[] {
  const fullIdentities = listingType === "internship" && internship
    ? internshipListingActionIdentities(internship)
    : [];
  const contextIdentities = listingType !== "internship" || !internship || hasActionContext(context)
    ? basicListingActionIdentities(listingType, listingId, company, title, {
      ...context,
      internshipTerm: context.internshipTerm ?? internship?.internshipTerm ?? null,
      internshipYear: context.internshipYear ?? internship?.internshipYear ?? null,
    })
    : [];
  return uniqueActionIdentities([...fullIdentities, ...contextIdentities]);
}

export function listingActionIdentityMatches(
  internship: Internship,
  storedIdentities: StoredListingActionIdentity[],
): boolean {
  return compileListingActionMatcher(storedIdentities).matches(internship);
}

/**
 * Compile persisted decision identities into a lookup matcher.
 *
 * The legacy dashboard called `listingActionIdentityMatches` once for every
 * role while rebuilding a snapshot. That function intentionally accepts a
 * flat list and is useful for one-off checks, but it also rebuilds maps over
 * every action on every role. The server read path uses this compiled form so
 * each candidate identity only probes the matching identity bucket.
 */
export interface ListingActionMatcher {
  matches(internship: Internship, identities?: readonly ListingActionIdentity[], listingKey?: string): boolean;
}

export function compileListingActionMatcher(
  storedIdentities: readonly StoredListingActionIdentity[],
): ListingActionMatcher {
  const identitiesByKey = new Map<string, StoredListingActionIdentity[]>();
  const identitiesByListing = new Map<string, StoredListingActionIdentity[]>();
  for (const stored of storedIdentities) {
    const byKey = identitiesByKey.get(stored.identityKey) ?? [];
    byKey.push(stored);
    identitiesByKey.set(stored.identityKey, byKey);

    const byListing = identitiesByListing.get(stored.listingKey) ?? [];
    byListing.push(stored);
    identitiesByListing.set(stored.listingKey, byListing);
  }
  const employerKeysByListing = new Map<string, Set<string>>();
  const contextsByListing = new Map<string, ListingIdentityInput[]>();
  const postingIndex = new ListingIdentityIndex<string>(new ListingIdentityCache(), true, false);
  for (const [listingKey, identities] of identitiesByListing) {
    employerKeysByListing.set(listingKey, employerIdentityKeys(identities));
    const contexts = identities.flatMap((identity) => readPostingContext(identity) ?? []);
    contextsByListing.set(listingKey, contexts);
    const directContexts = contexts.filter((context) => [context.applicationUrl, context.postingUrl]
      .some((url) => url && !isSourceListingUrl(url) && !isCompanyLandingUrl(url)));
    for (const context of directContexts.length > 0 ? directContexts : contexts) postingIndex.add(listingKey, context);
  }

  return {
    matches(internship: Internship, identities?: readonly ListingActionIdentity[], listingKey?: string): boolean {
      if (identitiesByKey.size === 0) return false;
      const occurrenceAt = internship.availabilityStatus === "open" && internship.repostedAt
        ? Date.parse(internship.repostedAt) : null;
      const stillApplies = (key: string): boolean => {
        const decision = identitiesByListing.get(key)?.[0]?.decision;
        if (decision?.action === "applied" && occurrenceAt !== null
          && isAtLeastOneMonthLater(occurrenceAt, Date.parse(decision.createdAt))) return false;
        return !(contextsByListing.get(key) ?? []).some((context) => listingHiringCyclesConflict(context, internship));
      };
      if (listingKey && identitiesByListing.has(listingKey) && stillApplies(listingKey)) return true;
      if (postingIndex.find(internship, stillApplies) !== undefined) return true;
      const candidateIdentities = identities ?? internshipListingActionIdentities(internship);
      const candidateEmployerKeys = employerIdentityKeys(candidateIdentities);
      for (const candidate of candidateIdentities) {
        const matches = identitiesByKey.get(candidate.identityKey);
        if (!matches) continue;
        for (const stored of matches) {
          if (!stillApplies(stored.listingKey)) continue;
          if (conflictingEmployerIdentities(employerKeysByListing.get(stored.listingKey) ?? new Set(), candidateEmployerKeys)) continue;
          if (isAuthoritativeActionIdentity(stored.identityKey)) return true;
          // Descriptive role aliases are not posting identities. Preserve
          // distinct openings even if their company/title/location all agree.
        }
      }
      return false;
    },
  };
}

function withResolvedActionUrls(database: DatabaseSync, identities: StoredListingActionIdentity[]): StoredListingActionIdentity[] {
  const destinations = readListingDestinations(database);
  return identities.flatMap((identity) => {
    const context = readPostingContext(identity);
    if (context) {
      const applicationUrl = context.applicationUrl ? destinations.get(normalizedJobUrl(context.applicationUrl)) : null;
      const postingUrl = context.postingUrl ? destinations.get(normalizedJobUrl(context.postingUrl)) : null;
      if (applicationUrl || postingUrl) return [{ ...identity, ...postingContextIdentity({ ...context,
        ...(applicationUrl ? { applicationUrl } : {}), ...(postingUrl ? { postingUrl } : {}),
      }) }];
    }
    const destination = identity.identityKey.startsWith("url:")
      ? destinations.get(normalizedJobUrl(identity.identityKey.slice(4))) : null;
    return destination ? [identity, { ...identity, identityKey: `url:${destination}` }] : [identity];
  });
}

function mergeActionIdentitySnapshots(rebuilt: StoredListingActionIdentity[], persisted: StoredListingActionIdentity[]): StoredListingActionIdentity[] {
  const snapshots = new Set(persisted.filter((identity) => readPostingContext(identity) !== null).map((identity) => identity.listingKey));
  const seen = new Set<string>();
  return [...rebuilt.filter((identity) => !snapshots.has(identity.listingKey) || !readPostingContext(identity)), ...persisted]
    .filter((identity) => {
      const key = `${identity.listingKey}\u0000${identity.identityKey}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Read the durable identity projection without reparsing every action's
 * internship payload. The dashboard detail path uses this narrow projection;
 * the full matcher path below still rebuilds legacy aliases when necessary. */
export function readPersistedListingActionIdentities(database: DatabaseSync, userId?: string | null, appliedHistory = false): StoredListingActionIdentity[] {
  const statement = database.prepare(`
    SELECT p.listing_key, p.identity_key, p.direct_job_ids_json, a.action, a.created_at
    FROM ${listingActionReadTable(userId, true)} p
    JOIN ${listingActionReadTable(userId)} a ON a.listing_key = p.listing_key
    WHERE ${appliedHistory ? "a.action = 'applied'" : "a.created_at > @cutoff"}
  `);
  const rows = (appliedHistory ? statement.all() : statement.all({ cutoff: listingDuplicateCutoff() })) as unknown as ListingActionIdentityRow[];
  const storedIdentities = rows.flatMap((row) => {
    try {
      const parsed = JSON.parse(row.direct_job_ids_json) as unknown;
      const directJobIds = Array.isArray(parsed)
        ? actionJobIdAliases(parsed.filter((value): value is string => typeof value === "string"))
        : [];
      return [{ listingKey: row.listing_key, identityKey: row.identity_key, directJobIds,
        decision: { action: row.action, createdAt: row.created_at } }];
    } catch {
      return [];
    }
  });
  return withResolvedActionUrls(database, storedIdentities);
}

export function readListingActionIdentities(database: DatabaseSync, userId?: string | null, appliedHistory = false): StoredListingActionIdentity[] {
  const storedIdentities = readPersistedListingActionIdentities(database, userId, appliedHistory);
  // Rebuild every action's identities in memory as well as reading the
  // persisted aliases. The context columns are the durable fallback when a
  // listing row was merged, removed, or an older write stopped before its
  // alias rows were created.
  const statement = database.prepare(`
    SELECT a.listing_key, a.listing_type, a.listing_id, a.company, a.title,
           a.application_url, a.posting_url, a.job_id, a.location, a.action, a.created_at, i.payload_json
    FROM ${listingActionReadTable(userId)} a
    LEFT JOIN internships i ON i.id = a.listing_id
    WHERE ${appliedHistory ? "a.action = 'applied'" : "a.created_at > @cutoff"}
  `);
  const actionRows = (appliedHistory ? statement.all() : statement.all({ cutoff: listingDuplicateCutoff() })) as unknown as Array<{
    listing_key: string;
    listing_type: ListingType;
    listing_id: string;
    company: string;
    title: string;
    action: ListingAction;
    created_at: string;
    payload_json: string | null;
  } & ListingActionContextRow>;
  const rebuiltIdentities = actionRows.flatMap((row) => {
    let internship: Internship | null = null;
    try {
      if (row.payload_json) internship = InternshipSchema.parse(JSON.parse(row.payload_json));
    } catch {
      internship = null;
    }
    return actionIdentitiesForListing(
      row.listing_type,
      row.listing_id,
      row.company,
      row.title,
      internship,
      contextFromRow(row),
    ).map((identity) => ({ listingKey: row.listing_key, ...identity,
      decision: { action: row.action, createdAt: row.created_at } }));
  });
  return withResolvedActionUrls(database, mergeActionIdentitySnapshots(rebuiltIdentities, storedIdentities));
}

/**
 * Build the same matcher as readListingActionIdentities while yielding between
 * bounded SQLite pages. Dashboard refreshes can involve thousands of saved
 * actions; parsing each joined internship payload in one synchronous pass
 * otherwise blocks unrelated HTTP requests during a catalog rebuild.
 */
export async function readListingActionMatcherCooperatively(
  database: DatabaseSync,
  batchSize = 40,
  userId?: string | null,
): Promise<ListingActionMatcher> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batchSize must be a positive safe integer");
  }

  const storedIdentities: StoredListingActionIdentity[] = [];
  const cutoff = listingDuplicateCutoff();
  try {
    const firstPersistedPage = database.prepare(`
      SELECT p.rowid AS row_id, p.listing_key, p.identity_key, p.direct_job_ids_json, a.action, a.created_at
      FROM ${listingActionReadTable(userId, true)} p
      JOIN ${listingActionReadTable(userId)} a ON a.listing_key = p.listing_key
      WHERE a.created_at > @cutoff
      ORDER BY p.rowid
      LIMIT @limit
    `);
    const nextPersistedPage = database.prepare(`
      SELECT p.rowid AS row_id, p.listing_key, p.identity_key, p.direct_job_ids_json, a.action, a.created_at
      FROM ${listingActionReadTable(userId, true)} p
      JOIN ${listingActionReadTable(userId)} a ON a.listing_key = p.listing_key
      WHERE p.rowid > @after AND a.created_at > @cutoff
      ORDER BY p.rowid
      LIMIT @limit
    `);
    let afterRowId: number | null = null;
    while (true) {
      const rows = (afterRowId === null
        ? firstPersistedPage.all({ limit: batchSize, cutoff })
        : nextPersistedPage.all({ after: afterRowId, limit: batchSize, cutoff })) as unknown as Array<
          ListingActionIdentityRow & { row_id: number }
        >;
      if (rows.length === 0) break;
      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.direct_job_ids_json) as unknown;
          const directJobIds = Array.isArray(parsed)
            ? actionJobIdAliases(parsed.filter((value): value is string => typeof value === "string"))
            : [];
          storedIdentities.push({ listingKey: row.listing_key, identityKey: row.identity_key, directJobIds,
            decision: { action: row.action, createdAt: row.created_at } });
        } catch {
          // Ignore malformed legacy aliases just like the synchronous reader.
        }
      }
      const last = rows[rows.length - 1];
      if (!last) break;
      afterRowId = last.row_id;
      if (rows.length === batchSize) await new Promise<void>((resolve) => setImmediate(resolve));
      else break;
    }
  } catch {
    // Keep old databases readable when the identity projection is unavailable.
  }

  const rebuiltIdentities: StoredListingActionIdentity[] = [];
  try {
    const firstActionPage = database.prepare(`
      SELECT a.rowid AS row_id, a.listing_key, a.listing_type, a.listing_id, a.company, a.title,
             a.application_url, a.posting_url, a.job_id, a.location, a.action, a.created_at, i.payload_json
      FROM ${listingActionReadTable(userId)} a
      LEFT JOIN internships i ON i.id = a.listing_id
      WHERE a.created_at > @cutoff
      ORDER BY a.rowid
      LIMIT @limit
    `);
    const nextActionPage = database.prepare(`
      SELECT a.rowid AS row_id, a.listing_key, a.listing_type, a.listing_id, a.company, a.title,
             a.application_url, a.posting_url, a.job_id, a.location, a.action, a.created_at, i.payload_json
      FROM ${listingActionReadTable(userId)} a
      LEFT JOIN internships i ON i.id = a.listing_id
      WHERE a.rowid > @after AND a.created_at > @cutoff
      ORDER BY a.rowid
      LIMIT @limit
    `);
    let afterRowId: number | null = null;
    while (true) {
      const rows = (afterRowId === null
        ? firstActionPage.all({ limit: batchSize, cutoff })
        : nextActionPage.all({ after: afterRowId, limit: batchSize, cutoff })) as unknown as Array<{
          row_id: number;
          listing_key: string;
          listing_type: ListingType;
          listing_id: string;
          company: string;
          title: string;
          action: ListingAction;
          created_at: string;
          application_url: string | null;
          posting_url: string | null;
          job_id: string | null;
          location: string | null;
          payload_json: string | null;
        }>;
      if (rows.length === 0) break;
      for (const row of rows) {
        let internship: Internship | null = null;
        try {
          if (row.payload_json) internship = InternshipSchema.parse(JSON.parse(row.payload_json));
        } catch {
          internship = null;
        }
        rebuiltIdentities.push(...actionIdentitiesForListing(
          row.listing_type,
          row.listing_id,
          row.company,
          row.title,
          internship,
          contextFromRow(row),
        ).map((identity) => ({ listingKey: row.listing_key, ...identity,
          decision: { action: row.action, createdAt: row.created_at } })));
      }
      const last = rows[rows.length - 1];
      if (!last) break;
      afterRowId = last.row_id;
      if (rows.length === batchSize) await new Promise<void>((resolve) => setImmediate(resolve));
      else break;
    }
  } catch {
    // As in readDashboardActionMatcher, persisted aliases remain a fallback.
  }

  const identities = mergeActionIdentitySnapshots(rebuiltIdentities, storedIdentities);
  return compileListingActionMatcher(withResolvedActionUrls(database, identities));
}

export function readListingActionKeys(database: DatabaseSync): Set<string> {
  const rows = database.prepare("SELECT listing_key FROM listing_actions WHERE created_at > @cutoff").all({ cutoff: listingDuplicateCutoff() }) as unknown as Array<{ listing_key: string }>;
  return new Set(rows.map((row) => row.listing_key));
}

export function replaceListingActionIdentities(
  database: DatabaseSync,
  listingKey: string,
  listingType: ListingType,
  listingId: string,
  company: string,
  title: string,
  internship?: Internship | null,
  context: ListingActionContext = {},
  userId?: string,
): void {
  const table = userId === undefined ? "listing_action_identities" : "user_listing_action_identities";
  database.prepare(`DELETE FROM ${table} WHERE listing_key = @listingKey${userId === undefined ? "" : " AND user_id = @userId"}`)
    .run({ listingKey, ...(userId === undefined ? {} : { userId }) });
  const insert = database.prepare(`
    INSERT INTO ${table} (${userId === undefined ? "" : "user_id, "}listing_key, identity_key, direct_job_ids_json)
    VALUES (${userId === undefined ? "" : "@userId, "}@listingKey, @identityKey, @directJobIds)
  `);
  const identities = actionIdentitiesForListing(listingType, listingId, company, title, internship, context)
    .map((identity) => ({ listingKey, ...identity }));
  // Freeze known employer destinations into the decision itself. Expiring a
  // redirect lookup cache must not turn that decision back into an ambiguous copy.
  for (const identity of uniqueActionIdentities(withResolvedActionUrls(database, identities))) {
    insert.run({
      listingKey,
      ...(userId === undefined ? {} : { userId }),
      identityKey: identity.identityKey,
      directJobIds: JSON.stringify(identity.directJobIds),
    });
  }
}

/** Backfill aliases for decisions made before source-independent identities existed. */
export function backfillListingActionIdentities(database: DatabaseSync): void {
  backfillScopedListingActionIdentities(database);
  const accounts = database.prepare("SELECT DISTINCT user_id FROM user_listing_actions").all() as Array<{ user_id: string }>;
  for (const account of accounts) backfillScopedListingActionIdentities(database, account.user_id);
}

function backfillScopedListingActionIdentities(database: DatabaseSync, userId?: string): void {
  const actions = database.prepare(`
    SELECT a.listing_key, a.listing_type, a.listing_id, a.company, a.title,
           a.application_url, a.posting_url, a.job_id, a.location, i.payload_json
    FROM ${listingActionReadTable(userId)} a
    LEFT JOIN internships i ON i.id = a.listing_id
    WHERE NOT EXISTS (
      SELECT 1 FROM ${listingActionReadTable(userId, true)} p
      WHERE p.listing_key = a.listing_key AND p.identity_key LIKE 'posting-context:%'
    )
  `).all() as unknown as Array<{
    listing_key: string;
    listing_type: ListingType;
    listing_id: string;
    company: string;
    title: string;
    payload_json: string | null;
  } & ListingActionContextRow>;
  for (const action of actions) {
    let internship: Internship | null = null;
    try {
      if (action.payload_json) internship = InternshipSchema.parse(JSON.parse(action.payload_json));
    } catch {
      // Keep the best-effort fallback based on the action's stored company/title.
    }
    const context = mergeListingActionContext(contextFromRow(action), internship);
    database.prepare(`
      UPDATE ${userId === undefined ? "listing_actions" : "user_listing_actions"}
      SET application_url = COALESCE(application_url, @applicationUrl),
          posting_url = COALESCE(posting_url, @postingUrl),
          job_id = COALESCE(job_id, @jobId),
          location = COALESCE(location, @location)
      WHERE listing_key = @listingKey${userId === undefined ? "" : " AND user_id = @userId"}
    `).run({
      listingKey: action.listing_key,
      ...(userId === undefined ? {} : { userId }),
      applicationUrl: context.applicationUrl ?? null,
      postingUrl: context.postingUrl ?? null,
      jobId: context.jobId ?? null,
      location: context.location ?? null,
    });
    replaceListingActionIdentities(
      database,
      action.listing_key,
      action.listing_type,
      action.listing_id,
      action.company,
      action.title,
      internship,
      context,
      userId,
    );
  }
}

/** Create the action tables and add context columns to legacy databases. */
export function ensureListingActionSchema(database: DatabaseSync): void {
  database.exec(LISTING_ACTIONS_SCHEMA);
  const columns = database.prepare("PRAGMA table_info(listing_actions)").all() as unknown as Array<{ name: string }>;
  const migrations = [
    ["application_status", "TEXT NOT NULL DEFAULT 'pending' CHECK (application_status IN ('pending', 'accepted', 'rejected'))"],
    ["application_stage", `TEXT NOT NULL DEFAULT 'applied' CHECK (application_stage IN (${APPLICATION_STAGES.map((stage) => `'${stage}'`).join(", ")}))`],
    ["application_url", "TEXT"],
    ["posting_url", "TEXT"],
    ["job_id", "TEXT"],
    ["location", "TEXT"],
  ] as const;
  for (const [name, definition] of migrations) {
    if (!columns.some((column) => column.name === name)) {
      database.exec(`ALTER TABLE listing_actions ADD COLUMN ${name} ${definition}`);
    }
  }
  if (!columns.some((column) => column.name === "application_stage")) {
    database.exec(`
      UPDATE listing_actions
      SET application_stage = CASE application_status
        WHEN 'accepted' THEN 'offer'
        WHEN 'rejected' THEN 'rejected'
        ELSE 'applied'
      END
      WHERE application_stage = 'applied'
    `);
  }
  ensureAccountActionSchema(database);
}

export const LISTING_ACTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS listing_actions (
  listing_key TEXT PRIMARY KEY,
  listing_type TEXT NOT NULL CHECK (listing_type IN ('internship', 'grind')),
  listing_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('applied', 'cant_fit')),
  application_status TEXT NOT NULL DEFAULT 'pending' CHECK (application_status IN ('pending', 'accepted', 'rejected')),
  application_stage TEXT NOT NULL DEFAULT 'applied' CHECK (application_stage IN ('applied', 'oa', 'recruiter', 'interview', 'final', 'offer', 'rejected')),
  company TEXT NOT NULL,
  normalized_company TEXT NOT NULL,
  title TEXT NOT NULL,
  application_url TEXT,
  posting_url TEXT,
  job_id TEXT,
  location TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(listing_type, listing_id)
);

CREATE INDEX IF NOT EXISTS listing_actions_created_at_idx ON listing_actions(created_at);
CREATE INDEX IF NOT EXISTS listing_actions_company_idx ON listing_actions(normalized_company, action);

CREATE TABLE IF NOT EXISTS listing_action_identities (
  listing_key TEXT NOT NULL,
  identity_key TEXT NOT NULL,
  direct_job_ids_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (listing_key, identity_key)
);

CREATE INDEX IF NOT EXISTS listing_action_identities_key_idx ON listing_action_identities(identity_key);
`;
