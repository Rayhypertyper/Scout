import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface PublicResolvedAddress { address: string; family: 4 | 6 }
export type PublicHostnameResolver = (hostname: string) => Promise<PublicResolvedAddress[]>;
export class UnsafeUrlError extends Error {
  public constructor(message: string) { super(message); this.name = "UnsafeUrlError"; }
}

export function isAllowedPublicHttpPort(port: number): boolean {
  return port === 80 || port === 443;
}

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number) as [number, number, number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113));
  }
  // IPv6 global unicast only. Reject documentation, transition, mapped,
  // local, multicast, and unspecified ranges rather than tunnelling them.
  return isIP(address) === 6 && /^[23]/i.test(address)
    && !/^2001:(?:db8|0|0000)(?::|$)/i.test(address)
    && !/^2002:/i.test(address);
}

export function validatePublicResolvedAddresses(addresses: PublicResolvedAddress[]): PublicResolvedAddress[] {
  if (addresses.length === 0 || addresses.some(({ address, family }) => isIP(address) !== family || !publicAddress(address))) {
    throw new UnsafeUrlError("URL host must resolve exclusively to public IP addresses");
  }
  return addresses;
}

export function assertSafeHttpUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new UnsafeUrlError("Invalid HTTP URL"); }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!/^https?:$/.test(url.protocol) || url.username || url.password
    || !isAllowedPublicHttpPort(Number(url.port || (url.protocol === "https:" ? 443 : 80)))
    || /(?:^|\.)(?:localhost|local|internal)$/.test(host) || !host
    || (isIP(host) !== 0 && !publicAddress(host))) throw new UnsafeUrlError("URL is not a public HTTP destination");
  return url;
}

export async function resolvePublicHostname(hostname: string, resolver?: PublicHostnameResolver): Promise<PublicResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(host);
  if (literalFamily) return validatePublicResolvedAddresses([{ address: host, family: literalFamily as 4 | 6 }]);
  const addresses = resolver ? await resolver(host) : (await lookup(host, { all: true, verbatim: true }))
    .map(({ address, family }) => ({ address, family: family as 4 | 6 }));
  return validatePublicResolvedAddresses(addresses);
}

const TRACKING_PARAMETERS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gh_src",
  "source",
  "ref",
  "referrer",
  "tracking",
  "trk",
  "visit",
  "fbclid",
  "gclid",
  "embed",
  "mc_cid",
  "mc_eid",
  "oly_enc_id",
  "oly_anon_id",
  "vero_id",
  "yclid",
  "msclkid",
  "_ga",
  "_gl",
]);

/**
 * Parameters which identify a requisition or a version of a source document.
 * Keep these even when an upstream board also classifies them as a referral
 * parameter.  This list is intentionally narrow: dropping an arbitrary
 * `id`/`key` parameter can collapse two real requisitions.
 */
const IDENTITY_PARAMETERS = new Set([
  "jobid",
  "job_id",
  "gh_jid",
  "reqid",
  "requisitionid",
  "requisition_id",
  "positionid",
  "position_id",
  "postingid",
  "posting_id",
  "externaljobid",
  "external_job_id",
  "career_job_req_id",
  "pid",
]);

export const canonicalIdentityQueryParameters = IDENTITY_PARAMETERS;

const SENSITIVE_QUERY_PARAMETERS = new Set([
  "token",
  "access_token",
  "auth",
  "authorization",
  "key",
  "api_key",
  "apikey",
  "mcp_token",
  "session",
  "session_id",
  "secret",
  "signature",
  "credential",
]);

const ATS_HOST_PATTERNS = [
  /(^|\.)greenhouse\.io$/i,
  /(^|\.)lever\.co$/i,
  /(^|\.)myworkdayjobs\.com$/i,
  /(^|\.)ashbyhq\.com$/i,
  /(^|\.)smartrecruiters\.com$/i,
  /(^|\.)jobvite\.com$/i,
  /(^|\.)icims\.com$/i,
  /(^|\.)taleo\.net$/i,
  /(^|\.)eightfold\.ai$/i,
  /(^|\.)ripplematch\.com$/i,
];

