import { isZshahSource, ZSHAH_JOBS_URL, ZSHAH_README_URL } from "../config/zshahSource.js";
import { isDreamworkSource, DREAMWORK_JOBS_URL, DREAMWORK_README_URL } from "../config/dreamworkSource.js";
import { extractDreamworkInventory } from "../extractors/dreamwork.js";
import { SURYA_JOBS_URL, SURYA_LISTING_CATEGORIES, SURYA_RAW_BASE_URL, isSuryaSource } from "../config/suryaSource.js";
import { extractSuryaInventory } from "../extractors/surya.js";
import { INTERN_ATLAS_JOBS_URL, isInternAtlasSource } from "../config/internAtlasSource.js";
import { extractInternAtlasInventory } from "../extractors/internAtlas.js";
import { getZapplySource, isZapplySource } from "../config/zapplySource.js";
import { GRIND_CANADA_README_URL, isGrindCanadaSource } from "../config/grindCanadaSource.js";
import { APPLY_GUY_JOBS_URL, APPLY_GUY_README_URL, isApplyGuySource } from "../config/applyGuySource.js";
import { CANADA_CS_README_URL, isCanadaCsSource } from "../config/canadaCsSource.js";
import { MICHELLE_CANADA_README_URL, isMichelleCanadaSource } from "../config/michelleCanadaSource.js";
import { CANADIAN_INTERNSHIP_LIST_README_URL, isCanadianInternshipListSource } from "../config/canadianInternshipListSource.js";
import { CANADIAN_TECH_README_URL, isCanadianTechSource } from "../config/canadianTechSource.js";
import type { FetchFailure, PageSnapshot } from "../domain/types.js";
import { extractPublicBoardJobs } from "../extractors/publicBoards.js";
import { extractZshahDashboardInventory } from "../extractors/zshah.js";
import { extractApplyGuyInventory } from "../extractors/applyGuy.js";
import { canonicalizeUrl, redactSensitiveUrl } from "../utils/url.js";
import type { Logger } from "../utils/logger.js";
import { HttpClient, HttpRequestError, isTransientHttpRequestError } from "./http.js";
import { mapBounded } from "./staticAdapters.js";
import { snapshotFromStructuredJson } from "./adapters/static.js";
import { CrawlCancelledError, CrawlDeadlineExceededError, SourceStalledError, currentSourceAbortSignal, throwIfAborted } from "../domain/cancellation.js";

function throwIfCancelled(error: unknown): void {
  throwIfAborted(currentSourceAbortSignal());
  if (error instanceof CrawlCancelledError || error instanceof CrawlDeadlineExceededError || error instanceof SourceStalledError) throw error;
}

interface RepositoryEntry {
  name?: unknown;
  path?: unknown;
  type?: unknown;
  download_url?: unknown;
}

interface RepositoryMetadata {
  default_branch?: unknown;
  html_url?: unknown;
}

export interface GitHubAdapterResult {
  snapshots: PageSnapshot[];
  retrievalMethod: string;
  retrievalUrls: string[];
  attempts: number;
  httpStatus: number | null;
  notes: string[];
  failures?: FetchFailure[];
  inventoryComplete?: boolean;
}

const GITHUB_REQUEST_TIMEOUT_MS = 30_000;

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export interface GitHubRepositoryParts {
  owner: string;
  repository: string;
  requestedPath: string | null;
  branch: string | null;
}

