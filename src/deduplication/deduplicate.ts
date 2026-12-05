import { earliestPostingDate } from "../parsing/postingDate.js";
import { isRecentListing } from "./window.js";
import { listingHiringCyclesConflict, listingRoleTitle, type HiringCycleInput } from "./hiringCycle.js";
import type { AnalyzedJob } from "../domain/types.js";
import type { Internship } from "../domain/schemas.js";
import { internshipContentHash } from "../classification/analyzeJob.js";
import { normalizeCompanyIdentity, normalizeIdentity, normalizeRoleIdentity, uniqueStrings } from "../utils/text.js";
import { canonicalizeUrl, extractJobId, isAggregatorUrl, isAtsUrl, isCompanyLandingUrl, normalizedJobUrl, organizationTokenFromUrl, employerJobIdentityKey } from "../utils/url.js";
import { parseLocation } from "../parsing/locations.js";
import { alignFieldEvidence } from "../llm/evidence.js";

/**
 * Minimal listing data available immediately after parsing a source listing.
 * It deliberately contains no detail-page-only fields, so callers can use the
 * identity helpers before deciding whether to fetch a full posting.
 */
export interface ListingIdentityInput extends HiringCycleInput {
  postingUrl?: string | null;
  applicationUrl?: string | null;
  url?: string | null;
  canonicalUrl?: string | null;
  provider?: string | null;
  sourceProvider?: string | null;
  ats?: string | null;
  company?: string | null;
  title?: string | null;
  location?: string | string[] | null;
  locations?: string[] | null;
  department?: string | null;
  team?: string | null;
  /** Provider/ATS ID extracted from a structured listing, when available. */
  externalJobId?: string | null;
  externalId?: string | null;
  jobId?: string | null;
}

export type ListingIdentityKind = "canonical-url" | "employer-job" | "provider-job" | "role-location";

export interface ListingIdentity {
  key: string;
  kind: ListingIdentityKind;
  provider: string | null;
  company: string;
  title: string;
  locations: string[];
  externalJobIds: string[];
}

function cleanProvider(value: string | null | undefined): string {
  return normalizeIdentity(value ?? "").replace(/\s+/g, "-");
}

function providerFromUrl(value: string): string {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./i, "").toLocaleLowerCase();
    if (/greenhouse\.io$/.test(host)) return "greenhouse";
    if (/lever\.co$/.test(host)) return "lever";
    if (/myworkdayjobs\.com$/.test(host)) return "workday";
    if (/ashbyhq\.com$/.test(host)) return "ashby";
    if (/smartrecruiters\.com$/.test(host)) return "smartrecruiters";
    if (/jobvite\.com$/.test(host)) return "jobvite";
    if (/icims\.com$/.test(host)) return "icims";
    if (/taleo\.net$/.test(host)) return "taleo";
    if (/eightfold\.ai$/.test(host)) return "eightfold";
    if (/github\.com$/.test(host) || /raw\.githubusercontent\.com$/.test(host)) return "github";
    return host;
  } catch {
    return "";
  }
}

function listingUrls(input: ListingIdentityInput): string[] {
  return uniqueStrings([
    input.canonicalUrl ?? "",
    input.url ?? "",
    input.postingUrl ?? "",
    input.applicationUrl ?? "",
  ].filter(Boolean).flatMap((value) => {
    try {
      return [canonicalizeUrl(value), normalizedJobUrl(value)];
    } catch {
      return [];
    }
  }));
}

function listingLocations(input: ListingIdentityInput): string[] {
  const rawValues = uniqueStrings([
    ...(input.locations ?? []),
    ...(Array.isArray(input.location) ? input.location : [input.location ?? ""]),
  ].flatMap((value) => value.split(/\s*(?:\||;|\n| • )\s*/))
    .map((value) => value.trim())
    .filter(Boolean));
  const aliases = rawValues.flatMap((raw) => {
    const normalized = normalizeIdentity(raw);
    const parsed = parseLocation(raw);
    const structured = [parsed.country, parsed.provinceState, parsed.city]
      .filter(Boolean)
      .map((value) => normalizeIdentity(value ?? ""));
    const country = normalizeIdentity(parsed.country ?? "");
    const city = normalizeIdentity(parsed.city ?? "");
    const state = normalizeIdentity(parsed.provinceState ?? "");
    return [
      normalized,
      ...(structured.length > 0 ? [structured.join("|")] : []),
      ...(country && city ? [`${country}|${city}`, `${country}|${state}|${city}`] : []),
      ...(!country && city ? [`unknown|${city}`] : []),
    ];
  });
  return uniqueStrings(aliases).filter(Boolean);
}