const AGGREGATOR_HOST_PATTERNS = [
  /(^|\.)levels\.fyi$/i,
  /(^|\.)applybolt\.app$/i,
  /(^|\.)dreamworkhq\.com$/i,
  /(^|\.)hiringcafe\.com$/i,
  /(^|\.)interninsider\.me$/i,
  /(^|\.)intern-list\.com$/i,
  /(^|\.)jobright\.ai$/i,
  /(^|\.)simplify\.jobs$/i,
  /(^|\.)useno\.app$/i,
  /(^|\.)wellfound\.com$/i,
  /(^|\.)zapply\.(?:jobs|com)$/i,
];

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function greenhouseEmbedJobId(url: URL): string | null {
  // Greenhouse's public embed link calls its numeric requisition ID `token`.
  // It is required to open the job, unlike authentication tokens elsewhere.
  const token = url.searchParams.get("token");
  return /(^|\.)greenhouse\.io$/i.test(url.hostname)
    && /^\/embed\/job_app\/?$/i.test(url.pathname)
    && token !== null && /^\d+$/.test(token) ? token : null;
}

export function canonicalizeUrl(value: string, base?: string): string {
  const url = base ? new URL(value, base) : new URL(value);
  url.hash = "";
  const hostname = url.hostname.toLocaleLowerCase();
  const githubTransportUrl = /(?:^|\.)github\.com$|(?:^|\.)api\.github\.com$|(?:^|\.)raw\.githubusercontent\.com$/i.test(hostname);
  for (const key of [...url.searchParams.keys()]) {
    const normalizedKey = key.toLocaleLowerCase();
    // `ref` selects a Git branch/tag for GitHub content and is therefore not
    // disposable tracking data.  A referral `ref` on ordinary job boards is
    // intentionally removed.  Known ATS IDs are preserved regardless of
    // their case, while arbitrary parameters remain untouched.
    const requiredIdentity = IDENTITY_PARAMETERS.has(normalizedKey)
      || (githubTransportUrl && normalizedKey === "ref")
      || (key === "token" && greenhouseEmbedJobId(url) !== null);
    if (!requiredIdentity && (TRACKING_PARAMETERS.has(normalizedKey) || SENSITIVE_QUERY_PARAMETERS.has(normalizedKey))) {
      // Sensitive query parameters are ephemeral credentials, not part of a
      // source identity. Removing them also prevents them from reaching the
      // database, cache keys, output files, or subsequent browser requests.
      url.searchParams.delete(key);
    }
  }
  url.hostname = hostname;
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
    url.port = "";
  }
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  url.searchParams.sort();
  return url.toString();
}

export function safeCanonicalizeUrl(value: string, base?: string): string | null {
  try {
    const url = canonicalizeUrl(value, base);
    return isHttpUrl(url) ? url : null;
  } catch {
    return null;
  }
}

export function isAtsUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname;
    return ATS_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
  } catch {
    return false;
  }
}

export function isAggregatorUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname;
    return AGGREGATOR_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
  } catch {
    return false;
  }
}

/** Includes source inventories whose identities must remain distinct from
 * employer requisitions, even when their role details link directly out. */
export function isJobBoardUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol)
      && (isAggregatorUrl(value)
        || /(?:^|\.)(?:earlycareerradar\.com|internship-radar-2027\.yuxhuang\.com|csjobs\.ca|grind\.fyi|didtheboysgrindleetcodetoday\.com|zshah101\.github\.io|github\.com|raw\.githubusercontent\.com|applyguy\.ai)$/i.test(url.hostname));
  } catch { return false; }
}

/** A board-level employer page is shared by many requisitions, so it is not a
 * unique listing identity and should not be used to merge otherwise distinct
 * roles. */
export function isCompanyLandingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^www\./i, "");
    const path = url.pathname.replace(/\/+$/, "").toLowerCase() || "/";
    return (/(?:^|\.)dreamworkhq\.com$/i.test(hostname) && /^\/c\/[^/]+$/i.test(path))
      || ((path === "/" || /\/(?:career|careers|jobs?|job-search|search)$/.test(path)) && extractJobId(value) === null)
      || (/\/embed\/(?:job_board|job_app)$/.test(path) && extractJobId(value) === null);
  } catch {
    return false;
  }
}

/** A Jobright detail/slug page whose UI can link to the employer's original post. */
export function isJobrightJobUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(?:^|\.)jobright\.ai$/i.test(url.hostname)
      && /^\/jobs\/[^/]+/i.test(url.pathname);
  } catch {
    return false;
  }
}

