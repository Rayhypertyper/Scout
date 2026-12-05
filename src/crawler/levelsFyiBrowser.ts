import { load } from "cheerio";
import type { Page, Response } from "playwright";

import { levelsFyiSourceUrl } from "../config/levelsFyiSource.js";
import type { RawJob } from "../domain/types.js";
import { currentSourceAbortSignal, throwIfAborted } from "../domain/cancellation.js";
import { sha256 } from "../utils/hash.js";
import { canonicalizeUrl } from "../utils/url.js";
import type { BrowserManager } from "./browser.js";
import { HttpRequestError } from "./http.js";
import { levelsFyiPostingUrl, type LevelsFyiInventory, type LevelsFyiListing } from "./levelsFyi.js";

const CARD = '[role="button"][class*="company-jobs-preview-card"]';
const PUBLIC_CARD = 'div[class$="_container"]:has(> div[class$="_companyJobsContainer"])';
const PUBLIC_COUNTS = '[class$="_totalCounts"]';
const PUBLIC_JOB = 'div[class$="_companyJobsContainer"] a[href*="jobId="]';
const DETAIL_HEADING = '[class$="_headerContainer"] :is(h1, h2)';
const DETAIL_BODY = '[class*="_markdownText"]';
const PUBLIC_DETAIL_LIMIT = 24;
const PUBLIC_DETAIL_TIMEOUT_MS = 5_000;
const PUBLIC_COMPANY_TIMEOUT_MS = 8_000;
const MAX_PAGES = 200;
const MAX_JOBS = 5_000;

interface CompanyPreview { name: string; jobs: LevelsFyiListing[]; slug?: string }
export interface LevelsFyiRenderedPage { companies: CompanyPreview[]; totalJobs: number; totalCompanies: number | null; pageNumbers: number[]; publicPagination: boolean; nextPage?: string }

/** UI dates have day precision; relative labels never enter the checkpoint hash. */
export function levelsFyiPostingDay(label: string, now: Date): string {
  const relative = label.match(/^(?:(\d+)|an?|one)\s+(minute|hour|day|week|month)s?\s+ago$/i);
  const units: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 };
  if (!relative) throw new Error(`Unrecognized Levels.fyi posting date: ${label}`);
  return new Date(now.getTime() - Number(relative[1] ?? 1) * units[relative[2]!.toLowerCase()]!).toISOString().slice(0, 10);
}

export function parseLevelsFyiRenderedPage(html: string, now = new Date()): LevelsFyiRenderedPage {
  const $ = load(html);
  $("script,style").remove();
  const text = ($(PUBLIC_COUNTS).first().text() || $.root().text()).replace(/\s+/g, " ");
  const total = text.match(/([\d,]+)\s+total jobs/i);
  const companyCount = text.match(/([\d,]+)\s*companies hiring/i);
  if (!total) throw new Error("Levels.fyi rendered page omitted its filtered job count.");
  const totalJobs = Number(total[1]!.replaceAll(",", ""));
  if (totalJobs > MAX_JOBS) throw new Error("Levels.fyi exceeded the inventory bound.");
  const companies: CompanyPreview[] = [];
  $(CARD + ", " + PUBLIC_CARD).each((_, card) => {
    const root = $(card);
    const name = root.find('h2[class$="_companyName"]').text().trim();
    if (!name) throw new Error("Levels.fyi rendered company omitted its name.");
    const jobs: LevelsFyiListing[] = [];
    root.find('a[href*="jobId="]').each((_, anchor) => {
      const id = new URL($(anchor).attr("href")!, "https://www.levels.fyi").searchParams.get("jobId");
      if (!id || !/^[a-z0-9-]+$/i.test(id)) throw new Error("Invalid rendered Levels.fyi job identity.");
      const titleNode = $(anchor).find('[class$="_companyJobTitle"]').clone();
      const dateLabel = titleNode.find('[class$="_companyJobDate"]').text().trim();
      titleNode.find('[class$="_companyJobDate"]').remove();
      const title = titleNode.text().trim();
      const location = $(anchor).find('[class$="_companyJobLocation"]').text().split("·")[0]!.trim();
      if (!title || !location) throw new Error("Levels.fyi rendered listing omitted title/location.");
      const applicationUrl = levelsFyiPostingUrl(id);
      jobs.push({ id, company: name, companySlug: "", title, locations: [location], applicationUrl,
        postingDate: levelsFyiPostingDay(dateLabel, now), expiryDate: null,
        fingerprint: sha256(JSON.stringify({ id, company: name, title, location })),
      });
    });
    if (!jobs.length) throw new Error("Levels.fyi rendered company has no jobs.");
    const companyLink = root.find('a[href^="/companies/"][href$="/jobs"]').first().attr("href");
    const slug = companyLink?.match(/^\/companies\/([a-z0-9-]+)\/jobs$/i)?.[1];
    companies.push({ name, jobs, ...(slug ? { slug } : {}) });
  });
  if (totalJobs > 0 && !companies.length) throw new Error("Levels.fyi rendered inventory has no company cards.");
  const pageNumbers = $("button").map((_, el) => $(el).text().trim()).get().filter((s) => /^\d+$/.test(s)).map(Number);
  const nextPage = $('a[aria-label="Next page"]').attr("href");
  return { companies, totalJobs, totalCompanies: companyCount ? Number(companyCount[1]!.replaceAll(",", "")) : null, pageNumbers, publicPagination: $(PUBLIC_COUNTS).length > 0, ...(nextPage ? { nextPage } : {}) };
}