function listingProvider(input: ListingIdentityInput, urls: string[]): string | null {
  const explicit = cleanProvider(input.provider ?? input.sourceProvider ?? input.ats);
  if (explicit) return explicit;
  const inferred = urls.map(providerFromUrl).find(Boolean);
  return inferred || null;
}

function listingCompany(input: ListingIdentityInput): string {
  return normalizeCompanyIdentity(input.company ?? "");
}

function listingTitle(input: ListingIdentityInput): string {
  return normalizeRoleIdentity(input.title ?? "");
}

/** These IDs belong to a discovery service, not to the employer's requisition. */
export function isSourceListingUrl(value: string): boolean {
  try {
    return isAggregatorUrl(value)
      || /(?:^|\.)(?:csjobs\.ca|grind\.fyi|earlycareerradar\.com)$/i.test(new URL(value).hostname);
  } catch { return false; }
}

export function hasOnlySourceListingUrls(input: ListingIdentityInput): boolean {
  const urls = listingUrls(input);
  return urls.length > 0 && urls.every(isSourceListingUrl);
}

/** Source copies require the same role and city; country-only overlap is too broad. */
function roleLocationKeys(input: ListingIdentityInput): string[] {
  const values = [
    ...(input.locations ?? []),
    ...(Array.isArray(input.location) ? input.location : [input.location ?? ""]),
  ];
  return uniqueStrings(values.flatMap((value) => {
    const parsed = parseLocation(value);
    if (parsed.city) return [`city:${normalizeIdentity(parsed.country ?? "")}|${normalizeIdentity(parsed.city)}`];
    if (parsed.remote && parsed.country) return [`remote:${normalizeIdentity(parsed.country)}|${normalizeIdentity(parsed.remoteScope ?? "")}`];
    return [];
  }));
}

function sameRoleCopy(left: ListingIdentityInput, right: ListingIdentityInput, cache?: ListingIdentityCache): boolean {
  const a = cache?.preparedFor(left);
  const b = cache?.preparedFor(right);
  const company = a?.descriptor.company ?? listingCompany(left);
  const title = a?.roleTitle ?? listingRoleTitle(left);
  if (!company || company !== (b?.descriptor.company ?? listingCompany(right))
    || !title || title !== (b?.roleTitle ?? listingRoleTitle(right))) return false;
  const studentRole = /\b(?:internship|intern|co[ -]?op|student)\b/i;
  if (studentRole.test(left.title ?? "") !== studentRole.test(right.title ?? "")) return false;
  return sameLocation(a?.roleLocations ?? roleLocationKeys(left), b?.roleLocations ?? roleLocationKeys(right));
}

/** Slugs derived from a role title are not requisition evidence. Exact URLs
 * still identify postings whose providers use non-numeric opaque IDs. */
function isRequisitionId(value: string): boolean {
  return /^(?:\d+|(?:jr|req|rq|r)[-_]?\d[a-z0-9_-]*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value.replace(/\s+/g, "-"));
}

function listingExternalIds(input: ListingIdentityInput, urls: string[]): string[] {
  const explicit = [input.externalJobId, input.externalId, input.jobId]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => normalizeIdentity(value));
  const extracted = urls.filter((url) => !isSourceListingUrl(url) && !isCompanyLandingUrl(url))
    .map((url) => extractJobId(url))
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => normalizeIdentity(value));
  return uniqueStrings(extracted.length > 0 ? extracted
    : urls.length === 0 || urls.some((url) => !isSourceListingUrl(url) && !isCompanyLandingUrl(url)) ? explicit : []).filter(Boolean);
}

function listingDescriptor(input: ListingIdentityInput, urls = listingUrls(input)): Omit<ListingIdentity, "key" | "kind"> {
  return {
    provider: listingProvider(input, urls),
    company: listingCompany(input),
    title: listingTitle(input),
    locations: listingLocations(input),
    externalJobIds: listingExternalIds(input, urls),
  };
}

/**
 * Return stable, cheap identity aliases for a listing. Canonical URL aliases
 * include the posting/application form relationship; provider IDs are scoped
 * by provider and company; role-location is only a fallback when no URL/ID is
 * available. Consumers should use `listingIdentityMatches` for pair matching
 * when distinct direct requisitions must be protected.
 */