/** Any Jobright-hosted URL. Detail-page handling stays in isJobrightJobUrl. */
export function isJobrightUrl(value: string): boolean {
  try {
    return /(?:^|\.)jobright\.ai$/i.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function isZapplyUrl(value: string): boolean {
  try {
    return /(^|\.)zapply\.(?:jobs|com)$/i.test(new URL(value).hostname);
  } catch { return false; }
}

export function isZapplyApplicationUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && isZapplyUrl(value) && /^\/l\/d\/[^/]+\/?$/.test(url.pathname);
  } catch { return false; }
}

/** A go.vansh.nyc short link, as published by several GitHub internship lists. */
export function isVanshShortLink(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && /^go\.vansh\.nyc$/i.test(url.hostname) && /^\/[^/]+\/?$/.test(url.pathname);
  } catch { return false; }
}

export function isLinkedInJobUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(^|\.)linkedin\.com$/i.test(url.hostname)
      && /\/jobs(?:-guest)?(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function normalizedJobUrl(value: string): string {
  const url = new URL(canonicalizeUrl(value));
  // Zapply's and go.vansh.nyc's `s` names the referring list (for example
  // `?s=y` vs `?s=z`), not the requisition: both forms redirect to one posting.
  if (isZapplyApplicationUrl(value) || isVanshShortLink(value)) url.searchParams.delete("s");
  // Ashby treats employer slugs and UUIDs case-insensitively.
  if (/(?:^|\.)ashbyhq\.com$/i.test(url.hostname)) url.pathname = url.pathname.toLowerCase();
  if (workdayJobIdentityKey(value)) {
    // Application steps share the posting's identity, including nested routes
    // such as /apply/autofillWithResume and /apply/review.
    url.pathname = url.pathname.replace(/\/(?:apply|application)(?:\/.*)?$/i, "");
  }
  url.pathname = url.pathname.replace(/\/(?:apply|application)\/?$/i, "") || "/";
  return canonicalizeUrl(url.toString());
}

function workdayJobDetails(url: URL): { tenant: string; requisition: string } | null {
  const tenant = /^([a-z0-9-]+)\.wd\d*\.myworkdayjobs\.com$/i.exec(url.hostname)?.[1];
  if (!tenant) return null;
  const slug = /\/job\/[^/]+\/([^/]+)/i.exec(url.pathname)?.[1];
  if (!slug) return null;
  const requisition = /(?:^|_)((?:(?:jr|req|rq|r)[-_]?[a-z0-9]+(?:_[a-z0-9]+)?|\d{3,}))(?:-\d+)?$/i.exec(decodeURIComponent(slug))?.[1];
  return requisition && /\d/.test(requisition) ? { tenant, requisition } : null;
}

/** A Workday requisition survives careers-site, locale, slug and label changes.
 * Scope it to the employer tenant: unrelated employers can reuse the same ID.
 */
export function workdayJobIdentityKey(value: string): string | null {
  try {
    const details = workdayJobDetails(new URL(value));
    return details ? `workday-job:${details.tenant.toLowerCase()}|${details.requisition.toLowerCase()}` : null;
  } catch {
    return null;
  }
}

function icimsJobId(url: URL): string | null {
  return /(?:^|\.)icims\.com$/i.test(url.hostname)
    ? /^\/jobs\/(\d+)(?:\/|$)/i.exec(url.pathname)?.[1] ?? null
    : null;
}

/** Employer-scoped requisitions survive display-slug and application-route changes. */
export function employerJobIdentityKey(value: string): string | null {
  const workday = workdayJobIdentityKey(value);
  if (workday) return workday;
  try {
    const url = new URL(value);
    const id = icimsJobId(url);
    return id ? `icims-job:${url.hostname.toLowerCase()}|${id}` : null;
  } catch { return null; }
}

export function organizationTokenFromUrl(value: string): string {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./i, "");
    const pathOrganization = url.pathname.split("/").filter(Boolean)[0] ?? "";
    let token = "";
    if (/myworkdayjobs\.com$/i.test(host)) token = host.split(/\.wd\d*\./i)[0] ?? "";
    else if (/(?:greenhouse\.(?:io|com)|lever\.co|ashbyhq\.com)$/i.test(host)) token = pathOrganization;
    else if (/applytojob\.com$/i.test(host)) token = host.split(".")[0] ?? "";
    else {
      const pieces = host.split(".");
      token = pieces.length >= 2 ? pieces[pieces.length - 2] ?? "" : host;
    }
    return token.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "");
  } catch {
    return "";
  }
}