export function parseLevelsFyiRenderedDetail(html: string, item: LevelsFyiListing): RawJob {
  const $ = load(html);
  const heading = $(DETAIL_HEADING).filter((_, element) => $(element).text().trim() === item.title).first();
  const header = heading.closest('[class$="_headerContainer"]');
  const title = heading.text().trim();
  const apply = header.find("a[href]").filter((_, el) => $(el).text().trim() === "Apply Now").first().attr("href");
  const description = $(DETAIL_BODY).filter((_, element) => $(element).text().trim().length >= 80).first().clone();
  description.find("br").replaceWith("\n");
  description.find("p,li,h1,h2,h3,h4,div").append("\n");
  const text = description.text().trim();
  if (!title || title !== item.title || text.length < 80) throw new Error("Levels.fyi public job detail is missing, incomplete, or does not match its listing.");
  const applicationUrl = canonicalizeUrl(apply || item.applicationUrl, levelsFyiPostingUrl(item.id));
  if (!/^https?:$/.test(new URL(applicationUrl).protocol)) throw new Error("Levels.fyi exposed an invalid application destination.");
  return { company: item.company, title, locations: item.locations, description: text, applicationUrl,
    postingUrl: levelsFyiPostingUrl(item.id), postingDate: item.postingDate, jobId: item.id, sourceProvider: "levels-fyi" };
}

/** Use the website's normal controls and rendered DOM; never decode/replay its API payloads. */
export class LevelsFyiBrowserClient {
  public readonly retrievalUrls: string[] = [];
  public pages = 0;
  public attempts = 0;
  public httpStatus: number | null = null;
  public rootSucceeded = false;
  public readonly usesWebsite = true;
  public advertisedJobs: number | null = null;
  public readonly observedIds = new Set<string>();
  private publicPagination = false;
  private sourceUrl = "";

  public constructor(
    private readonly browser: BrowserManager,
    private readonly onProgress: () => Promise<void>,
    private readonly timeoutMs: number,
    private readonly shouldReadPublicDetail?: (listing: LevelsFyiListing) => boolean,
  ) {}

  private async preparePage(page: Page): Promise<void> {
    // Blocking the logo triggers an unbounded onerror -> placeholder -> onerror
    // loop on this website. Let its images load normally in this source's page;
    // all other resources retain the shared browser manager's policy.
    await page.route("**/*", (route) => route.request().resourceType() === "image" ? route.continue() : route.fallback());
  }