export function listingIdentityKeys(input: ListingIdentityInput): ListingIdentity[] {
  const urls = listingUrls(input);
  return preparedListingIdentityKeys(urls, listingDescriptor(input, urls));
}

function preparedListingIdentityKeys(
  urls: string[],
  descriptor: Omit<ListingIdentity, "key" | "kind">,
): ListingIdentity[] {
  const identities: ListingIdentity[] = [];
  for (const url of urls) identities.push({ key: `url:${url}`, kind: "canonical-url", ...descriptor });
  for (const key of uniqueStrings(urls.flatMap((url) => employerJobIdentityKey(url) ?? []))) {
    identities.push({ key, kind: "employer-job", ...descriptor });
  }
  if (descriptor.provider && descriptor.company && descriptor.externalJobIds.length > 0) {
    for (const id of descriptor.externalJobIds) {
      identities.push({
        key: `provider-job:${descriptor.provider}|${descriptor.company}|${id}`,
        kind: "provider-job",
        ...descriptor,
      });
    }
  }
  // Require a location for role fallback. A missing location is not evidence
  // that two otherwise-identical requisitions are the same posting.
  if (descriptor.company && descriptor.title && descriptor.locations.length > 0) {
    identities.push({
      key: `role-location:${descriptor.company}|${descriptor.title}|${descriptor.locations.toSorted().join(";")}`,
      kind: "role-location",
      ...descriptor,
    });
  }
  return identities;
}

export function listingIdentityKey(input: ListingIdentityInput): string | null {
  return listingIdentityKeys(input)[0]?.key ?? null;
}

function listingIdentityInputFromInternship(job: Internship): ListingIdentityInput {
  return {
    postingUrl: job.postingUrl,
    applicationUrl: job.applicationUrl,
    provider: job.sources[0] ? providerFromUrl(job.sources[0]) : null,
    company: job.company,
    title: job.title,
    locations: [
      ...job.location,
      ...job.normalizedLocations.map((location) => [location.city, location.provinceState, location.country].filter(Boolean).join(", ")),
    ],
    jobId: job.jobId,
    internshipTerm: job.internshipTerm,
    internshipYear: job.internshipYear,
  };
}

function sameLocation(left: string[], right: string[]): boolean {
  if (left.length === 0 || right.length === 0) return false;
  return left.some((value) => right.includes(value));
}

/** Pair-safe matching for pre-detail and post-detail deduplication. */
export function listingIdentityMatches(left: ListingIdentityInput, right: ListingIdentityInput, cache?: ListingIdentityCache): boolean {
  if (listingHiringCyclesConflict(left, right)) return false;
  const preparedLeft = cache?.preparedFor(left);
  const preparedRight = cache?.preparedFor(right);
  const leftKeys = preparedLeft?.keys ?? listingIdentityKeys(left);
  const rightKeys = preparedRight?.keys ?? listingIdentityKeys(right);
  const rightUrls = preparedRight?.canonicalUrls ?? new Set(rightKeys
    .filter(({ kind, key }) => kind === "canonical-url"
      && !isCompanyLandingUrl(key.slice("url:".length)))
    .map(({ key }) => key));
  const leftUrls = preparedLeft?.canonicalUrls ?? new Set(leftKeys
    .filter(({ kind, key }) => kind === "canonical-url" && !isCompanyLandingUrl(key.slice("url:".length)))
    .map(({ key }) => key));
  if ([...leftUrls].some((key) => rightUrls.has(key))) return true;

  const leftEmployerKeys = leftKeys.filter(({ kind }) => kind === "employer-job");
  const rightEmployerKeys = new Set(rightKeys.filter(({ kind }) => kind === "employer-job").map(({ key }) => key));
  if (leftEmployerKeys.some(({ key }) => rightEmployerKeys.has(key))) return true;
  if (leftEmployerKeys.length > 0 && rightEmployerKeys.size > 0) return false;

  const a = preparedLeft?.descriptor ?? listingDescriptor(left);
  const b = preparedRight?.descriptor ?? listingDescriptor(right);
  const aIds = new Set(a.externalJobIds);
  const bIds = new Set(b.externalJobIds);
  const sharedIds = [...aIds].filter((id) => isRequisitionId(id) && bIds.has(id));
  const sameProvider = Boolean(a.provider && b.provider && a.provider === b.provider);
  const sameCompany = Boolean(a.company && b.company && a.company === b.company);
  if (sharedIds.length > 0 && sameProvider && sameCompany) return true;
  // A source-specific company URL and its ATS copy can expose the same
  // numeric requisition under different provider hosts. Require the complete
  // role/location descriptor as an additional guard before accepting that
  // cross-provider alias.
  if (
    sharedIds.length > 0
    && sameCompany
    && a.title
    && a.title === b.title
    && sameLocation(a.locations, b.locations)
  ) return true;

  return false;
}

