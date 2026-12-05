import { load } from "cheerio";

import { levelsFyiSourceUrl } from "../config/levelsFyiSource.js";
import { currentSourceAbortSignal, throwIfAborted } from "../domain/cancellation.js";
import type { RawJob } from "../domain/types.js";
import { sha256 } from "../utils/hash.js";
import { parseLocations } from "../parsing/locations.js";
import { canonicalizeUrl } from "../utils/url.js";
import { HttpRequestError, type HttpClient } from "./http.js";

const SEARCH_URL = "https://api.levels.fyi/v1/job/search";
const COMPANY_PAGE_SIZE = 5;
const COMPANY_PREVIEW_SIZE = 3;
const COMPANY_JOB_PAGE_SIZE = 15;
const MAX_COMPANY_PAGES = 200;
const MAX_JOBS = 5_000;

export interface LevelsFyiListing {
  id: string;
  company: string;
  companySlug: string;
  title: string;
  locations: string[];
  applicationUrl: string;
  postingDate: string;
  expiryDate: string | null;
  fingerprint: string;
}

interface CompanyGroup {
  name: string;
  slug: string;
  jobs: LevelsFyiListing[];
}

export interface LevelsFyiInventory {
  listings: LevelsFyiListing[];
  totalMatchingJobs: number;
  complete: boolean;
  notes?: string[];
  publicDetails?: ReadonlyMap<string, RawJob | Error>;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Malformed Levels.fyi record.");
  return value as Record<string, unknown>;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Levels.fyi omitted a required listing field.");
  return value.trim();
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_JOBS) throw new Error("Invalid or excessive Levels.fyi job count.");
  return value;
}

function listing(value: unknown, company: string, companySlug: string): LevelsFyiListing {
  const item = record(value);
  const id = requiredString(item.id);
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error("Invalid Levels.fyi job identifier.");
  const title = requiredString(item.title);
  if (!Array.isArray(item.locations) || !item.locations.length) throw new Error("Levels.fyi omitted listing locations.");
  const locations = item.locations.map(requiredString);
  const applicationUrl = canonicalizeUrl(requiredString(item.applicationUrl));
  if (!/^https?:$/.test(new URL(applicationUrl).protocol)) throw new Error("Invalid Levels.fyi application URL.");
  const postingDate = requiredString(item.postingDate);
  if (!Number.isFinite(Date.parse(postingDate))) throw new Error("Invalid Levels.fyi posting date.");
  const expiryDate = typeof item.expiryDate === "string" ? item.expiryDate : null;
  const fingerprint = sha256(JSON.stringify({ id, company, title, locations, applicationUrl, postingDate, expiryDate }));
  return { id, company, companySlug, title, locations, applicationUrl, postingDate, expiryDate, fingerprint };
}

function groups(value: unknown): { groups: CompanyGroup[]; total: number } {
  const payload = record(value);
  const total = count(payload.totalMatchingJobs);
  if (!Array.isArray(payload.results)) throw new Error("Levels.fyi search omitted its results array.");
  return {
    total,
    groups: payload.results.map((value) => {
      const group = record(value);
      const name = requiredString(group.companyName);
      const slug = requiredString(group.companySlug);
      if (!Array.isArray(group.jobs) || group.jobs.length === 0) throw new Error("Levels.fyi returned an empty company group.");
      return { name, slug, jobs: group.jobs.map((value) => listing(value, name, slug)) };
    }),
  };
}

export function levelsFyiPostingUrl(id: string): string {
  return `https://www.levels.fyi/jobs?jobId=${encodeURIComponent(id)}`;
}

/** The upstream country search can include overseas jobs from matching companies. */
export function levelsFyiLocationMatches(sourceUrl: string, locations: string[]): boolean {
  const countries = new URL(sourceUrl).searchParams.get("locationSlugs")?.split(",") ?? [];
  if (!countries.length || countries.some((country) => !["canada", "united-states"].includes(country))) return true;
  const parsed = parseLocations(locations);
  const wanted = new Set<string>(countries.map((country) => country === "canada" ? "Canada" : "United States"));
  return parsed.normalized.some(({ country }) => country !== null && wanted.has(country))
    || parsed.remoteStatus === "remote" && parsed.normalized.every(({ country }) => !country);
}

/** Uses exactly the public API and parameters observed in the jobs UI. */
export class LevelsFyiClient {
  public readonly retrievalUrls: string[] = [];
  public pages = 0;
  public attempts = 0;
  public httpStatus: number | null = null;
  public rootSucceeded = false;

  public constructor(private readonly http: HttpClient, private readonly onProgress: () => Promise<void>) {}

  private async json(url: URL): Promise<unknown> {
    throwIfAborted(currentSourceAbortSignal());
    this.retrievalUrls.push(url.href);
    const response = await this.http.get(url.href, {
      cache: true, revalidate: true, staleIfError: false,
      headers: { accept: "application/json" },
    }).catch((error: unknown) => {
      if (error instanceof HttpRequestError) {
        this.attempts += error.attempts;
        this.httpStatus = error.statusCode;
        if (error.statusCode === 402) {
          throw new HttpRequestError("Levels.fyi requires paid API access (HTTP 402). Authorized API access is needed to crawl this source.", 402, error.attempts, "access_denied", error.retryAfterMs, error.headers);
        }
      }
      throw error;
    });
    this.attempts += response.attempts;
    this.httpStatus = response.status;
    if (response.status !== 200 || response.stale) {
      throw new HttpRequestError(`Levels.fyi returned an unusable response (HTTP ${response.status}).`, response.status, response.attempts, response.status === 429 ? "rate_limited" : "http_error");
    }
    this.pages += 1;
    await this.onProgress();
    return JSON.parse(response.body) as unknown;
  }