export function repositoryParts(sourceUrl: string): GitHubRepositoryParts | null {
  const url = new URL(canonicalizeUrl(sourceUrl));
  if (!/(^|\.)github\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repository = parts[1]?.replace(/\.git$/i, "");
  if (!owner || !repository) return null;
  if (parts[2] === "blob" || parts[2] === "tree") {
    // GitHub's web route is /owner/repo/(blob|tree)/<ref>/<path>. A ref may
    // contain slashes, so query ?ref= is preferred when present; otherwise we
    // use the first segment and let the metadata default branch resolve normal
    // URLs. The raw/API fallback below still handles nested file paths.
    const routeParts = parts.slice(3);
    const requestedRef = url.searchParams.get("ref")?.trim() || null;
    const branch = requestedRef ?? routeParts[0] ?? null;
    const requestedPath = routeParts.slice(1).join("/") || null;
    return { owner, repository, requestedPath, branch };
  }
  return { owner, repository, requestedPath: null, branch: null };
}

function isMarkdownFile(entry: RepositoryEntry): boolean {
  const name = stringValue(entry.name)?.toLocaleLowerCase() ?? "";
  if (entry.type !== "file" || !/\.(?:md|markdown|mdown)$/i.test(name)) return false;
  return true;
}

function isRepositoryDirectory(entry: RepositoryEntry): boolean {
  const path = stringValue(entry.path);
  return entry.type === "dir" && Boolean(path)
    && !/(?:^|\/)(?:\.[^/]+|digests?|archive[sd]?|history|historical|docs?|tests?|scripts?|assets?|images?|node_modules)(?:\/|$)/i.test(path!);
}

function jsonValue(body: string): unknown {
  try { return JSON.parse(body) as unknown; } catch { return null; }
}

function encodeRepositoryPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

function entriesFrom(body: string): RepositoryEntry[] {
  const parsed = jsonValue(body);
  return Array.isArray(parsed) ? parsed.filter((value): value is RepositoryEntry => typeof value === "object" && value !== null) : [];
}

function snapshotFromMarkdown(markdown: string, rawUrl: string, title: string): PageSnapshot {
  return {
    requestedUrl: rawUrl,
    url: rawUrl,
    status: 200,
    contentType: "text/markdown",
    title,
    html: `<pre>${markdown.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>`,
    text: markdown,
    links: [],
    fetchedAt: new Date().toISOString(),
  };
}

export class GitHubSourceAdapter {
  public constructor(
    private readonly logger: Logger,
    private readonly http: HttpClient,
  ) {}

  public canHandle(sourceUrl: string): boolean {
    if (isGrindCanadaSource(sourceUrl)) return true;
    if (isSuryaSource(sourceUrl)) return true;
    if (isInternAtlasSource(sourceUrl)) return true;
    if (isZapplySource(sourceUrl)) return true;
    if (isApplyGuySource(sourceUrl)) return true;
    if (isCanadaCsSource(sourceUrl)) return true;
    if (isMichelleCanadaSource(sourceUrl)) return true;
    if (isCanadianInternshipListSource(sourceUrl)) return true;
    if (isCanadianTechSource(sourceUrl)) return true;
    if (isZshahSource(sourceUrl)) return true;
    try { return /(^|\.)github\.com$/i.test(new URL(sourceUrl).hostname); } catch { return false; }
  }

  public async collect(sourceUrl: string): Promise<GitHubAdapterResult> {
    const repository = repositoryParts(sourceUrl);
    if (repository?.owner.toLowerCase() === "hanzili" && repository.repository.toLowerCase() === "canada_sde_intern_position") {
      const result = await this.collectRepository(sourceUrl);
      const explicitlyEmpty = result.snapshots.some((snapshot) =>
        /^#{1,3} .*Canadian CS Internship Positions/mu.test(snapshot.text)
        && /^[*_ ]*No roles currently[*. _]*$/imu.test(snapshot.text)
        && !extractPublicBoardJobs(snapshot).length);
      return {
        ...result,
        inventoryComplete: false,
        notes: [
          ...(explicitlyEmpty ? ["The source explicitly publishes no current roles. Previously discovered postings remain in the catalog."] : []),
          ...result.notes.filter((note) => !explicitlyEmpty || !note.includes("no parseable internship table rows")),
        ],
      };
    }
    if (isCanadianInternshipListSource(sourceUrl)) {
      const result = await this.collectRepository(CANADIAN_INTERNSHIP_LIST_README_URL);
      return {
        ...result,
        inventoryComplete: false,
        notes: ["The Canadian Internship List is a curated README inventory; omission alone does not establish that an employer closed a listing.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    if (isCanadianTechSource(sourceUrl)) {
      // The repository also publishes README-2026.md. Restrict discovery to
      // the current inventory even when given the repository root or raw URL.
      const result = await this.collectRepository(CANADIAN_TECH_README_URL);
      return {
        ...result,
        inventoryComplete: false,
        notes: ["Canadian Tech Internships publishes a curated 2027 README; omission alone does not establish that an employer closed a listing.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    if (isGrindCanadaSource(sourceUrl)) {
      const result = await this.collectRepository(GRIND_CANADA_README_URL);
      return {
        ...result,
        // The daily README is capped at recent postings. Disappearing from
        // this inventory does not establish that an employer closed a role.
        inventoryComplete: false,
        notes: ["Grind Canada publishes a capped recent-postings README; missing historical listings are retained.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    if (isSuryaSource(sourceUrl)) return this.collectSuryaSource(sourceUrl);
    if (isInternAtlasSource(sourceUrl)) return this.collectInternAtlasSource(sourceUrl);
    if (isMichelleCanadaSource(sourceUrl)) {
      const result = await this.collectRepository(MICHELLE_CANADA_README_URL, ["OFFSEASON_README.md"]);
      return {
        ...result,
        inventoryComplete: false,
        notes: ["Michelle Okolie publishes curated summer and off-season README tables; omission alone does not establish that an employer closed a listing.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    if (isCanadaCsSource(sourceUrl)) {
      const result = await this.collectRepository(CANADA_CS_README_URL);
      return {
        ...result,
        inventoryComplete: false,
        notes: ["Canada CS publishes a curated csjobs.ca README inventory; omission alone does not establish that an employer closed a listing.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    const zapply = getZapplySource(sourceUrl);
    if (zapply) {
      const result = await this.collectRepository(zapply.readmeUrl);
      return {
        ...result,
        // The README advertises fresh listings under two weeks old. Aging
        // out of that window is not evidence that an employer closed a job.
        inventoryComplete: false,
        notes: ["Zapply publishes a rolling two-week README inventory; missing historical listings are retained.", ...result.notes],
        failures: result.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      };
    }
    if (isApplyGuySource(sourceUrl)) return this.collectApplyGuySource(sourceUrl);
    if (isZshahSource(sourceUrl)) return this.collectZshahSource(sourceUrl);
    if (isDreamworkSource(sourceUrl)) return this.collectDreamworkSource(sourceUrl);
    return this.collectRepository(sourceUrl);
  }

  private async collectInternAtlasSource(sourceUrl: string): Promise<GitHubAdapterResult> {
    let attempts = 0;
    try {
      const response = await this.http.get(INTERN_ATLAS_JOBS_URL, {
        cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS, maxResponseBodyBytes: 48_000_000,
      });
      attempts += response.attempts;
      const snapshot = snapshotFromStructuredJson(response, response.body, INTERN_ATLAS_JOBS_URL);
      const inventory = extractInternAtlasInventory(snapshot);
      const notes = [
        ...(!inventory.complete ? ["The InternAtlas export count or rows failed validation; inventory coverage is incomplete."] : []),
        ...(response.stale ? ["The cached InternAtlas export is stale; inventory coverage is incomplete."] : []),
      ];
      return {
        snapshots: inventory.complete || inventory.jobs.length > 0 ? [snapshot] : [],
        retrievalMethod: "InternAtlas public JSON export", retrievalUrls: [INTERN_ATLAS_JOBS_URL],
        attempts, httpStatus: response.status, notes,
        failures: inventory.complete ? [] : [{
          sourceUrl, url: INTERN_ATLAS_JOBS_URL, errorType: "parse_error", message: notes[0]!,
          statusCode: response.status, retryCount: Math.max(0, response.attempts - 1), occurredAt: new Date().toISOString(),
        }],
        inventoryComplete: inventory.complete && !response.stale,
      };
    } catch (error) {
      throwIfCancelled(error);
      const failure: FetchFailure = {
        sourceUrl, url: INTERN_ATLAS_JOBS_URL,
        errorType: error instanceof HttpRequestError ? error.errorType : "parse_error",
        message: error instanceof Error ? error.message : String(error),
        statusCode: error instanceof HttpRequestError ? error.statusCode : null,
        retryCount: error instanceof HttpRequestError ? error.attempts : 0, occurredAt: new Date().toISOString(),
      };
      return {
        snapshots: [], retrievalMethod: "InternAtlas public JSON export", retrievalUrls: [INTERN_ATLAS_JOBS_URL],
        attempts: attempts + failure.retryCount + 1, httpStatus: failure.statusCode,
        notes: ["The InternAtlas export was unavailable; inventory coverage is incomplete."],
        failures: [failure], inventoryComplete: false,
      };
    }
  }

  private async collectSuryaSource(sourceUrl: string): Promise<GitHubAdapterResult> {
    const coverageNote = "The Surya tracker can omit unavailable upstream feeds; missing listings are retained because absence alone does not establish closure.";
    const notes = [coverageNote];
    const failures: FetchFailure[] = [];
    let attempts = 0;
    let httpStatus: number | null = null;
    try {
      const response = await this.http.get(SURYA_JOBS_URL, {
        cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS, maxResponseBodyBytes: 24_000_000,
      });
      attempts += response.attempts;
      httpStatus = response.status;
      const snapshot = snapshotFromStructuredJson(response, response.body, SURYA_JOBS_URL);
      if (extractSuryaInventory(snapshot).valid) {
        return {
          snapshots: [snapshot], retrievalMethod: "Surya tracker public JSON feed",
          retrievalUrls: [SURYA_JOBS_URL], attempts, httpStatus, notes: [
            ...notes, ...(response.stale ? ["The cached Surya tracker feed is stale."] : []),
          ], failures: [], inventoryComplete: false,
        };
      }
      failures.push({
        sourceUrl, url: SURYA_JOBS_URL, errorType: "parse_error",
        message: "The Surya tracker JSON feed did not expose a valid active listing inventory.",
        statusCode: response.status, retryCount: Math.max(0, response.attempts - 1), occurredAt: new Date().toISOString(),
      });
    } catch (error) {
      throwIfCancelled(error);
      attempts += error instanceof HttpRequestError ? error.attempts + 1 : 1;
      if (error instanceof HttpRequestError) httpStatus = error.statusCode;
      failures.push({
        sourceUrl, url: SURYA_JOBS_URL,
        errorType: error instanceof HttpRequestError ? error.errorType : "http_error",
        message: error instanceof Error ? error.message : String(error),
        statusCode: error instanceof HttpRequestError ? error.statusCode : null,
        retryCount: error instanceof HttpRequestError ? error.attempts : 0, occurredAt: new Date().toISOString(),
      });
    }
    notes.push("The JSON feed was unavailable or malformed; using the six current category tables as an incomplete fallback.");
    // The README is an index. Avoid application trackers, Top 20 picks,
    // historical digests, and the separately maintained domestic India list.
    const fallbackUrls = SURYA_LISTING_CATEGORIES.map((category) => `${SURYA_RAW_BASE_URL}/listings/${category}.md`);
    const results = await mapBounded(fallbackUrls, 3, async (url) => this.http.get(url, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS }));
    const snapshots: PageSnapshot[] = [];
    for (const [index, result] of results.entries()) {
      const url = fallbackUrls[index]!;
      if (result.status === "fulfilled") {
        attempts += result.value.attempts;
        httpStatus = result.value.status;
        snapshots.push(snapshotFromMarkdown(result.value.body, url, url.split("/").pop()!));
      } else {
        const error: unknown = result.reason;
        throwIfCancelled(error);
        attempts += error instanceof HttpRequestError ? error.attempts + 1 : 1;
        if (snapshots.length === 0 && error instanceof HttpRequestError) httpStatus = error.statusCode;
        failures.push({
          sourceUrl, url, errorType: error instanceof HttpRequestError ? error.errorType : "http_error",
          message: error instanceof Error ? error.message : String(error),
          statusCode: error instanceof HttpRequestError ? error.statusCode : null,
          retryCount: error instanceof HttpRequestError ? error.attempts : 0, occurredAt: new Date().toISOString(),
        });
      }
    }
    return {
      snapshots, retrievalMethod: "Surya tracker category Markdown fallback",
      retrievalUrls: snapshots.map(({ url }) => url), attempts, httpStatus,
      notes, failures, inventoryComplete: false,
    };
  }

  private async collectApplyGuySource(sourceUrl: string): Promise<GitHubAdapterResult> {
    const coverageNote = "Apply Guy publishes only internships posted within the last 30 days; missing listings are retained because aging out does not establish closure.";
    let attempts = 0;
    let feedFailure: FetchFailure;
    try {
      const response = await this.http.get(APPLY_GUY_JOBS_URL, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
      attempts += response.attempts;
      const snapshot = snapshotFromStructuredJson(response, response.body, APPLY_GUY_JOBS_URL);
      if (extractApplyGuyInventory(snapshot).valid) {
        return {
          snapshots: [snapshot], retrievalMethod: "Apply Guy public JSON feed",
          retrievalUrls: [APPLY_GUY_JOBS_URL], attempts, httpStatus: response.status,
          notes: [coverageNote, ...(response.stale ? ["The cached Apply Guy feed is stale."] : [])],
          failures: [], inventoryComplete: false,
        };
      }
      feedFailure = {
        sourceUrl, url: APPLY_GUY_JOBS_URL, errorType: "parse_error",
        message: "The Apply Guy JSON feed did not expose a valid internship inventory.",
        statusCode: response.status, retryCount: Math.max(0, response.attempts - 1), occurredAt: new Date().toISOString(),
      };
    } catch (error) {
      throwIfCancelled(error);
      if (error instanceof HttpRequestError) attempts += error.attempts + 1;
      feedFailure = {
        sourceUrl, url: APPLY_GUY_JOBS_URL,
        errorType: error instanceof HttpRequestError ? error.errorType : "http_error",
        message: error instanceof Error ? error.message : String(error),
        statusCode: error instanceof HttpRequestError ? error.statusCode : null,
        retryCount: error instanceof HttpRequestError ? error.attempts : 0, occurredAt: new Date().toISOString(),
      };
    }
    const fallback = await this.collectRepository(APPLY_GUY_README_URL);
    return {
      ...fallback, retrievalMethod: `Apply Guy README fallback (${fallback.retrievalMethod})`,
      attempts: attempts + fallback.attempts, inventoryComplete: false,
      notes: [coverageNote, `Apply Guy JSON feed unavailable: ${feedFailure.message}`, ...fallback.notes],
      failures: [feedFailure, ...(fallback.failures ?? []).map((failure) => ({ ...failure, sourceUrl }))],
    };
  }

  private async collectDreamworkSource(sourceUrl: string): Promise<GitHubAdapterResult> {
    let attempts = 0;
    let feedFailure: FetchFailure;
    try {
      const response = await this.http.get(DREAMWORK_JOBS_URL, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
      attempts += response.attempts;
      const snapshot = snapshotFromStructuredJson(response, response.body);
      const inventory = extractDreamworkInventory(snapshot);
      const notes: string[] = [];
      const failures: FetchFailure[] = [];
      if (!inventory.complete) {
        notes.push("The Dreamwork JSON inventory has invalid rows, duplicate IDs, an inconsistent count, or exceeds the 5,000-listing limit; coverage is incomplete.");
        failures.push({
          sourceUrl, url: DREAMWORK_JOBS_URL, errorType: "parse_error",
          message: notes[0]!, statusCode: response.status,
          retryCount: Math.max(0, response.attempts - 1), occurredAt: new Date().toISOString(),
        });
      }
      if (response.stale) notes.push("The cached Dreamwork JSON inventory is stale; coverage is incomplete.");
      // Retain valid rows from a partial inventory instead of replacing them
      // with the README's smaller selection.
      if (inventory.complete || inventory.jobs.length > 0) {
        return {
          snapshots: [snapshot], retrievalMethod: "Dreamwork public tech JSON inventory",
          retrievalUrls: [snapshot.url], attempts, httpStatus: response.status,
          notes, failures, inventoryComplete: inventory.complete && !response.stale,
        };
      }
      feedFailure = failures[0]!;
    } catch (error) {
      throwIfCancelled(error);
      if (error instanceof HttpRequestError) attempts += error.attempts + 1;
      feedFailure = {
        sourceUrl, url: DREAMWORK_JOBS_URL,
        errorType: error instanceof HttpRequestError ? error.errorType : "parse_error",
        message: `The Dreamwork JSON inventory was unavailable: ${error instanceof Error ? error.message : String(error)}`,
        statusCode: error instanceof HttpRequestError ? error.statusCode : null,
        retryCount: error instanceof HttpRequestError ? error.attempts : 0,
        occurredAt: new Date().toISOString(),
      };
    }
    const fallback = await this.collectRepository(DREAMWORK_README_URL);
    return {
      ...fallback,
      retrievalMethod: `Dreamwork README fallback (${fallback.retrievalMethod})`,
      attempts: attempts + fallback.attempts,
      notes: [feedFailure.message, "The README fallback has incomplete inventory coverage; sibling business, crypto, and international lists are outside this tech source.", ...fallback.notes],
      failures: [feedFailure, ...(fallback.failures ?? []).map((failure) => ({ ...failure, sourceUrl }))],
      inventoryComplete: false,
    };
  }

  private async collectZshahSource(sourceUrl: string): Promise<GitHubAdapterResult> {
    let attempts = 0;
    let fallbackReason: string;
    let dashboardFailure: FetchFailure | undefined;
    try {
      const response = await this.http.get(ZSHAH_JOBS_URL, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
      attempts += response.attempts;
      const snapshot = snapshotFromStructuredJson(response, response.body);
      const inventory = extractZshahDashboardInventory(snapshot);
      if (inventory.complete) {
        return {
          snapshots: [snapshot], retrievalMethod: "zshah live dashboard JSON export",
          retrievalUrls: [snapshot.url], attempts, httpStatus: response.status,
          notes: response.stale ? ["The cached dashboard export is stale; inventory coverage is incomplete."] : [],
          failures: [], inventoryComplete: !response.stale,
        };
      }
      fallbackReason = "The dashboard JSON export did not expose a complete, parseable internship inventory.";
      dashboardFailure = {
        sourceUrl, url: ZSHAH_JOBS_URL, errorType: "parse_error",
        message: fallbackReason, statusCode: response.status,
        retryCount: Math.max(0, response.attempts - 1), occurredAt: new Date().toISOString(),
      };
    } catch (error) {
      throwIfCancelled(error);
      if (error instanceof HttpRequestError) attempts += error.attempts + 1;
      fallbackReason = `The dashboard was unavailable: ${error instanceof Error ? error.message : String(error)}`;
      dashboardFailure = {
        sourceUrl, url: ZSHAH_JOBS_URL,
        errorType: error instanceof HttpRequestError ? error.errorType : "parse_error",
        message: fallbackReason,
        statusCode: error instanceof HttpRequestError ? error.statusCode : null,
        retryCount: error instanceof HttpRequestError ? error.attempts : 0,
        occurredAt: new Date().toISOString(),
      };
    }
    // The README lists only a subset of the dashboard. Never inspect sibling
    // files or use that smaller fallback to close unseen dashboard listings.
    const fallback = await this.collectRepository(ZSHAH_README_URL);
    return {
      ...fallback,
      retrievalMethod: `zshah README fallback (${fallback.retrievalMethod})`,
      attempts: attempts + fallback.attempts,
      notes: [fallbackReason, "The README is a limited fallback; dashboard inventory coverage is incomplete.", ...fallback.notes],
      failures: [
        ...(dashboardFailure ? [dashboardFailure] : []),
        ...fallback.failures?.map((failure) => ({ ...failure, sourceUrl })) ?? [],
      ],
      inventoryComplete: false,
    };
  }

  private async collectRepository(sourceUrl: string, additionalMarkdownPaths: readonly string[] = []): Promise<GitHubAdapterResult> {
    this.logger.debug("GITHUB", `Collecting ${redactSensitiveUrl(sourceUrl)} through API/raw transport.`);
    const parts = repositoryParts(sourceUrl);
    if (!parts) {
      return { snapshots: [], retrievalMethod: "GitHub API", retrievalUrls: [], attempts: 0, httpStatus: 400, notes: ["The GitHub URL did not identify a repository."] };
    }
    const apiBase = `https://api.github.com/repos/${encodeURIComponent(parts.owner)}/${encodeURIComponent(parts.repository)}`;
    const notes: string[] = [];
    const failures: FetchFailure[] = [];
    let attempts = 0;
    let lastStatus: number | null = null;
    let branch = parts.branch;
    let apiSucceeded = false;
    let entries: RepositoryEntry[] = [];
    const requestedFile = parts.requestedPath && /\.(?:md|markdown|mdown)$/i.test(parts.requestedPath);
    const token = process.env.GITHUB_TOKEN?.trim();
    const authHeaders: HeadersInit = token ? { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } : { accept: "application/vnd.github+json" };

    try {
      const metadataResponse = await this.http.get(apiBase, { headers: authHeaders, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
      attempts += metadataResponse.attempts;
      lastStatus = metadataResponse.status;
      const metadata = jsonValue(metadataResponse.body) as RepositoryMetadata | null;
      branch ??= stringValue(metadata?.default_branch);
      if (branch && !requestedFile) {
        const rootResponse = await this.http.get(`${apiBase}/contents/?ref=${encodeURIComponent(branch)}`, { headers: authHeaders, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
        attempts += rootResponse.attempts;
        lastStatus = rootResponse.status;
        entries = entriesFrom(rootResponse.body);
        apiSucceeded = true;
      }
      if (branch && requestedFile) apiSucceeded = true;
    } catch (error) {
      throwIfCancelled(error);
      if (error instanceof HttpRequestError) {
        attempts += error.attempts + 1;
        lastStatus = error.statusCode;
        const rateRemaining = error.headers["x-ratelimit-remaining"];
        const rateReset = error.headers["x-ratelimit-reset"];
        if (rateRemaining === "0") {
          notes.push(`GitHub API rate limit exhausted${rateReset ? ` until ${new Date(Number(rateReset) * 1_000).toISOString()}` : ""}; using raw files.`);
        } else {
          notes.push(`GitHub API was unavailable (${error.message}); using raw files where possible.`);
        }
      } else {
        notes.push(`GitHub API failed; using raw files where possible.`);
      }
    }

    const files = new Map<string, RepositoryEntry>();
    if (parts.requestedPath) files.set(parts.requestedPath, { name: parts.requestedPath.split("/").pop(), path: parts.requestedPath, type: "file" });
    for (const path of additionalMarkdownPaths) files.set(path, { name: path.split("/").pop(), path, type: "file" });
    for (const entry of entries) {
      if (isMarkdownFile(entry)) {
        const path = stringValue(entry.path);
        if (path) files.set(path, entry);
      }
    }

    // A small bounded directory walk catches repos that keep their list in an
    // `internships/` or `jobs/` folder without turning GitHub into a crawler.
    if (apiSucceeded && branch && !requestedFile) {
      const ref = branch;
      const directories = entries.filter(isRepositoryDirectory).slice(0, 8);
      const directoryResults = await mapBounded(directories, 4, async (directory) => {
        const path = stringValue(directory.path);
        if (!path) return { path: "", entries: [] as RepositoryEntry[] };
        const response = await this.http.get(`${apiBase}/contents/${encodeRepositoryPath(path)}?ref=${encodeURIComponent(ref)}`, { headers: authHeaders, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
        return { path, entries: entriesFrom(response.body), attempts: response.attempts, status: response.status };
      });
      for (const [index, result] of directoryResults.entries()) {
        const path = stringValue(directories[index]?.path);
        if (!path) continue;
        if (result.status === "fulfilled") {
          attempts += result.value.attempts ?? 0;
          lastStatus = result.value.status ?? lastStatus;
          for (const entry of result.value.entries) {
            if (!isMarkdownFile(entry)) continue;
            const filePath = stringValue(entry.path);
            if (filePath) files.set(filePath, entry);
          }
        } else {
          throwIfCancelled(result.reason);
          const reason = result.reason instanceof Error ? result.reason : new Error(String(result.reason));
          notes.push(`Could not inspect GitHub directory ${path}: ${reason.message}`);
          failures.push({
            sourceUrl,
            url: `${apiBase}/contents/${encodeRepositoryPath(path)}?ref=${encodeURIComponent(ref)}`,
            errorType: reason instanceof HttpRequestError ? reason.errorType : "http_error",
            message: reason.message,
            statusCode: reason instanceof HttpRequestError ? reason.statusCode : null,
            retryCount: reason instanceof HttpRequestError ? reason.attempts : 0,
            occurredAt: new Date().toISOString(),
          });
        }
      }
    }

    if (!branch) branch = "main";
    if (files.size === 0) {
      for (const path of ["README.md", "README-2027.md", "INTERNSHIPS.md", "INTERN.md", "JOBS.md", "NEWGRAD.md"]) {
        files.set(path, { name: path, path, type: "file" });
      }
    }

    const fileEntries = [...files.entries()];
    const fileResults = await mapBounded(fileEntries, 6, async ([path, entry]) => {
      const rawUrl = `https://raw.githubusercontent.com/${parts.owner}/${parts.repository}/${encodeURIComponent(branch).replaceAll("%2F", "/")}/${path.split("/").map(encodeURIComponent).join("/")}`;
      let markdown: string | null = null;
      let fileAttempts = 0;
      // Repository listings expose download_url for public files. Prefer it
      // to spending a second API quota unit per file; synthetic/requested
      // paths without that field use the API content endpoint first to retain
      // support for private authenticated repositories.
      const downloadUrl = stringValue(entry.download_url);
      if (downloadUrl) {
        try {
          const response = await this.http.get(downloadUrl, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
          fileAttempts += response.attempts;
          markdown = response.body;
          return { path, entry, rawUrl, markdown, attempts: fileAttempts, status: response.status };
        } catch (error) {
          throwIfCancelled(error);
          if (error instanceof HttpRequestError) fileAttempts += error.attempts + 1;
          if (!(error instanceof HttpRequestError && error.statusCode === 404)) {
            if (!apiSucceeded || !isTransientHttpRequestError(error)) {
              throw new Error(`Could not retrieve ${redactSensitiveUrl(downloadUrl)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
            }
          }
        }
      }
      if (apiSucceeded) {
        try {
          const response = await this.http.get(`${apiBase}/contents/${encodeRepositoryPath(path)}?ref=${encodeURIComponent(branch)}`, { headers: authHeaders, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
          fileAttempts += response.attempts;
          const payload = jsonValue(response.body) as { content?: unknown; encoding?: unknown } | null;
          if (payload?.encoding === "base64" && typeof payload.content === "string") {
            markdown = Buffer.from(payload.content.replace(/\s+/g, ""), "base64").toString("utf8");
          } else if (response.contentType.includes("text") || response.body.startsWith("#") || response.body.includes("|")) {
            markdown = response.body;
          }
          if (markdown) return { path, entry, rawUrl, markdown, attempts: fileAttempts, status: response.status };
        } catch (error) {
          throwIfCancelled(error);
          if (error instanceof HttpRequestError) fileAttempts += error.attempts + 1;
          notes.push(`GitHub API file fetch failed for ${path}; trying raw content.`);
        }
      }
      let response;
      try {
        response = await this.http.get(rawUrl, { cache: true, timeoutMs: GITHUB_REQUEST_TIMEOUT_MS });
      } catch (error) {
        throwIfCancelled(error);
        if (error instanceof HttpRequestError) {
          throw new HttpRequestError(error.message, error.statusCode, fileAttempts + error.attempts, error.errorType, error.retryAfterMs, error.headers);
        }
        throw error;
      }
      fileAttempts += response.attempts;
      markdown = response.body;
      return { path, entry, rawUrl, markdown, attempts: fileAttempts, status: response.status };
    });
    const snapshots: PageSnapshot[] = [];
    const retrievalUrls: string[] = [];
    for (const [index, result] of fileResults.entries()) {
      if (result.status === "rejected") {
        throwIfCancelled(result.reason);
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
        notes.push(`Could not retrieve a GitHub Markdown file: ${reason}`);
        const entry = fileEntries[index];
        const path = entry?.[0] ?? "unknown";
        const rawUrl = `https://raw.githubusercontent.com/${parts.owner}/${parts.repository}/${encodeURIComponent(branch).replaceAll("%2F", "/")}/${path.split("/").map(encodeURIComponent).join("/")}`;
        const cause = result.reason instanceof Error && result.reason.cause instanceof HttpRequestError ? result.reason.cause : result.reason instanceof HttpRequestError ? result.reason : null;
        const failureError = cause ?? (result.reason instanceof HttpRequestError ? result.reason : null);
        const rawAttempts = failureError?.attempts ?? 0;
        attempts += rawAttempts + 1;
        failures.push({
          sourceUrl,
          url: rawUrl,
          errorType: failureError?.errorType ?? "http_error",
          message: result.reason instanceof Error ? result.reason.message : String(result.reason),
          statusCode: failureError?.statusCode ?? null,
          retryCount: rawAttempts,
          occurredAt: new Date().toISOString(),
        });
        continue;
      }
      attempts += result.value.attempts;
      lastStatus = result.value.status;
      if (!result.value.markdown?.trim()) continue;
      snapshots.push(snapshotFromMarkdown(result.value.markdown, result.value.rawUrl, stringValue(result.value.entry.name) ?? result.value.path));
      retrievalUrls.push(result.value.rawUrl);
    }

    const jobs = snapshots.flatMap((snapshot) => extractPublicBoardJobs(snapshot));
    if (jobs.length === 0) notes.push("Retrieved GitHub Markdown files but no parseable internship table rows were found.");
    const result = {
      snapshots,
      retrievalMethod: apiSucceeded ? (token ? "GitHub REST API (authenticated)" : "GitHub REST API") : "raw.githubusercontent.com",
      retrievalUrls,
      attempts,
      httpStatus: lastStatus,
      notes,
      failures,
    };
    this.logger.debug("GITHUB", `Retrieved ${snapshots.length} Markdown files from ${parts.owner}/${parts.repository}.`);
    return result;
  }
}

export { GitHubSourceAdapter as GitHubAdapter };