/** Presentation/decision matching can group unresolved source copies without
 * deleting the underlying records or losing a subsequently resolved URL. */
export function listingCopiesMatch(left: ListingIdentityInput, right: ListingIdentityInput, cache?: ListingIdentityCache): boolean {
  if (listingIdentityMatches(left, right, cache)) return true;
  if (listingHiringCyclesConflict(left, right)) return false;
  const a = cache?.preparedFor(left);
  const b = cache?.preparedFor(right);
  return ((a?.sourceOnly ?? hasOnlySourceListingUrls(left)) || (b?.sourceOnly ?? hasOnlySourceListingUrls(right)))
    && (a ? a.canonicalUrls.size > 0 : listingUrls(left).some((url) => !isCompanyLandingUrl(url)))
    && (b ? b.canonicalUrls.size > 0 : listingUrls(right).some((url) => !isCompanyLandingUrl(url)))
    && sameRoleCopy(left, right, cache);
}

/** Superset of the aliases that can satisfy listingIdentityMatches. */
function listingMatchBuckets(candidate: ListingIdentityInput, cache?: ListingIdentityCache): string[] {
  const prepared = cache?.preparedFor(candidate);
  const urls = prepared ? [...prepared.canonicalUrls].map((key) => key.slice("url:".length))
    : listingUrls(candidate).filter((url) => !isCompanyLandingUrl(url));
  const descriptor = prepared?.descriptor ?? listingDescriptor(candidate);
  const roleTitle = prepared?.roleTitle ?? listingRoleTitle(candidate);
  return [
    ...urls.map((url) => `url:${url}`),
    ...urls.flatMap((url) => employerJobIdentityKey(url) ?? []),
    ...(descriptor.company ? descriptor.externalJobIds.map((id) =>
      JSON.stringify(["id", descriptor.company, id])) : []),
    ...(descriptor.company && roleTitle ? (prepared?.roleLocations ?? roleLocationKeys(candidate)).map((location) =>
      `role-copy:${JSON.stringify([descriptor.company, roleTitle, location])}`) : []),
  ];
}

interface PreparedListingIdentity {
  keys: ListingIdentity[];
  descriptor: Omit<ListingIdentity, "key" | "kind">;
  canonicalUrls: Set<string>;
  sourceOnly: boolean;
  roleTitle: string;
  roleLocations: string[];
}

/** Reuse identity work only for immutable inputs, such as a dashboard catalog.
 * Keep this cache with that catalog; mutable crawler records use the uncached index.
 */
export class ListingIdentityCache {
  private readonly prepared = new WeakMap<ListingIdentityInput, PreparedListingIdentity>();
  private readonly buckets = new WeakMap<ListingIdentityInput, string[]>();
  private readonly pairs = new WeakMap<ListingIdentityInput, WeakMap<ListingIdentityInput, boolean>>();
  private readonly copyPairs = new WeakMap<ListingIdentityInput, WeakMap<ListingIdentityInput, boolean>>();

  public constructor(private readonly stored?: ListingIdentityCache, private readonly query?: ListingIdentityInput) {}

  /** Retain immutable stored descriptors while recomputing a mutable query. */
  public forQuery(identity: ListingIdentityInput): ListingIdentityCache {
    return new ListingIdentityCache(this, identity);
  }

  public preparedFor(identity: ListingIdentityInput): PreparedListingIdentity {
    if (this.stored && identity !== this.query) return this.stored.preparedFor(identity);
    let prepared = this.prepared.get(identity);
    if (!prepared) {
      const urls = listingUrls(identity);
      const descriptor = listingDescriptor(identity, urls);
      const keys = preparedListingIdentityKeys(urls, descriptor);
      prepared = {
        keys,
        descriptor,
        canonicalUrls: new Set(keys.filter(({ kind, key }) => kind === "canonical-url"
          && !isCompanyLandingUrl(key.slice("url:".length))).map(({ key }) => key)),
        sourceOnly: urls.length > 0 && urls.every(isSourceListingUrl),
        roleTitle: listingRoleTitle(identity),
        roleLocations: roleLocationKeys(identity),
      };
      this.prepared.set(identity, prepared);
    }
    return prepared;
  }