  private search(sourceUrl: string, offset = 0, company?: string, limitPerCompany = COMPANY_PREVIEW_SIZE): URL {
    const source = new URL(levelsFyiSourceUrl(sourceUrl));
    const url = new URL(SEARCH_URL);
    // Preserve scalar search filters; convert the UI's comma-separated lists
    // into the indexed array syntax used by its API client.
    for (const [key, value] of source.searchParams) {
      if (["sortBy", "limit", "limitPerCompany", "offset", "jobId", "page"].includes(key)) continue;
      if (key.endsWith("Slugs")) value.split(",").filter(Boolean).forEach((slug, index) => url.searchParams.set(`${key}[${index}]`, slug));
      else url.searchParams.set(key, value);
    }
    url.searchParams.set("jobFamilySlugs[0]", "software-engineer");
    url.searchParams.set("standardLevels[0]", "internship");
    url.searchParams.set("sortBy", "date_published");
    url.searchParams.set("limit", String(company ? 1 : COMPANY_PAGE_SIZE));
    url.searchParams.set("limitPerCompany", String(limitPerCompany));
    url.searchParams.set("offset", String(offset));
    if (company) url.searchParams.set("companySlugs[0]", company);
    return url;
  }

  public async inventory(sourceUrl: string): Promise<LevelsFyiInventory> {
    const companies = new Map<string, CompanyGroup>();
    let total: number | undefined;
    let exhausted = false;
    for (let page = 0; page < MAX_COMPANY_PAGES; page += 1) {
      const result = groups(await this.json(this.search(sourceUrl, page * COMPANY_PAGE_SIZE)));
      if (result.groups.length > COMPANY_PAGE_SIZE) throw new Error("Levels.fyi ignored the requested company page size.");
      this.rootSucceeded = true;
      total ??= result.total;
      if (total !== result.total) throw new Error("Levels.fyi inventory changed during pagination; retry on the next crawl.");
      for (const group of result.groups) {
        if (companies.has(group.slug)) throw new Error("Levels.fyi repeated a company page; pagination was not exhausted.");
        companies.set(group.slug, group);
      }
      if (result.groups.length < COMPANY_PAGE_SIZE) { exhausted = true; break; }
    }
    if (!exhausted) throw new Error("Levels.fyi exceeded the company pagination bound.");

    const all = new Map<string, LevelsFyiListing>();
    for (const company of companies.values()) {
      let jobs = company.jobs;
      if (jobs.length >= COMPANY_PREVIEW_SIZE) {
        jobs = [];
        let companyTotal: number | undefined;
        const companyIds = new Set<string>();
        for (let offset = 0; offset < MAX_JOBS; offset += COMPANY_JOB_PAGE_SIZE) {
          // In company mode the same offset parameter counts jobs, while
          // the outer search offset counts companies. Both sorts stay newest first.
          const expanded = groups(await this.json(this.search(sourceUrl, offset, company.slug, COMPANY_JOB_PAGE_SIZE)));
          if (expanded.groups.length !== 1 || expanded.groups[0]!.slug !== company.slug) throw new Error("Levels.fyi returned the wrong company while expanding jobs.");
          companyTotal ??= expanded.total;
          if (expanded.total !== companyTotal) throw new Error("Levels.fyi company inventory changed during pagination.");
          const next = expanded.groups[0]!.jobs;
          if (next.length !== Math.min(COMPANY_JOB_PAGE_SIZE, companyTotal - offset)) throw new Error("Levels.fyi truncated or repeated a company job page.");
          for (const job of next) {
            if (companyIds.has(job.id)) throw new Error("Levels.fyi repeated a company job page.");
            companyIds.add(job.id);
            jobs.push(job);
          }
          if (jobs.length === expanded.total) break;
        }
        if (jobs.length !== companyTotal) throw new Error("Levels.fyi exceeded the per-company pagination bound.");
      }
      for (const job of jobs) {
        if (all.has(job.id)) throw new Error("Levels.fyi repeated a job across companies.");
        all.set(job.id, job);
        if (all.size > MAX_JOBS) throw new Error("Levels.fyi exceeded the inventory bound.");
      }
    }
    if (all.size !== total) throw new Error(`Levels.fyi returned ${all.size} of ${total ?? 0} advertised jobs.`);
    // Company groups contain older jobs alongside their newest job. Sort the
    // flattened inventory before detail work; never stop at the first known ID.
    return { listings: [...all.values()].toSorted((a, b) => Date.parse(b.postingDate) - Date.parse(a.postingDate) || a.id.localeCompare(b.id)), totalMatchingJobs: total, complete: true };
  }

  public async detail(item: LevelsFyiListing): Promise<RawJob> {
    const detail = record(await this.json(new URL(`https://api.levels.fyi/v1/job/${encodeURIComponent(item.id)}`)));
    if (detail.id !== item.id) throw new Error("Levels.fyi returned the wrong job detail.");
    const fields = listing({ ...detail, locations: detail.locations ?? item.locations }, item.company, item.companySlug);
    const description = requiredString(detail.description);
    const $ = load(description);
    $("br").replaceWith("\n");
    $("p,li,h1,h2,h3,h4,div").append("\n");
    return {
      company: item.company,
      title: fields.title,
      locations: fields.locations,
      description: $.root().text().trim(),
      applicationUrl: fields.applicationUrl,
      postingUrl: levelsFyiPostingUrl(item.id),
      postingDate: fields.postingDate,
      jobId: item.id,
      sourceProvider: "levels-fyi",
    };
  }
}