  private async dismissWelcome(page: Page): Promise<void> {
    const welcome = page.getByRole("dialog").filter({ hasText: "Introducing the most powerful way to search for a job" });
    if (await welcome.isVisible()) await welcome.getByRole("button", { name: "Close", exact: true }).first().click();
  }

  private rejectStatus(status: number, page: boolean): never {
    this.httpStatus = status;
    const errorType = status === 429 ? "rate_limited"
      : status >= 500 ? "http_error"
        : status === 404 || status === 410 ? "not_found" : "access_denied";
    throw new HttpRequestError(status === 402
      ? "Levels.fyi's public website request requires paid service access in the unattended crawler (HTTP 402). Fresh recurring acquisition is blocked; a saved browser capture cannot replace it after expiry."
      : `Levels.fyi public ${page ? "page" : "website request"} returned HTTP ${status}.`, status, 1, errorType);
  }

  private async navigate(page: Page, before: (url: string) => Promise<void>, url: string, action?: () => Promise<unknown>, companyExpansion = false): Promise<void> {
    // A missed/hung hydration is retryable through an ordinary page load. An
    // explicit payment/access denial is not. Never accept the default SSR list.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.navigateOnce(page, before, url, action, companyExpansion);
        return;
      } catch (error) {
        throwIfAborted(currentSourceAbortSignal());
        const failure = error instanceof Error && error.name === "TimeoutError"
          ? new HttpRequestError(`Levels.fyi public page timed out: ${error.message}`, null, 1, "page_timeout") : error;
        if (action || attempt >= 1 || !(failure instanceof HttpRequestError) || failure.errorType !== "page_timeout") {
          if (attempt > 0 && failure instanceof HttpRequestError) throw new HttpRequestError(failure.message, failure.statusCode, attempt + 1, failure.errorType, failure.retryAfterMs);
          throw failure;
        }
      }
    }
  }

  private async navigateOnce(page: Page, before: (url: string) => Promise<void>, url: string, action?: () => Promise<unknown>, companyExpansion = false): Promise<void> {
    throwIfAborted(currentSourceAbortSignal());
    const expected = new URL(url);
    await before(url);
    this.retrievalUrls.push(url);
    this.attempts += 1;
    if (this.publicPagination) {
      const response = await this.navigateDocument(page, url);
      this.httpStatus = response?.status() ?? null;
      await page.waitForFunction(({ jobId, selector }) =>
        new URL(location.href).searchParams.get("jobId") === jobId && !!document.querySelector(selector),
      { jobId: expected.searchParams.get("jobId"), selector: DETAIL_BODY }, { timeout: this.timeoutMs });
      this.verifyPublicPageUrl(expected, page.url());
      this.pages += 1;
      await this.onProgress();
      return;
    }
    // Wait for the site's own filtered request, never SSR/default inventory.
    const ready = page.waitForResponse((response) => {
      const api = new URL(response.url());
      if (api.hostname !== "api.levels.fyi") return false;
      const id = expected.searchParams.get("jobId");
      if (id) return api.pathname === `/v1/job/${id}`;
      if (api.pathname !== "/v1/job/search") return false;
      if (api.searchParams.get("jobFamilySlugs[0]") !== "software-engineer" || api.searchParams.get("standardLevels[0]") !== "internship") return false;
      if ((api.searchParams.get("offset") ?? "0") !== (expected.searchParams.get("offset") ?? "0")) return false;
      for (const [key, value] of expected.searchParams) {
        if (["offset", "jobId"].includes(key)) continue;
        if (key.endsWith("Slugs")) {
          const actual = [...api.searchParams].filter(([name]) => name.startsWith(`${key}[`)).map(([, slug]) => slug).sort();
          if (actual.join(",") !== value.split(",").sort().join(",")) return false;
        } else if (api.searchParams.get(key) !== value) return false;
      }
      const company = expected.pathname.match(/\/company\/([^/]+)/)?.[1];
      return companyExpansion ? api.searchParams.has("companySlugs[0]") : company ? api.searchParams.get("companySlugs[0]") === company : !api.searchParams.has("companySlugs[0]");
    }, { timeout: this.timeoutMs });
    // Observe the rejection even when navigation itself fails.
    void ready.catch(() => undefined);
    if (action) {
      await action();
      this.retrievalUrls[this.retrievalUrls.length - 1] = page.url();
    } else {
      const response = await this.navigateDocument(page, url);
      // The current public layout renders the filtered page directly and uses
      // ordinary page links. The older layout still requires API hydration.
      if (!expected.searchParams.has("jobId") && (await page.content()).includes("_totalCounts")) {
        this.publicPagination = true;
        this.httpStatus = response?.status() ?? null;
        this.verifyPublicPageUrl(expected, page.url());
        this.pages += 1;
        await this.onProgress();
        return;
      }
    }
    const result = await ready.catch((error: unknown) => {
      throw new HttpRequestError(`Levels.fyi did not finish its filtered public request for ${url}: ${error instanceof Error ? error.message : String(error)}. Default/unfiltered page data was not imported.`, null, 1, "page_timeout");
    });
    this.httpStatus = result.status();
    if (result.status() !== 200) this.rejectStatus(result.status(), false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const failure = await Promise.race([result.finished(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HttpRequestError("Levels.fyi's filtered public response did not finish downloading.", null, 1, "page_timeout")), this.timeoutMs);
      })]);
      if (failure) throw new HttpRequestError(`Levels.fyi's filtered public response failed: ${failure.message}`, null, 1, "page_timeout");
    } finally { clearTimeout(timer); }
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.waitForFunction((detail) => detail
      ? !!document.querySelector('[class*="job-details-about"][class*="__markdownText"]')
      : /[\d,]+\s+total jobs/.test(document.body.innerText) && !document.querySelector('[class*="MuiSkeleton"]'), expected.searchParams.has("jobId"), { timeout: this.timeoutMs });
    await this.dismissWelcome(page);
    this.pages += 1;
    await this.onProgress();
  }

  private async navigateDocument(page: Page, url: string): Promise<Response | null> {
    let documentStatus: number | null = null;
    const observe = (response: Response): void => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentStatus = response.status();
    };
    page.on?.("response", observe);
    try {
      let response: Response | null;
      try {
        response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: this.timeoutMs });
      } catch (error) {
        if (documentStatus !== null && documentStatus >= 400) this.rejectStatus(documentStatus, true);
        throwIfAborted(currentSourceAbortSignal());
        if (error instanceof Error && error.name === "TimeoutError") throw error;
        throw new HttpRequestError(`Levels.fyi public document navigation failed: ${error instanceof Error ? error.message : String(error)}`, null, 1, "navigation_error");
      }
      if (response && response.status() >= 400) this.rejectStatus(response.status(), true);
      return response;
    } finally { page.off?.("response", observe); }
  }

  private publicPageMatches(expected: URL, actualValue: string): boolean {
    const actual = new URL(actualValue);
    return actual.origin === expected.origin && actual.pathname === expected.pathname
      && [...expected.searchParams].every(([key, value]) => actual.searchParams.get(key) === value)
      && [...actual.searchParams.keys()].every((key) => key === "jobId" || key === "page" || expected.searchParams.has(key))
      && (actual.searchParams.get("page") ?? "1") === (expected.searchParams.get("page") ?? "1");
  }

  private verifyPublicPageUrl(expected: URL, actualValue: string): void {
    if (!this.publicPageMatches(expected, actualValue)) {
      throw new Error("Levels.fyi public navigation dropped a search filter or returned a different page.");
    }
  }

  private async restorePublicListing(page: Page, before: (url: string) => Promise<void>, expected: URL): Promise<void> {
    if (this.publicPageMatches(expected, page.url())) return;
    const timeout = Math.min(this.timeoutMs, PUBLIC_COMPANY_TIMEOUT_MS);
    await before(expected.href);
    this.retrievalUrls.push(expected.href);
    this.attempts += 1;
    const response = await page.goBack({ waitUntil: "domcontentloaded", timeout });
    if (response && response.status() >= 400) this.rejectStatus(response.status(), true);
    await page.waitForFunction(({ path, number, counts }) => {
      const actual = new URL(location.href);
      return actual.pathname === path && (actual.searchParams.get("page") ?? "1") === number && Boolean(document.querySelector(counts));
    }, { path: expected.pathname, number: expected.searchParams.get("page") ?? "1", counts: PUBLIC_COUNTS }, { timeout });
    this.verifyPublicPageUrl(expected, page.url());
    await this.onProgress();
  }

  private async nextPublicPage(page: Page, before: (url: string) => Promise<void>, next: URL, prior: LevelsFyiRenderedPage): Promise<void> {
    await before(next.href);
    await this.dismissWelcome(page);
    this.retrievalUrls.push(next.href);
    this.attempts += 1;
    const expectedPage = next.searchParams.get("page");
    const priorIds = prior.companies.flatMap(({ jobs }) => jobs.map(({ id }) => id));
    await page.getByRole("link", { name: "Next page", exact: true }).click({ timeout: this.timeoutMs });
    await page.waitForFunction(({ expectedPage, priorIds, selector, counts }) => {
      if (new URL(location.href).searchParams.get("page") !== expectedPage || !document.querySelector(counts)) return false;
      const ids = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector), (anchor) => new URL(anchor.href).searchParams.get("jobId"));
      return ids.some((id) => id && !priorIds.includes(id));
    }, { expectedPage, priorIds, selector: PUBLIC_JOB, counts: PUBLIC_COUNTS }, { timeout: this.timeoutMs });
    this.verifyPublicPageUrl(next, page.url());
    this.pages += 1;
    await this.onProgress();
  }

  private async readPublicDetail(page: Page, before: (url: string) => Promise<void>, item: LevelsFyiListing): Promise<RawJob> {
    const expected = new URL(page.url());
    const selectedId = expected.searchParams.get("jobId");
    const previousPanel = await page.evaluate(({ body, heading }) => [
      document.querySelector(heading)?.textContent?.trim(),
      document.querySelector(body)?.textContent?.trim().slice(0, 800),
    ], { body: DETAIL_BODY, heading: DETAIL_HEADING });
    expected.searchParams.set("jobId", item.id);
    const timeout = Math.min(this.timeoutMs, PUBLIC_DETAIL_TIMEOUT_MS);
    if (selectedId !== item.id) {
      await before(expected.href);
      await this.dismissWelcome(page);
      this.retrievalUrls.push(expected.href);
      this.attempts += 1;
      await page.locator(PUBLIC_JOB).and(page.locator(`a[href$="jobId=${item.id}"], a[href*="jobId=${item.id}&"]`))
        .first().click({ timeout });
    }
    await page.waitForFunction(({ id, title, body, heading, previousPanel, selectedId }) => {
      if (new URL(location.href).searchParams.get("jobId") !== id) return false;
      const activeHeading = [...document.querySelectorAll(heading)].find((element) => element.textContent?.trim() === title);
      const description = document.querySelector(body)?.textContent?.trim();
      return Boolean(activeHeading && description && description.length >= 80
        && (selectedId === id || previousPanel[0] !== title || previousPanel[1] !== description.slice(0, 800)));
    }, { id: item.id, title: item.title, body: DETAIL_BODY, heading: DETAIL_HEADING, previousPanel, selectedId }, { timeout });
    this.verifyPublicPageUrl(expected, page.url());
    return parseLevelsFyiRenderedDetail(await page.content(), item);
  }

  private async capturePublicDetails(
    page: Page,
    before: (url: string) => Promise<void>,
    listings: readonly LevelsFyiListing[],
    details: Map<string, RawJob | Error>,
    limit: number,
  ): Promise<void> {
    if (!this.shouldReadPublicDetail || details.size >= PUBLIC_DETAIL_LIMIT) return;
    const listingPage = new URL(page.url());
    listingPage.searchParams.delete("jobId");
    const candidates = listings.filter((job) => !details.has(job.id) && this.shouldReadPublicDetail?.(job));
    for (const item of candidates.slice(0, Math.min(limit, PUBLIC_DETAIL_LIMIT - details.size))) {
      try {
        details.set(item.id, await this.readPublicDetail(page, before, item));
      } catch (error) {
        throwIfAborted(currentSourceAbortSignal());
        details.set(item.id, error instanceof Error ? error : new Error(String(error)));
        await this.restorePublicListing(page, before, listingPage);
      }
      await this.onProgress();
    }
  }

  private async expandPublicCompany(
    page: Page,
    before: (url: string) => Promise<void>,
    company: CompanyPreview & { slug: string },
    details: Map<string, RawJob | Error>,
  ): Promise<LevelsFyiListing[]> {
    const outer = new URL(page.url());
    outer.searchParams.delete("jobId");
    const target = new URL(outer);
    target.pathname = outer.pathname.replace(/^\/jobs\//, `/jobs/company/${company.slug}/`);
    target.searchParams.delete("page");
    const timeout = Math.min(this.timeoutMs, PUBLIC_COMPANY_TIMEOUT_MS);
    const rows = new Map<string, LevelsFyiListing>();
    try {
      await before(target.href);
      await this.dismissWelcome(page);
      this.retrievalUrls.push(target.href);
      this.attempts += 1;
      const control = page.locator(`${PUBLIC_CARD} a[href="/companies/${company.slug}/jobs"]`).first();
      await control.click({ timeout });
      await page.waitForFunction(({ path, selector }) => location.pathname === path && Boolean(document.querySelector(selector)),
        { path: target.pathname, selector: '[class$="_backToCompaniesButton"]' }, { timeout });
      this.verifyPublicPageUrl(target, page.url());
      this.pages += 1;
      await this.onProgress();

      let current = parseLevelsFyiRenderedPage(await page.content());
      const advertised = current.totalJobs;
      for (let number = 1; ; number += 1) {
        if (current.totalJobs !== advertised || current.companies.length !== 1 || current.companies[0]!.name !== company.name) {
          throw new Error("Levels.fyi returned a changed or mismatched company inventory.");
        }
        const listings = current.companies[0]!.jobs;
        for (const item of listings) rows.set(item.id, item);
        await this.capturePublicDetails(page, before, listings, details, 2);
        if (!current.nextPage) break;
        if (number >= MAX_PAGES) throw new Error("Levels.fyi exceeded its company pagination bound.");
        const expected = new URL(target);
        expected.searchParams.set("page", String(number + 1));
        const next = new URL(current.nextPage, target);
        this.verifyPublicPageUrl(expected, next.href);
        await this.nextPublicPage(page, before, next, current);
        current = parseLevelsFyiRenderedPage(await page.content());
      }
      if (rows.size !== advertised || !company.jobs.every(({ id }) => rows.has(id))) {
        throw new Error("Levels.fyi company results did not contain all advertised jobs and original previews.");
      }
      return [...rows.values()];
    } finally {
      throwIfAborted(currentSourceAbortSignal());
      if (new URL(page.url()).pathname === target.pathname) {
        await before(outer.href);
        await this.dismissWelcome(page);
        this.retrievalUrls.push(outer.href);
        this.attempts += 1;
        await page.getByRole("button", { name: "Back To All Companies", exact: true }).click({ timeout });
        await page.waitForFunction(({ path, number, selector }) => {
          const actual = new URL(location.href);
          return actual.pathname === path && actual.searchParams.get("page") === number
            && Boolean(document.querySelector(selector)) && !document.querySelector('[class$="_backToCompaniesButton"]');
        }, { path: outer.pathname, number: outer.searchParams.get("page"), selector: PUBLIC_COUNTS }, { timeout });
        this.verifyPublicPageUrl(outer, page.url());
        await this.onProgress();
      } else {
        await this.restorePublicListing(page, before, outer);
      }
    }
  }

  private async publicInventory(page: Page, before: (url: string) => Promise<void>, first: LevelsFyiRenderedPage): Promise<LevelsFyiInventory> {
    const jobs = new Map<string, LevelsFyiListing>();
    const companies = new Set<string>();
    let current = first;
    let number = 1;
    let interrupted = false;
    let countsChanged = false;
    let repeatedPreview = false;
    let companyExpansionFailed = false;
    const notes: string[] = [];
    const publicDetails = new Map<string, RawJob | Error>();
    while (true) {
      countsChanged ||= current.totalJobs !== first.totalJobs || current.totalCompanies !== first.totalCompanies;
      const previouslySeen = jobs.size;
      for (const company of current.companies) {
        companies.add(company.name);
        for (const job of company.jobs) {
          if (jobs.has(job.id)) {
            repeatedPreview = true;
            continue;
          }
          this.observedIds.add(job.id);
          jobs.set(job.id, job);
        }
      }
      if (number > 1 && jobs.size === previouslySeen) {
        notes.push(`Public page ${number} supplied no new preview IDs; pagination stopped.`);
        interrupted = true;
        break;
      }
      for (const company of current.companies) {
        if (companyExpansionFailed || company.jobs.length < 3 || !company.slug) continue;
        try {
          for (const item of await this.expandPublicCompany(page, before, { ...company, slug: company.slug }, publicDetails)) {
            this.observedIds.add(item.id);
            jobs.set(item.id, item);
          }
        } catch (error) {
          throwIfAborted(currentSourceAbortSignal());
          companyExpansionFailed = true;
          const message = error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
          notes.push(`Filtered company expansion stopped at ${company.name}: ${message}`);
        }
      }
      try {
        await this.capturePublicDetails(page, before, current.companies.flatMap(({ jobs }) => jobs), publicDetails, 4);
      } catch (error) {
        throwIfAborted(currentSourceAbortSignal());
        const message = error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
        notes.push(`Public listing could not be restored after opening a job panel: ${message}`);
        interrupted = true;
        break;
      }
      if (!current.nextPage) break;
      const next = new URL(current.nextPage, this.sourceUrl);
      number += 1;
      if (number > MAX_PAGES || next.searchParams.get("page") !== String(number)
        || levelsFyiSourceUrl(next.href) !== this.sourceUrl) throw new Error("Levels.fyi published an invalid next-page link.");
      try {
        await this.nextPublicPage(page, before, next, current);
        current = parseLevelsFyiRenderedPage(await page.content());
      } catch (error) {
        throwIfAborted(currentSourceAbortSignal());
        const message = error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
        notes.push(`Public pagination stopped before page ${number}: ${message}.`);
        interrupted = true;
        break;
      }
    }
    const complete = !interrupted && !countsChanged && !repeatedPreview && !companyExpansionFailed
      && companies.size === first.totalCompanies && jobs.size === first.totalJobs;
    if (countsChanged) notes.push("Advertised totals changed across the public pages. Unique previews from eligible filtered pages were retained.");
    if (!complete) notes.push(`Public pages exposed ${jobs.size} distinct previews across ${companies.size} companies. The first page advertised ${first.totalJobs} jobs.`);
    return {
      listings: [...jobs.values()].toSorted((a, b) => b.postingDate.localeCompare(a.postingDate) || a.id.localeCompare(b.id)),
      totalMatchingJobs: first.totalJobs,
      complete,
      ...(this.shouldReadPublicDetail ? { publicDetails } : {}),
      ...(notes.length ? { notes } : {}),
    };
  }

  public async inventory(sourceUrl: string): Promise<LevelsFyiInventory> {
    this.sourceUrl = levelsFyiSourceUrl(sourceUrl);
    return this.browser.withSourcePage(this.sourceUrl, async (page, before) => {
      await this.preparePage(page);
      const all = new Map<string, LevelsFyiListing>();
      const names = new Set<string>();
      let total = -1;
      let companyTotal = -1;
      let pageCount = 1;
      for (let number = 1; number <= pageCount; number += 1) {
        const outer = new URL(this.sourceUrl);
        if (number > 1) outer.searchParams.set("offset", String((number - 1) * 5));
        await this.navigate(page, before, outer.href);
        const preview = parseLevelsFyiRenderedPage(await page.content());
        this.advertisedJobs = preview.totalJobs;
        for (const company of preview.companies) for (const job of company.jobs) this.observedIds.add(job.id);
        this.rootSucceeded = true;
        if (this.publicPagination || preview.publicPagination) {
          this.verifyPublicPageUrl(outer, page.url());
          this.publicPagination = true;
          return this.publicInventory(page, before, preview);
        }
        if (number === 1) {
          total = preview.totalJobs;
          companyTotal = preview.totalCompanies ?? -1;
          if (companyTotal < 0) throw new Error("Levels.fyi omitted its company count.");
          pageCount = Math.max(1, Math.ceil(companyTotal / 5));
          if (pageCount > MAX_PAGES) throw new Error("Levels.fyi exceeded its company pagination bound.");
        }
        if (preview.totalJobs !== total || preview.totalCompanies !== companyTotal) throw new Error("Levels.fyi inventory changed during pagination.");
        for (const company of preview.companies) {
          if (names.has(company.name)) throw new Error("Levels.fyi repeated a company page.");
          names.add(company.name);
          let rows = company.jobs;
          if (rows.length >= 3) {
            const card = page.locator(CARD).filter({ has: page.getByRole("heading", { name: company.name, exact: true }) });
            // A click discovers the site's actual company route, including its slug.
            const expansion = new URL(outer);
            expansion.searchParams.delete("offset");
            await this.navigate(page, before, expansion.href, () => card.getByRole("button", { name: /View all open roles/ }).click(), true);
            await page.waitForURL(/\/jobs\/company\//, { timeout: this.timeoutMs });
            const expandedUrl = new URL(page.url());
            for (const [key, value] of outer.searchParams) if (key !== "offset" && expandedUrl.searchParams.get(key) !== value) throw new Error("Levels.fyi company expansion dropped a search filter.");
            expandedUrl.searchParams.delete("offset");
            expandedUrl.searchParams.delete("jobId");
            let expanded = parseLevelsFyiRenderedPage(await page.content());
            const expected = expanded.totalJobs;
            rows = [];
            const ids = new Set<string>();
            for (let offset = 0; offset < expected; offset += 15) {
              if (offset > 0) {
                expandedUrl.searchParams.set("offset", String(offset));
                await this.navigate(page, before, expandedUrl.href);
                expanded = parseLevelsFyiRenderedPage(await page.content());
              }
              if (expanded.totalJobs !== expected || expanded.companies.length !== 1 || expanded.companies[0]!.name !== company.name) throw new Error("Levels.fyi company inventory changed or returned the wrong company.");
              const next = expanded.companies[0]!.jobs;
              for (const job of next) this.observedIds.add(job.id);
              if (next.length !== Math.min(15, expected - offset)) throw new Error("Levels.fyi truncated a company page.");
              for (const row of next) {
                if (ids.has(row.id)) throw new Error("Levels.fyi repeated a company job page.");
                ids.add(row.id);
                rows.push(row);
              }
            }
            if (rows.length !== expected) throw new Error("Levels.fyi company inventory is incomplete.");
            await this.navigate(page, before, outer.href);
          }
          for (const row of rows) {
            if (all.has(row.id)) throw new Error("Levels.fyi repeated a job across companies.");
            all.set(row.id, row);
          }
        }
      }
      if (names.size !== companyTotal || all.size !== total) throw new Error(`Levels.fyi returned ${all.size} of ${total} advertised jobs across ${names.size} of ${companyTotal} companies.`);
      return { listings: [...all.values()].toSorted((a, b) => b.postingDate.localeCompare(a.postingDate) || a.id.localeCompare(b.id)), totalMatchingJobs: total, complete: true };
    });
  }

  public async detail(item: LevelsFyiListing): Promise<RawJob> {
    return this.browser.withSourcePage(this.sourceUrl, async (page, before) => {
      await this.preparePage(page);
      const url = new URL(this.sourceUrl);
      url.searchParams.set("jobId", item.id);
      await this.navigate(page, before, url.href);
      return parseLevelsFyiRenderedDetail(await page.content(), item);
    });
  }
}