  public bucketsFor(identity: ListingIdentityInput): string[] {
    if (this.stored && identity !== this.query) return this.stored.bucketsFor(identity);
    let keys = this.buckets.get(identity);
    if (!keys) {
      keys = listingMatchBuckets(identity, this);
      this.buckets.set(identity, keys);
    }
    return keys;
  }

  public matches(left: ListingIdentityInput, right: ListingIdentityInput, includeSourceCopies = false): boolean {
    const cache = includeSourceCopies ? this.copyPairs : this.pairs;
    let pairs = cache.get(left);
    const cached = pairs?.get(right);
    if (cached !== undefined) return cached;
    const result = includeSourceCopies ? listingCopiesMatch(left, right, this) : listingIdentityMatches(left, right, this);
    if (!pairs) {
      pairs = new WeakMap();
      cache.set(left, pairs);
    }
    pairs.set(right, result);
    return result;
  }
}

/** Narrow pair-safe matching to relevant aliases, preserving insertion order. */
export class ListingIdentityIndex<T> {
  private readonly buckets = new Map<string, number[]>();
  private readonly records: Array<{ value: T; identity: ListingIdentityInput }> = [];

  public constructor(
    private readonly cache?: ListingIdentityCache,
    private readonly includeSourceCopies = false,
    private readonly cacheQueryIdentities = true,
  ) {}

  private keysFor(identity: ListingIdentityInput, cache: ListingIdentityCache | undefined, query: boolean): string[] {
    const keys = cache?.bucketsFor(identity) ?? listingMatchBuckets(identity);
    let sourceOnly: boolean | undefined;
    return keys.flatMap((key) => {
      if (!key.startsWith("role-copy:")) return [key];
      if (!this.includeSourceCopies) return [];
      sourceOnly ??= cache?.preparedFor(identity).sourceOnly ?? hasOnlySourceListingUrls(identity);
      // Descriptive aliases can match only if one side is a source copy.
      // Distinct direct requisitions never need an all-pairs title/city scan.
      if (query) return sourceOnly ? [`source:${key}`, `direct:${key}`] : [`source:${key}`];
      return [`${sourceOnly ? "source" : "direct"}:${key}`];
    });
  }

  public add(value: T, identity: ListingIdentityInput): void {
    const index = this.records.length;
    this.records.push({ value, identity });
    for (const key of this.keysFor(identity, this.cache, false)) {
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(index);
      else this.buckets.set(key, [index]);
    }
  }

  public find(identity: ListingIdentityInput, eligible: (value: T) => boolean = () => true): T | undefined {
    const cache = this.cache && !this.cacheQueryIdentities ? this.cache.forQuery(identity) : this.cache;
    const keys = this.keysFor(identity, cache, true);
    const possible = new Set(keys.flatMap((key) => this.buckets.get(key) ?? []));
    for (const index of [...possible].sort((a, b) => a - b)) {
      const record = this.records[index]!;
      if (eligible(record.value) && (cache?.matches(record.identity, identity, this.includeSourceCopies)
        ?? (this.includeSourceCopies ? listingCopiesMatch(record.identity, identity)
          : listingIdentityMatches(record.identity, identity)))) return record.value;
    }
    return undefined;
  }
}

/** Deduplicate lightweight candidates before detail retrieval. */
export function deduplicateListings<T extends ListingIdentityInput>(listings: T[]): T[] {
  const records: T[] = [];
  const index = new ListingIdentityIndex<T>();
  for (const candidate of listings) {
    if (index.find(candidate) !== undefined) continue;
    records.push(candidate);
    index.add(candidate, candidate);
  }
  return records;
}

export const dedupeListings = deduplicateListings;
export const buildListingIdentities = listingIdentityKeys;
export const canonicalListingIdentity = listingIdentityKey;
export const listingIdentitiesMatch = listingIdentityMatches;
export const deduplicateListingCandidates = deduplicateListings;