export function isGithubUrl(value: string): boolean {
  try {
    return /(^|\.)github\.com$/i.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function sameSite(left: string, right: string): boolean {
  try {
    const a = new URL(left).hostname.replace(/^www\./, "");
    const b = new URL(right).hostname.replace(/^www\./, "");
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  } catch {
    return false;
  }
}

export function extractJobId(value: string): string | null {
  try {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/\/(?:apply|application)(?:\/.*)?$/i, "") || "/";
    const uuid = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(url.pathname)?.[1];
    if (uuid) return uuid.toLowerCase();
    const embedId = greenhouseEmbedJobId(url);
    if (embedId) return embedId;
    // These ATSs use a generic-looking /career(s) path with a posting ID in
    // the query. Keep ordinary search/filter pages out of posting identity.
    const queryPostingId = /(?:^|\.)(?:sapsf|successfactors)\.com$/i.test(url.hostname)
      ? url.searchParams.get("career_job_req_id")
      : /(?:^|\.)careers\.microsoft\.com$/i.test(url.hostname) ? url.searchParams.get("pid") : null;
    if (queryPostingId && /^\d+$/.test(queryPostingId)) return queryPostingId;
    const parameterKeys = [
      "jobId", "jobid", "job_id", "gh_jid", "reqId", "req_id", "requisitionId", "requisition_id",
      "positionId", "position_id", "postingId", "posting_id", "externalJobId", "external_job_id",
    ];
    const parameter = parameterKeys
      .flatMap((key) => [url.searchParams.get(key), url.searchParams.get(key.toLocaleLowerCase())])
      .find((candidate): candidate is string => Boolean(candidate?.trim()));
    if (parameter) return parameter.trim();

    const workdayJob = workdayJobDetails(url);
    if (workdayJob) return workdayJob.requisition;

    // iCIMS places the requisition before a display slug and a trailing /job.
    // Without this, those posting URLs look like generic careers landing pages.
    if (/(?:^|\.)icims\.com$/i.test(url.hostname)) return icimsJobId(url);

    // CSJobs keeps its stable listing ID before an optional display slug.
    // Returning that slug can collapse distinct listings with the same title.
    if (/^(?:www\.)?csjobs\.ca$/i.test(url.hostname)) {
      const csjobsId = /^\/jobs\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
      if (csjobsId) return csjobsId;
    }

    // Workday frequently embeds the requisition in the final slug rather than
    // exposing a query parameter (for example `_JR-1234`, `_R1234`, or
    // `_RQ225401-1`). The trailing number is often a locale/version suffix,
    // not a different requisition.
    const workdayRequisition = /(?:^|[_-])((?:jr|req|rq|r)[-_]?[a-z0-9]+(?:_[a-z0-9]+)?)(?:[-_]\d+)?$/i.exec(url.pathname.split("/").filter(Boolean).at(-1) ?? "")?.[1];
    if (workdayRequisition) return workdayRequisition;

    // Greenhouse, Lever, and most public ATS routes expose a numeric posting
    // ID in a `/jobs/<id>`/`/positions/<id>` segment.  Keep this before the
    // generic slug fallback so a title slug cannot hide the actual ID.
    const numericSegment = /\/(?:jobs?|positions?|requisitions?|postings?)\/(?:[^/]+\/)?([a-z]?[0-9]{3,})\/?$/i.exec(url.pathname)?.[1];
    if (numericSegment) return numericSegment;

    const patterns = [
      /\/(?:jobs?|positions?|requisitions?)\/(?:[^/]+\/)?([a-z0-9_-]{3,})\/?$/i,
      /\/job\/[^/]+\/([a-z0-9_-]{3,})\/?$/i,
      /\/([jr]?[0-9]{4,})\/?$/i,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(url.pathname);
      if (match?.[1]) return match[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function hostLabel(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

export function redactSensitiveUrl(value: string): string {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (/(?:token|secret|signature|credential|auth|authorization|api[_-]?key|session|(?:^|_)key$)/i.test(key)) {
        url.searchParams.set(key, "[REDACTED]");
      }
    }
    return url.toString();
  } catch {
    return value;
  }
}

export function redactSensitiveText(value: string): string {
  return value
    .replace(/((?:token|access_token|auth(?:orization)?|api[_-]?key|mcp_token|session(?:_id)?|secret|signature)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
}