function locationIdentity(job: Internship): string {
  const normalized = job.normalizedLocations.map((location) => [
    location.country,
    location.provinceState,
    location.city,
    location.remote ? location.remoteScope ?? "remote" : "onsite",
  ].map((value) => normalizeIdentity(value ?? "")).join("|")).filter(Boolean).sort();
  return normalized.length > 0
    ? normalized.join(";")
    : job.location.map(normalizeIdentity).sort().join("|");
}

function primaryLocationKeys(job: Internship): string[] {
  return uniqueStrings(job.normalizedLocations
    .filter(({ country, provinceState, city }) => Boolean(country || provinceState || city))
    .map(({ country, provinceState, city }) => [country, provinceState, city]
      .map((value) => normalizeIdentity(value ?? ""))
      .join("|")));
}

function hasAggregatorSurface(job: Internship): boolean {
  return isSourceListingUrl(job.applicationUrl) || isSourceListingUrl(job.postingUrl);
}

function mergeQualificationDetails(
  primary: Internship["qualificationDetails"],
  secondary: Internship["qualificationDetails"],
  preferPrimarySponsorship: boolean,
): Internship["qualificationDetails"] {
  const left = primary ?? {};
  const right = secondary ?? {};
  const sponsorshipSource = preferPrimarySponsorship ? left : right;
  const choose = <T>(a: T | undefined, b: T | undefined, unknownValue: T): T => (
    a === undefined || a === unknownValue ? (b === undefined ? unknownValue : b) : a
  );
  return {
    graduationYears: uniqueStrings([...(left.graduationYears ?? []), ...(right.graduationYears ?? [])].map(String)).map(Number),
    graduationYearRange: left.graduationYearRange ?? right.graduationYearRange ?? null,
    expectedGraduation: choose(left.expectedGraduation, right.expectedGraduation, null),
    yearOfStudy: uniqueStrings([...(left.yearOfStudy ?? []), ...(right.yearOfStudy ?? [])]),
    firstYearEligible: choose(left.firstYearEligible, right.firstYearEligible, "unknown"),
    upperYearRequired: choose(left.upperYearRequired, right.upperYearRequired, "unknown"),
    upperYearRequirement: choose(left.upperYearRequirement, right.upperYearRequirement, null),
    degreeRequirements: uniqueStrings([...(left.degreeRequirements ?? []), ...(right.degreeRequirements ?? [])]),
    workAuthorization: choose(left.workAuthorization, right.workAuthorization, "unknown"),
    // Sponsorship is posting policy that may change on recrawl. Prefer the
    // newest source even when it reports unknown, rather than pinning a stale
    // available/unavailable value forever.
    sponsorship: sponsorshipSource.sponsorship ?? "unknown",
    studentStatusRequirement: choose(left.studentStatusRequirement, right.studentStatusRequirement, "unknown"),
    enrollmentRequirement: choose(left.enrollmentRequirement, right.enrollmentRequirement, "unknown"),
    returningToSchoolRequirement: choose(left.returningToSchoolRequirement, right.returningToSchoolRequirement, "unknown"),
    conflicts: [
      ...(left.conflicts ?? []),
      ...(right.conflicts ?? []),
    ].filter((conflict) => conflict.key !== "sponsorship")
      .concat((sponsorshipSource.conflicts ?? []).filter((conflict) => conflict.key === "sponsorship"))
      .filter((conflict, index, values) => values.findIndex((candidate) => candidate.key === conflict.key
      && JSON.stringify(candidate.evidence) === JSON.stringify(conflict.evidence)) === index),
    locationModality: choose(left.locationModality, right.locationModality, "unknown"),
    applicationUrl: choose(left.applicationUrl, right.applicationUrl, null),
    deadline: choose(left.deadline, right.deadline, null),
    evidence: uniqueStrings([...(left.evidence ?? []), ...(right.evidence ?? [])]),
  };
}

export function directProviderJobIds(job: Internship): string[] {
  if (hasAggregatorSurface(job)) return [];
  return uniqueStrings([
    extractJobId(job.applicationUrl) ?? "",
    extractJobId(job.postingUrl) ?? "",
    job.jobId ?? "",
  ].filter((id) => /\d/.test(id)).map((id) => id.toLocaleLowerCase()));
}

export function conflictingDirectJobIds(left: Internship, right: Internship): boolean {
  const leftEmployer = [left.applicationUrl, left.postingUrl].flatMap((url) => employerJobIdentityKey(url) ?? []);
  const rightEmployer = new Set([right.applicationUrl, right.postingUrl].flatMap((url) => employerJobIdentityKey(url) ?? []));
  if (leftEmployer.length > 0 && rightEmployer.size > 0) return !leftEmployer.some((key) => rightEmployer.has(key));
  const leftIds = directProviderJobIds(left);
  const rightIds = new Set(directProviderJobIds(right));
  return leftIds.length > 0 && rightIds.size > 0 && !leftIds.some((id) => rightIds.has(id));
}

export function providerJobIdentityKeys(job: Internship): string[] {
  const urls = [job.applicationUrl, job.postingUrl];
  const identities = urls.flatMap((url) => {
    if (isSourceListingUrl(url)) return [];
    const token = organizationTokenFromUrl(url);
    const ids = uniqueStrings([extractJobId(url) ?? ""])
      .filter(isRequisitionId);
    return ids.map((id) => `provider-job:${token}|${id.toLocaleLowerCase()}`);
  });
  return uniqueStrings([
    ...urls.flatMap((url) => employerJobIdentityKey(url) ?? []),
    ...identities.filter((value) => !value.endsWith("|")),
  ]);
}

function identityKeys(job: Internship): string[] {
  const company = normalizeCompanyIdentity(job.company);
  const title = normalizeRoleIdentity(job.title);
  const location = locationIdentity(job);
  const directIds = directProviderJobIds(job);
  const fallbackScope = directIds.length > 0 ? `|req:${directIds.toSorted().join(",")}` : "";
  const keys = [
    `url:${job.applicationUrl}`,
    `url:${job.postingUrl}`,
    `url:${normalizedJobUrl(job.applicationUrl)}`,
    `url:${normalizedJobUrl(job.postingUrl)}`,
    `fallback:${company}|${title}|${location}${fallbackScope}`,
    ...primaryLocationKeys(job).map((key) => `fallback-location:${company}|${title}|${key}${fallbackScope}`),
  ];
  if (job.jobId) keys.push(`job:${company}|${job.jobId.toLocaleLowerCase()}`);
  keys.push(...providerJobIdentityKeys(job));
  return uniqueStrings(keys);
}

export function internshipQuality(job: Internship): number {
  return (isAtsUrl(job.applicationUrl) ? 40 : 0)
    + (!isSourceListingUrl(job.postingUrl) ? 30 : 0)
    - (isSourceListingUrl(job.applicationUrl) ? 35 : 0)
    + (job.applicationUrl !== job.postingUrl ? 15 : 0)
    + Math.min(25, Math.floor(job.description.length / 500))
    + job.requiredQualifications.length
    + job.preferredQualifications.length;
}

export function mergeInternships(primary: Internship, secondary: Internship): Internship {
  const choose = <T>(left: T, right: T, empty: (value: T) => boolean): T => empty(left) && !empty(right) ? right : left;
  const primaryVerifiedAt = Date.parse(primary.lastVerifiedAt);
  const secondaryVerifiedAt = Date.parse(secondary.lastVerifiedAt);
  const primaryIsDirectPosting = !isAggregatorUrl(primary.postingUrl);
  const secondaryIsDirectPosting = !isAggregatorUrl(secondary.postingUrl);
  const preferPrimarySponsorship = primaryIsDirectPosting !== secondaryIsDirectPosting
    ? primaryIsDirectPosting
    : !Number.isFinite(secondaryVerifiedAt)
      || (Number.isFinite(primaryVerifiedAt) && primaryVerifiedAt >= secondaryVerifiedAt)
      || (!Number.isFinite(primaryVerifiedAt) && !Number.isFinite(secondaryVerifiedAt));
  const merged: Internship = {
    ...primary,
    company: isAggregatorUrl(primary.postingUrl) && !isAggregatorUrl(secondary.postingUrl) ? secondary.company : primary.company,
    jobId: primary.jobId ?? secondary.jobId,
    location: uniqueStrings([...primary.location, ...secondary.location]),
    normalizedLocations: primary.normalizedLocations.length >= secondary.normalizedLocations.length ? primary.normalizedLocations : secondary.normalizedLocations,
    sources: uniqueStrings([...primary.sources, ...secondary.sources]),
    description: choose(primary.description, secondary.description, (value) => value.length < 100),
    responsibilities: uniqueStrings([...primary.responsibilities, ...secondary.responsibilities]),
    requiredQualifications: uniqueStrings([...primary.requiredQualifications, ...secondary.requiredQualifications]),
    preferredQualifications: uniqueStrings([...primary.preferredQualifications, ...secondary.preferredQualifications]),
    technologies: uniqueStrings([...primary.technologies, ...secondary.technologies]),
    educationRequirements: uniqueStrings([...primary.educationRequirements, ...secondary.educationRequirements]),
    graduationRequirements: uniqueStrings([...primary.graduationRequirements, ...secondary.graduationRequirements]),
    experienceRequirements: uniqueStrings([...primary.experienceRequirements, ...secondary.experienceRequirements]),
    workAuthorizationRequirements: uniqueStrings([...primary.workAuthorizationRequirements, ...secondary.workAuthorizationRequirements]),
    sponsorshipInformation: preferPrimarySponsorship ? primary.sponsorshipInformation : secondary.sponsorshipInformation,
    qualificationDetails: mergeQualificationDetails(primary.qualificationDetails, secondary.qualificationDetails, preferPrimarySponsorship),
    internshipTerm: primary.internshipTerm ?? secondary.internshipTerm,
    internshipYear: primary.internshipYear ?? secondary.internshipYear,
    duration: primary.duration ?? secondary.duration,
    salary: primary.salary ?? secondary.salary,
    postingDate: earliestPostingDate([primary, secondary]),
    employerPostingDate: primary.employerPostingDate ?? secondary.employerPostingDate,
    deadline: primary.deadline ?? secondary.deadline,
    categories: uniqueStrings([...primary.categories, ...secondary.categories]) as Internship["categories"],
    relevanceScore: Math.max(primary.relevanceScore, secondary.relevanceScore),
    relevanceReason: primary.relevanceScore >= secondary.relevanceScore ? primary.relevanceReason : secondary.relevanceReason,
    discoveredAt: primary.discoveredAt < secondary.discoveredAt ? primary.discoveredAt : secondary.discoveredAt,
    lastVerifiedAt: primary.lastVerifiedAt > secondary.lastVerifiedAt ? primary.lastVerifiedAt : secondary.lastVerifiedAt,
  };
  return {
    ...merged,
    provenance: alignFieldEvidence(merged, [...primary.provenance, ...secondary.provenance]),
  };
}

export function deduplicateJobs(jobs: AnalyzedJob[]): AnalyzedJob[] {
  const records: AnalyzedJob[] = [];
  const keyToIndices = new Map<string, Set<number>>();
  for (const candidate of jobs) {
    const candidateKeys = [
      ...identityKeys(candidate.internship),
      ...listingMatchBuckets(listingIdentityInputFromInternship(candidate.internship)),
    ];
    const possibleIndices = new Set<number>();
    for (const key of candidateKeys) {
      for (const index of keyToIndices.get(key) ?? []) possibleIndices.add(index);
    }
    const matchingIndex = [...possibleIndices]
      .toSorted((left, right) => left - right)
      .find((index) => {
        const existing = records[index];
        return existing
          ? isRecentListing(existing.internship.lastVerifiedAt, Math.max(Date.now(), Date.parse(candidate.internship.lastVerifiedAt)))
            && isRecentListing(candidate.internship.lastVerifiedAt, Math.max(Date.now(), Date.parse(existing.internship.lastVerifiedAt)))
            && listingIdentityMatches(existing.internship, candidate.internship)
          : false;
      });
    if (matchingIndex === undefined) {
      const nextIndex = records.length;
      records.push(candidate);
      for (const key of candidateKeys) {
        const indexes = keyToIndices.get(key) ?? new Set<number>();
        indexes.add(nextIndex);
        keyToIndices.set(key, indexes);
      }
      continue;
    }

    const existing = records[matchingIndex];
    if (!existing) continue;
    const [primary, secondary] = internshipQuality(candidate.internship) > internshipQuality(existing.internship)
      ? [candidate.internship, existing.internship]
      : [existing.internship, candidate.internship];
    const internship = mergeInternships(primary, secondary);
    records[matchingIndex] = { internship, contentHash: internshipContentHash(internship) };
    const mergedKeys = [
      ...identityKeys(internship),
      ...listingMatchBuckets(listingIdentityInputFromInternship(internship)),
    ];
    for (const key of mergedKeys) {
      const indexes = keyToIndices.get(key) ?? new Set<number>();
      indexes.add(matchingIndex);
      keyToIndices.set(key, indexes);
    }
  }
  return records;
}
