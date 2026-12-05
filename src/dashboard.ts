import { earliestPostingDate, hasMirrorOnlyPostingDate, normalizePostingDate } from "./parsing/postingDate.js";
import { csJobsInactiveAt } from "./verification/csJobs.js";
import { normalizedJobUrl } from "./utils/url.js";
import { readListingDestinations } from "./deduplication/destinations.js";
import { isRecentListing, listingDuplicateCutoff } from "./deduplication/window.js";
import "./config/env.js";

import { accountActionScope, accountActionReadTable, accountActionUserId, accountActionCacheKey, ensureAccountActionSchema, listingActionReadTable } from "./database/accountActions.js";
import { dashboardAccountAccess } from "./dashboard/privateAccess.js";
import { servePriceWatch } from "./priceWatch/http.js";
import { serveDeals } from "./deals/http.js";
import { ensureDashboardCatalogIndex } from "./database/dashboardCatalog.js";
import { catalogScope, currentCatalogScope, canadaCatalogRowIds, type CatalogScope } from "./dashboard/catalogScope.js";
import { readFeedSnapshot, writeFeedSnapshot } from "./dashboard/feedSnapshot.js";
import { RevisionedProjectionCache } from "./dashboard/projectionCache.js";
import { serveStatic as serveCachedStatic } from "./dashboard/static.js";
import { encodeResponseBody, responseWouldUseContentEncoding } from "./dashboard/http.js";
// Today feature is dormant for now.
// import { buildTodayListings, readTodayVisit, recordTodayVisit, saveApplicationReminders, todayPageHtml } from "./dashboard/today.js";
// import { DashboardValidationError as TodayValidationError } from "./dashboard/http.js";

import { createApplicationDraft } from "./resume/drafts.js";
import { generateResume, compileResumePdf, ResumeError } from "./resume/service.js";
import { resumeSchema } from "./resume/tailor.js";
import { resolveResumeForRequest } from "./resume/profile.js";
import { handleResumeProfileRequest } from "./resume/profileHttp.js";
import { handleBrowserHelperRequest } from "./browserHelper/http.js";
import { recordBrowserHelperApplication } from "./browserHelper/tracker.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalizeUrl, isAggregatorUrl, isJobrightUrl, isZapplyUrl } from "./utils/url.js";
import { directApplicationOverride } from "./config/directApplicationOverrides.js";
import { isRetiredInternListSource, RETIRED_INTERN_LIST_MESSAGE } from "./config/retiredSources.js";
import { isAllowedPostingLocation, parseLocations } from "./parsing/locations.js";
import {
  STATIC_CONFIGURED_SOURCES,
  normalizeCatalogSourceUrl,
  readConfiguredSources as readConfiguredSourceUrls,
  readConfiguredSourcesAtPath as readConfiguredSourceUrlsAtPath,
} from "./config/sourceCatalog.js";
import { visibleProvenanceSources } from "./config/removedSWEJobBoards.js";
import { activeRunMaxDurationMs, RUNNING_SCAN_MAX_AGE_MS } from "./config/runLock.js";
import {
  backfillListingActionIdentities,
  compileListingActionMatcher,
  internshipListingActionIdentities,
  type ListingActionIdentity,
  type ListingActionMatcher,
  ensureListingActionSchema,
  listingActionKey,
  mergeListingActionContext,
  readPersistedListingActionIdentities,
  readListingActionIdentities,
  readListingActionMatcherCooperatively,
  replaceListingActionIdentities,
  type ListingAction,
  type ListingActionRecord,
  type ListingActionContext,
  type ListingType,
} from "./database/actions.js";
import {
  ensureRunCancellationSchema,
  failStaleRunningRuns,
  finalizeCancellationRequests,
  requestRunTermination,
} from "./database/runControl.js";
import { InternshipDatabase } from "./database/db.js";
import { internshipQuality, ListingIdentityCache, ListingIdentityIndex } from "./deduplication/deduplicate.js";
import { readDashboardRevisionCounters, ensureDashboardRevisionSchema, type DashboardRevisionCounters } from "./database/dashboardRevisions.js";
import {
  applicationStageFromLegacyStatus,
  isApplicationStage,
  legacyApplicationStatusForStage,
  type ApplicationStage,
} from "./domain/applicationStages.js";
import { InternshipSchema, type Internship, type ScoutSettings } from "./domain/schemas.js";
import type { ScoutRunOptions } from "./domain/types.js";
import { resolveSettings } from "./config/settings.js";
import { resolveScoutEditionConfig, scoutEditionFromEnvironment } from "./config/edition.js";
import { PERSONAL_LISTING_RETENTION_MS, listingRetentionEnabled } from "./config/listingRetention.js";
import { canUseEditionSwitcher, parseEditionSwitcherValue } from "./config/editionSwitcher.js";
import { runScout, type ScoutExecution } from "./scout.js";
import {
  GRIND_JOB_BOARD_SOURCE_URL,
  GrindJobBoardClient,
  grindJobToInternship,
  type GrindJob,
  type GrindJobBoardSnapshot,
} from "./integrations/grindJobBoard.js";
import {
  hasRequiredListingKeywords,
  hasUSCitizenshipRequirement,
  isListingKeywordPolicyAllowed,
  isSecurityClearanceAllowed,
} from "./output/eligibility.js";
import { isExcludedJobTitle } from "./classification/titlePolicy.js";
import {
  hasVerifiedLinkedInDestinations,
  readVerifiedLinkedInUrls,
  VerificationReadTimeoutError,
  type VerifiedLinkedInUrlsReadOptions,
} from "./output/linkEligibility.js";
import { normalizeCompanyIdentity } from "./utils/text.js";
import { ROLE_TABS, canadianLocationForRole, isCanadaRole, roleTabsForRole, type RoleTab } from "./dashboardTabs.js";
import { isWithinNewRoleBannerWindow, newRoleBannerCacheKey, newRoleBannerCutoffIso, readNewListingKeys } from "./dashboardNew.js";
import {
  compareByDashboardSeason,
  dashboardLocalDayKey,
  dashboardPostingAgeKey,
  dashboardRoleSeasons,
  isDashboardPostingTooOld,
  DASHBOARD_SEASON_FILTERS,
  parseDashboardSortDate,
  type DashboardSeasonFilter,
  type DashboardSeason,
} from "./dashboardSort.js";
import { sha256 } from "./utils/hash.js";
import { hasUnavailablePageContent } from "./verification/pageContent.js";
import { handleAuthRequest } from "./auth/router.js";
import { getLocalPersonalUser } from "./auth/localPersonal.js";
import { writeAuthJson } from "./auth/http.js";
import type { EligibilityEvaluation } from "./eligibility/index.js";
import {
  handlePreferenceRequest,
  loadAuthenticatedMatchPreferences,
} from "./preferences/http.js";
import { compileMatcher } from "./preferences/matching.js";
import { ensurePreferenceSchema } from "./preferences/store.js";
import type { InternshipPreferences } from "./preferences/schema.js";
import {
  buildClosingSoonNotifications,
  nextClosingSoonRefreshAt,
  type ClosingSoonNotification,
  type DeadlineNotificationRole,
} from "./dashboardDeadlines.js";

const PROJECT_ROOT = resolve(process.env.INTERNSHIPMATIC_ROOT ?? process.cwd());
const PUBLIC_ROOT = join(PROJECT_ROOT, "public");
const DEFAULT_DATABASE = join(PROJECT_ROOT, "output", "live", "internships.db");
const boardFirstSeenCutoff = Date.parse(process.env.DASHBOARD_BOARD_FIRST_SEEN_CUTOFF ?? "");
const defaultGrindJobBoardCachePath = join(PROJECT_ROOT, "output", "live", "source-cache", "grind-job-board.json");
const grindJobBoardClient = new GrindJobBoardClient({
  cachePath: process.env.GRIND_JOB_BOARD_CACHE_PATH?.trim() || defaultGrindJobBoardCachePath,
  cacheTtlMs: 5 * 60_000,
  ...(listingRetentionEnabled() ? { cachedListingMaxAgeMs: PERSONAL_LISTING_RETENTION_MS } : {}),
});

function dashboardPerfStart(): number {
  return performance.now();
}

function dashboardPerfLog(label: string, startedAt: number, detail: Record<string, unknown> = {}): void {
  if (process.env.DASHBOARD_PERF_LOGS !== "1") return;
  console.error(`[DASHBOARD PERF] ${label} ${(performance.now() - startedAt).toFixed(1)}ms ${JSON.stringify(detail)}`);
}

interface RunRow {
  id: number;
  started_at: string;
  heartbeat_at: string | null;
  finished_at: string | null;
  cancel_requested_at: string | null;
  status: "RUNNING" | "COMPLETED" | "FAILED";
  sources_requested: number;
  sources_settled: number;
  sources_completed: number;
  pages_visited: number;
  potential_postings_inspected: number;
  internships_discovered: number;
  new_count: number;
  updated_count: number;
  unchanged_count: number;
  closed_count: number;
  error_message: string | null;
}

interface InternshipRow {
  payload_json: string;
  lifecycle_status: Internship["lifecycleStatus"];
  availability_status: Internship["availabilityStatus"];
  first_seen_at: string;
  last_seen_at: string;
  last_verified_at: string;
  status_run_id: number;
  miss_count: number;
}

interface FailureRow {
  source_url: string;
  error_type: string;
  status_code: number | null;
  message: string;
  count: number;
}

interface FailureDetailRow extends Omit<FailureRow, "count"> {
  id: number;
  run_id: number;
  url: string;
  retry_count: number;
  occurred_at: string;
}

interface SourceRow {
  url: string;
  last_crawled_at: string | null;
  last_status: string | null;
  is_configured?: number;
}

interface ListingActionRow {
  listing_key: string;
  listing_type: ListingType;
  listing_id: string;
  action: ListingAction;
  company: string;
  normalized_company: string;
  title: string;
  created_at: string;
}

interface ApplicationActionRow extends ListingActionRow {
  application_status: string | null;
  application_stage: string | null;
  application_url: string | null;
  posting_url: string | null;
  job_id: string | null;
  location: string | null;
  payload_json: string | null;
}

interface FastActionContextRow extends ListingActionRow {
  application_url: string | null;
  posting_url: string | null;
  job_id: string | null;
  location: string | null;
}

interface DashboardInternship extends Internship {
  csJobsInactiveAt?: number | null;
  listingType?: ListingType;
  listingId?: string;
  listingSource?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  statusRunId?: number;
  missCount?: number;
}

type JobrightDestinationMap = ReadonlyMap<string, string>;

interface JobrightDestinationRow {
  jobright_url: string;
  job_id: string | null;
  destination_url: string;
}

function canonicalDashboardLink(value: string): string | null {
  try {
    const canonical = canonicalizeUrl(value);
    return /^https?:$/i.test(new URL(canonical).protocol) ? canonical : null;
  } catch {
    return null;
  }
}

/** Read durable Original Job Post resolutions for legacy dashboard rows. */
function readJobrightDestinationMap(database: DatabaseSync): Map<string, string> {
  const destinations = readListingDestinations(database);
  let rows: JobrightDestinationRow[];
  try {
    rows = database.prepare(`
      SELECT jobright_url, job_id, destination_url
      FROM jobright_destinations
      WHERE destination_url IS NOT NULL AND resolved_at > @cutoff
    `).all({ cutoff: listingDuplicateCutoff() }) as unknown as JobrightDestinationRow[];
  } catch {
    // Old databases may not have the resolver table yet.
    return destinations;
  }
  for (const row of rows) {
    const jobrightUrl = canonicalDashboardLink(row.jobright_url);
    const destination = canonicalDashboardLink(row.destination_url);
    if (!jobrightUrl || !destination || !isJobrightUrl(jobrightUrl)
      || isJobrightUrl(destination) || isAggregatorUrl(destination)) continue;
    for (const key of [jobrightUrl, row.job_id?.trim() ?? ""]) {
      if (key && !destinations.has(key)) destinations.set(key, destination);
    }
  }
  return destinations;
}

function resolvedDashboardJobrightLink(
  value: string,
  jobId: string | null | undefined,
  destinations: JobrightDestinationMap,
): string | null {
  if (isZapplyUrl(value)) return destinations.get(normalizedJobUrl(value)) ?? null;
  if (!isJobrightUrl(value)) return null;
  const override = directApplicationOverride(value);
  if (override) return override;
  const normalized = canonicalDashboardLink(value);
  if (normalized) {
    const destination = destinations.get(normalized);
    if (destination) return destination;
  }
  const normalizedJobId = jobId?.trim();
  if (!normalizedJobId) return null;
  return destinations.get(normalizedJobId) || null;
}

function dashboardLinkForAction(
  value: string | null,
  jobId: string | null | undefined,
  destinations: JobrightDestinationMap,
): string | null {
  if (!value) return null;
  if (isJobrightUrl(value) || isZapplyUrl(value)) {
    return resolvedDashboardJobrightLink(value, jobId, destinations) ?? canonicalDashboardLink(value);
  }
  return canonicalDashboardLink(value);
}

/** Replace legacy discovery wrappers before any role is serialized to clients. */
function dashboardRoleWithOriginalLinks(
  role: DashboardInternship,
  destinations: JobrightDestinationMap,
): DashboardInternship | null {
  // Apply current location rules to saved rows before the hard filters and
  // tab indexing, without waiting for another crawl to refresh old metadata.
  role = {
    ...role,
    csJobsInactiveAt: role.csJobsInactiveAt ?? csJobsInactiveAt(role),
    // Legacy relative ages have no observation timestamp of their own. Anchor
    // them to first discovery so cache hits and later rechecks cannot renew them.
    postingDate: hasMirrorOnlyPostingDate(role) ? null : normalizePostingDate(role.postingDate, /^[A-Za-z]{3,9}\s+\d{1,2}$/.test(role.postingDate ?? "")
      ? role.lastVerifiedAt : role.discoveredAt),
    normalizedLocations: parseLocations(role.location).normalized.map((location) => {
      const saved = role.normalizedLocations.find(({ raw }) => raw === location.raw);
      if (location.country !== null || !saved) return location;
      // Sparse raw labels such as "Remote" must retain country/scope facts
      // that the source supplied separately from its displayed location.
      return {
        ...location,
        country: saved.country,
        provinceState: saved.provinceState,
        city: location.city ?? saved.city,
        remoteScope: location.remoteScope === "unspecified" ? saved.remoteScope ?? location.remoteScope : location.remoteScope,
      };
    }),
  };
  const resolvedApplication = destinations.get(normalizedJobUrl(role.applicationUrl));
  const resolvedPosting = destinations.get(normalizedJobUrl(role.postingUrl));
  const nestedUrl = role.qualificationDetails.applicationUrl;
  const resolvedNested = nestedUrl ? destinations.get(normalizedJobUrl(nestedUrl)) : undefined;
  if (resolvedApplication || resolvedPosting || resolvedNested) role = {
    ...role,
    applicationUrl: resolvedApplication ?? role.applicationUrl,
    postingUrl: resolvedPosting ?? role.postingUrl,
    qualificationDetails: { ...role.qualificationDetails, applicationUrl: resolvedNested ?? nestedUrl },
  };
  const qualificationApplicationUrl = role.qualificationDetails.applicationUrl;
  const links = [role.applicationUrl, role.postingUrl, qualificationApplicationUrl];
  const isWrapper = (value: string): boolean => isJobrightUrl(value) || isZapplyUrl(value);
  const jobrightLinks = links.filter((value): value is string => Boolean(value && isWrapper(value)));
  if (jobrightLinks.length === 0) return role;

  const existingDirectDestination = links
    .filter((value): value is string => Boolean(value))
    .map(canonicalDashboardLink)
    .find((value): value is string => Boolean(value && !isJobrightUrl(value) && !isAggregatorUrl(value))) ?? null;
  const destination = existingDirectDestination
    ?? jobrightLinks.map((value) => resolvedDashboardJobrightLink(value, role.jobId, destinations)).find((value): value is string => Boolean(value))
    ?? null;
  // Keep unresolved metadata visible. The client derives its Google search
  // destination without replacing the stored source/requisition identity.
  if (!destination) return role;

  const replace = (value: string): string => isWrapper(value) ? destination : value;
  return {
    ...role,
    applicationUrl: replace(role.applicationUrl),
    postingUrl: replace(role.postingUrl),
    qualificationDetails: {
      ...role.qualificationDetails,
      applicationUrl: qualificationApplicationUrl ? replace(qualificationApplicationUrl) : null,
    },
  };
}

type DashboardScanStatus = "IDLE" | "RUNNING" | "COMPLETED" | "FAILED";
type DashboardScanTrigger = "startup" | "refresh" | "existing" | null;

interface InProgressSource {
  url: string;
  startedAt: string | null;
}

interface DashboardScanState {
  status: DashboardScanStatus;
  trigger: DashboardScanTrigger;
  startedAt: string | null;
  finishedAt: string | null;
  runId: number | null;
  error: string | null;
  currentSources: InProgressSource[];
}

interface ActiveScan {
  execution: Promise<ScoutExecution | null>;
  cancellation: AbortController;
}

interface QueuedSourceScan {
  databasePath: string;
  sources: string[];
}

// The dashboard owns the run trigger, while the scout owns crawl execution.
// Keep the seam explicit so startup/manual run-control can be exercised with a
// deterministic runner in tests without ever touching the network.
type DashboardScoutRunner = typeof runScout;
let dashboardScoutRunnerForTests: DashboardScoutRunner | null = null;
type DashboardCrawlLauncher = (options: ScoutRunOptions) => Promise<ScoutExecution | null>;
let dashboardCrawlLauncherForTests: DashboardCrawlLauncher | null = null;

/**
 * The dashboard must remain an HTTP process while a source is crawling. The
 * production runner therefore delegates the network/browser work to a
 * short-lived scout child process. Tests keep using the injectable in-process
 * runner so their deterministic fixtures do not need a compiled worker.
 */
function dashboardCrawlWorkerEntrypoint(): string {
  const siblingWorker = fileURLToPath(new URL("./dashboardWorker.js", import.meta.url));
  if (existsSync(siblingWorker)) return siblingWorker;
  const builtWorker = join(PROJECT_ROOT, "dist", "src", "dashboardWorker.js");
  if (existsSync(builtWorker)) return builtWorker;
  throw new Error(`Dashboard crawl worker is not built: ${builtWorker}`);
}

function launchDashboardCrawlWorker(options: ScoutRunOptions): Promise<ScoutExecution | null> {
  const serializedOptions = JSON.stringify({
    sources: options.sources,
    settings: options.settings,
    filters: options.filters,
  });
  const worker = spawn(process.execPath, [dashboardCrawlWorkerEntrypoint()], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      DASHBOARD_CRAWL_OPTIONS: serializedOptions,
    },
    // Inherit launchd/terminal logs without piping unconsumed crawler output
    // through the dashboard. A full crawl can produce enough diagnostics to
    // fill a pipe and stall the child if stdout is not drained.
    stdio: ["ignore", "inherit", "inherit"],
  });
  const stopWorker = (): void => {
    if (!worker.killed) worker.kill("SIGTERM");
  };
  options.cancellationSignal?.addEventListener("abort", stopWorker, { once: true });
  console.log(`[DASHBOARD CRAWL] Spawned scout worker${worker.pid === undefined ? "" : ` pid=${worker.pid}`}`);
  return new Promise<ScoutExecution | null>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      options.cancellationSignal?.removeEventListener("abort", stopWorker);
      callback();
    };
    worker.once("error", (error) => settle(() => reject(error)));
    worker.once("exit", (code, signal) => settle(() => {
      if (code === 0) {
        resolve(null);
        return;
      }
      const reason = signal === null ? `exit code ${code ?? "unknown"}` : `signal ${signal}`;
      reject(new Error(`Dashboard crawl worker stopped with ${reason}.`));
    }));
  });
}

let activeScan: ActiveScan | null = null;
let queuedSourceScan: QueuedSourceScan | null = null;
let scanState: DashboardScanState = {
  status: "IDLE",
  trigger: null,
  startedAt: null,
  finishedAt: null,
  runId: null,
  error: null,
  currentSources: [],
};

let dashboardEdition = scoutEditionFromEnvironment();

export function setDashboardScoutRunnerForTests(runner: DashboardScoutRunner | null): void {
  dashboardScoutRunnerForTests = runner;
}

export function setDashboardCrawlLauncherForTests(launcher: DashboardCrawlLauncher | null): void {
  dashboardCrawlLauncherForTests = launcher;
}

export function resetDashboardScanStateForTests(): void {
  activeScan?.cancellation.abort();
  activeScan = null;
  queuedSourceScan = null;
  scanState = {
    status: "IDLE",
    trigger: null,
    startedAt: null,
    finishedAt: null,
    runId: null,
    error: null,
    currentSources: [],
  };
}

class DashboardValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DashboardValidationError";
  }
}

type FastStatusFilter = "open" | "closed" | "new" | "updated" | "all";
type FastSort = "relevance" | "posted" | "season" | "recent" | "last-seen" | "company";
type FastExperienceView = "all" | "matches";

interface FastInternshipRow extends InternshipRow {
  id: string;
  company: string;
  title: string;
  has_new_evidence: number | bigint;
}

interface FastVersionMetadata {
  version: string;
  // Internal cache key for role-card content. Dynamic scan/board status fields
  // remain in `version` and are refreshed on cache hits without reparsing all
  // roles; only content-affecting revisions use this key.
  contentKey: string;
  // Shared parsed role content, independent of account decisions.
  catalogKey: string;
  candidateKey: string;
  // Content that makes it unsafe to temporarily show the last complete list
  // while a crawler-only catalog refresh is being assembled.
  staleSafetyKey: string;
  databaseFileIdentity: string;
  usesDashboardRevisionCounters: boolean;
  isStaleProjection: boolean;
  databaseDataVersion: number | null;
  actionCount: number;
  hiddenCount: number;
  appliedRoleCount: number;
  latestRunId: number | null;
  latestRunStatus: RunRow["status"] | null;
  latestRunHeartbeat: string | null;
  boardLastSuccessfulSyncAt: string | null;
  verificationRevision: string;
}

interface FastActionRevisionMeta {
  action_count: number | bigint;
  action_created: string | null;
  hidden_count: number | bigint;
  applied_roles: number | bigint;
}

interface FastDatabaseRevisionSnapshot {
  dataVersion: number | null;
  fileIdentity: string;
  revisionCounters: DashboardRevisionCounters | null;
  actionMeta: FastActionRevisionMeta;
  roleRevision: string;
  newListingRevision: string;
  actionRevision: string;
}

interface FastDatabaseRevisionTracker {
  database: DatabaseSync;
  fileIdentity: string;
  snapshot: FastDatabaseRevisionSnapshot | null;
}

interface FastRoleCard {
  id: string;
  listingType: ListingType;
  listingId: string;
  jobId: string | null;
  company: string;
  title: string;
  location: string[];
  canadianLocation: string | null;
  remoteStatus: Internship["remoteStatus"];
  applicationUrl: string;
  postingUrl: string;
  sourceUrl: string;
  sources: string[];
  technologies: string[];
  categories: Internship["categories"];
  relevanceScore: number;
  relevanceReason: string;
  seasons: DashboardSeason[];
  internshipTerm: string | null;
  internshipYear: string | null;
  duration: string | null;
  salary: string | null;
  sponsorshipOfferStatus: "offered" | "not_offered" | "not_stated";
  postingDate: string | null;
  deadline: string | null;
  lifecycleStatus: Internship["lifecycleStatus"];
  availabilityStatus: Internship["availabilityStatus"];
  discoveredAt: string;
  lastVerifiedAt: string;
  firstSeenAt: string;
  lastSeenAt: string;
  statusRunId: number;
  missCount: number;
  isNew: boolean;
  matchScore?: number;
  matchMatched?: boolean;
  matchStatus?: string;
  matchScoreVersion?: string;
  matchExplanation?: {
    hardExclusions: string[];
    preferenceMismatches: string[];
    uncertainty: string[];
    insufficientFit: string[];
  };
  matchReasons?: string[];
  matchUnknownCount?: number;
  /** Versioned personal-compatibility facts; omitted from public all-role cards. */
  eligibility?: EligibilityEvaluation;
  eligibilityStatus?: EligibilityEvaluation["status"];
  eligibilityVersion?: EligibilityEvaluation["version"];
  eligibilityReasons?: string[];
  eligibilityUnknown?: string[];
}

interface FastRoleEntry {
  key: string;
  identity: DashboardInternship;
  actionIdentities: ListingActionIdentity[];
  role: DashboardInternship;
  card: FastRoleCard;
  searchText: string;
  tabs: Set<RoleTab>;
  hasNewEvidence: boolean;
  isNew: boolean;
}

interface CompactSourceResult {
  url: string;
  settled: number;
  completed: number;
  pages_visited: number;
  potential_postings_inspected: number;
  jobs_discovered: number;
  failure_count: number;
  started_at: string | null;
  duration_ms: number | null;
  status: string;
}

interface DashboardSourceHealth {
  sources: Array<SourceRow & { isConfigured: boolean }>;
  sourceResults: CompactSourceResult[];
  failures: FailureRow[];
  failures24h: FailureDetailRow[];
  errors24h: number;
}

interface FastDashboardIndex {
  scope: CatalogScope;
  versionMetadata: FastVersionMetadata;
  generatedAt: string;
  entries: FastRoleEntry[];
  tabCounts: Record<RoleTab, number>;
  categories: string[];
  stats: {
    total: number;
    open: number;
    closed: number;
    hidden: number;
    unknown: number;
    new: number;
    updated: number;
    unchanged: number;
  };
  latestRun: RunRow | null;
  latestCompletedRun: RunRow | null;
  runs: RunRow[];
  deadlineNotifications: ClosingSoonNotification[];
  scan: Record<string, unknown>;
  sources: DashboardSourceHealth["sources"];
  sourceResults: CompactSourceResult[];
  failures: FailureRow[];
  failures24h: FailureDetailRow[];
  errors24h: number;
  appliedRoleCount: number;
}

interface FastDashboardCatalog {
  identityCache: ListingIdentityCache;
  storedEntries: FastRoleEntry[];
  boardEntries: FastRoleEntry[];
}

// Keep parsed candidates (including handled roles for undo) across account writes.
// Only validated builds enter this bounded cache. Account visibility stays in the index.
const fastDashboardCatalogCache = new Map<string, FastDashboardCatalog>();
const fastDashboardCatalogInflight = new Map<string, Promise<FastDashboardCatalog>>();
const fastRoleCandidateCaches = new Map<string, {
  rows: RevisionedProjectionCache<FastStoredRoleCandidate | null>;
  identityCache: ListingIdentityCache;
}>();

interface FastDashboardIndexBase {
  scope: CatalogScope;
  catalog: FastDashboardCatalog;
  versionMetadata: FastVersionMetadata;
  generatedAt: string;
  storedEntries: FastRoleEntry[];
  boardEntries: FastRoleEntry[];
  closedCount: number;
  hiddenCount: number;
  latestRun: RunRow | null;
  latestCompletedRun: RunRow | null;
  runs: RunRow[];
  scan: Record<string, unknown>;
  sources: DashboardSourceHealth["sources"];
  sourceResults: CompactSourceResult[];
  failures: FailureRow[];
  failures24h: FailureDetailRow[];
  errors24h: number;
  appliedRoleCount: number;
}

interface FastRoleDetailRead {
  role: DashboardInternship;
  isNew: boolean;
  version: string;
  generatedAt: string;
}

interface FastRolesQuery {
  view: FastExperienceView;
  tab: RoleTab;
  status: FastStatusFilter;
  category: string | null;
  workMode: Internship["remoteStatus"] | null;
  seasons: DashboardSeasonFilter[];
  location: string | null;
  search: string;
  sort: FastSort;
  limit: number;
  offset: number;
  relativeBase: number;
}

interface FastMatchingDiagnostics {
  evaluated: number;
  userMatched: number;
  userFiltered: number;
  hardExcluded: number;
  insufficientFit: number;
  uncertain: number;
}

interface FastFilteredPage {
  items: FastRoleCard[];
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
  matchingDiagnostics?: FastMatchingDiagnostics;
}

interface FastDashboardIndexReadOptions {
  allowCrawlSnapshotPublication?: boolean;
  startBackgroundBoardRefresh?: boolean;
  verification?: VerificationSnapshotReadOptions;
  relativeBase?: number;
  allowStaleDuringCatalogRefresh?: boolean;
}

interface FastDashboardIndexCache {
  key: string;
  base: FastDashboardIndexBase;
  projectionKey: string | null;
  projectedIndex: FastDashboardIndex | null;
}

const fastDashboardIndexCaches = new Map<string, FastDashboardIndexCache>();
const fastDashboardIndexCache = {
  get current(): FastDashboardIndexCache | null {
    return fastDashboardIndexCaches.get(`${accountActionCacheKey()}:${currentCatalogScope()}`) ?? null;
  },
  set current(value: FastDashboardIndexCache | null) {
    const scope = `${accountActionCacheKey()}:${currentCatalogScope()}`;
    if (value === null) { fastDashboardIndexCaches.delete(scope); return; }
    fastDashboardIndexCaches.delete(scope);
    fastDashboardIndexCaches.set(scope, value);
    while (fastDashboardIndexCaches.size > 8) {
      const oldest = fastDashboardIndexCaches.keys().next().value;
      if (oldest === undefined) break;
      fastDashboardIndexCaches.delete(oldest);
    }
  },
};
let fastDashboardCacheGeneration = 0;
interface FastDashboardActionProjection {
  actionRows: FastActionContextRow[];
  actionMatcher: ListingActionMatcher;
}
const fastDashboardActionProjectionCache = new Map<string, Promise<FastDashboardActionProjection>>();
const fastDashboardIndexInflight = new Map<string, {
  key: string;
  promise: Promise<FastDashboardIndexBase>;
}>();
const FAST_FILTERED_PAGE_CACHE_MAX = 24;
const fastFilteredPageCache = new Map<string, FastRoleEntry[]>();
const postRunFastDashboardPrewarms = new Map<string, Promise<boolean>>();
const postRunFastDashboardPrewarmActiveKeys = new Map<string, string>();
const postRunFastDashboardPrewarmSuccessfulKeys = new Map<string, string>();
const postRunFastDashboardPrewarmPendingKeys = new Map<string, string>();

interface FastPrewarmRevision {
  databasePath: string;
  fileIdentity: string | null;
  databaseDataVersion: number | null;
  contentKey: string;
  latestRunId: number | null;
  latestRunStatus: RunRow["status"] | null;
  latestRunHeartbeat: string | null;
}

let latestSuccessfulFastPrewarm: FastPrewarmRevision | null = null;

interface DashboardRunWatcher {
  databasePath: string;
  database: DatabaseSync | null;
  fileIdentity: string | null;
  interval: ReturnType<typeof setInterval> | null;
  initialized: boolean;
  startedWithFile: boolean;
  lastObservedRunId: number | null;
  lastObservedRunStatus: string | null;
  lastTerminalKey: string | null;
  lastErrorAt: number;
  suppressScheduling: boolean;
}

interface DashboardRunWatcherRow {
  id: number;
  status: string;
}

const DASHBOARD_RUN_WATCH_INTERVAL_MS = 2_000;
let dashboardRunWatcher: DashboardRunWatcher | null = null;

function dashboardDatabaseFileIdentity(databasePath: string): string | null {
  try {
    const stat = statSync(databasePath);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function closeDashboardRunWatcherDatabase(watcher: DashboardRunWatcher): void {
  if (watcher.database === null) return;
  try {
    watcher.database.close();
  } catch {
    // A replaced/closed database handle is already safe to discard.
  }
  watcher.database = null;
}

function reportDashboardRunWatcherError(watcher: DashboardRunWatcher, error: unknown): void {
  if (error instanceof Error && /database disk image is malformed|SQLITE_CORRUPT|file is not a database/i.test(error.message)) {
    // SQLite can retain a failed pager through resident readers even when a
    // fresh process reads the file successfully. Release every resident read
    // handle so the next poll and request can open a clean connection.
    closeDashboardRunWatcherDatabase(watcher);
    closeFastDatabaseRevisionTrackers();
  }
  const now = Date.now();
  if (now - watcher.lastErrorAt < 30_000) return;
  watcher.lastErrorAt = now;
  console.error(`[DASHBOARD RUN WATCHER] ${error instanceof Error ? error.message : String(error)}`);
}

function pollDashboardRunWatcher(watcher: DashboardRunWatcher): void {
  if (dashboardRunWatcher !== watcher) return;
  const fileIdentity = dashboardDatabaseFileIdentity(watcher.databasePath);
  if (fileIdentity === null) {
    closeDashboardRunWatcherDatabase(watcher);
    watcher.fileIdentity = null;
    return;
  }

  // A path can disappear while a scout process atomically replaces its DB.
  // Treat reappearance after a valid baseline as a new generation even when
  // the filesystem reuses the old inode.
  const replaced = (watcher.fileIdentity !== null && watcher.fileIdentity !== fileIdentity)
    || (watcher.fileIdentity === null && watcher.initialized);
  if (replaced) {
    closeDashboardRunWatcherDatabase(watcher);
    watcher.lastTerminalKey = null;
    watcher.lastObservedRunId = null;
    watcher.lastObservedRunStatus = null;
    watcher.initialized = true;
  }
  watcher.fileIdentity = fileIdentity;

  try {
    const staleIds = failStaleRunningRuns(watcher.databasePath);
    if (staleIds.length > 0) closeDashboardRunWatcherDatabase(watcher);
  } catch (error) {
    reportDashboardRunWatcherError(watcher, error);
  }

  if (watcher.database === null) {
    try {
      watcher.database = new DatabaseSync(watcher.databasePath, { readOnly: true });
      watcher.database.exec("PRAGMA busy_timeout = 500");
    } catch (error) {
      watcher.database = null;
      reportDashboardRunWatcherError(watcher, error);
      return;
    }
  }

  let latestRun: DashboardRunWatcherRow | undefined;
  try {
    latestRun = watcher.database.prepare(`
      SELECT id, status
      FROM crawl_runs
      ORDER BY id DESC
      LIMIT 1
    `).get() as unknown as DashboardRunWatcherRow | undefined;
  } catch (error) {
    // Missing legacy tables and transient SQLite busy/replace errors are
    // recoverable; keep the watcher alive and retry on the next cadence.
    reportDashboardRunWatcherError(watcher, error);
    if (replaced) closeDashboardRunWatcherDatabase(watcher);
    return;
  }

  let terminalRunsSinceLastPoll: DashboardRunWatcherRow[] = [];
  let runCursorReadSucceeded = watcher.lastObservedRunId === null;
  if (watcher.lastObservedRunId !== null) {
    try {
      terminalRunsSinceLastPoll = watcher.database.prepare(`
        SELECT id, status
        FROM crawl_runs
        WHERE id > @lastObservedRunId
          AND status IN ('COMPLETED', 'FAILED')
        ORDER BY id ASC
      `).all({ lastObservedRunId: watcher.lastObservedRunId }) as unknown as DashboardRunWatcherRow[];
      runCursorReadSucceeded = true;
    } catch (error) {
      // A legacy schema can expose the latest row while rejecting the cursor
      // query during a migration. Keep the latest-row observation useful and
      // retry the cursor on the next cadence.
      reportDashboardRunWatcherError(watcher, error);
    }
  }

  const latestTerminal = latestRun !== undefined
    && (latestRun.status === "COMPLETED" || latestRun.status === "FAILED")
    ? latestRun
    : null;
  const latestIsTerminal = latestTerminal !== null;
  if (latestTerminal !== null
    && watcher.lastObservedRunId === latestTerminal.id
    && watcher.lastObservedRunStatus !== latestTerminal.status) {
    // The run id stayed constant but its durable lifecycle changed from
    // RUNNING to a terminal state between polls.
    terminalRunsSinceLastPoll.push(latestTerminal);
  }
  if (latestTerminal !== null && watcher.lastObservedRunId === null && !watcher.startedWithFile) {
    // No startup prewarm could have succeeded while the database path was
    // absent. Its first valid terminal snapshot is therefore a real warmup
    // event rather than a startup baseline.
    terminalRunsSinceLastPoll.push(latestTerminal);
  }
  if (replaced && latestTerminal !== null) {
    // An atomic replacement can contain the same terminal run id with a
    // different role/action snapshot. Force a new generation prewarm.
    terminalRunsSinceLastPoll.push(latestTerminal);
  }

  const terminal = terminalRunsSinceLastPoll.at(-1) ?? null;
  const terminalKey = terminal === null ? null : `run:${terminal.id}`;
  // A replaced database can contain the same terminal run id with a newer
  // durable role/action snapshot. Treat that file generation as a distinct
  // prewarm key; ordinary progress/heartbeat writes keep the stable run key
  // and therefore remain intentionally ignored.
  const observedTerminalKey = terminalKey === null
    ? null
    : replaced
      ? `${terminalKey}:file:${fileIdentity}`
      : terminalKey;
  if (observedTerminalKey !== null && observedTerminalKey !== watcher.lastTerminalKey) {
    const shouldSchedule = watcher.initialized || replaced || !watcher.startedWithFile;
    watcher.lastTerminalKey = observedTerminalKey;
    if (shouldSchedule && !watcher.suppressScheduling) {
      schedulePostRunFastDashboardPrewarm(watcher.databasePath, observedTerminalKey);
    }
  } else if (!latestIsTerminal) {
    // A fresh RUNNING row is intentionally not a content invalidation. Clear
    // the prior terminal key so this run's eventual terminal transition is
    // observed, while repeated heartbeat/progress polls remain no-ops.
    watcher.lastTerminalKey = null;
  }
  if (latestRun !== undefined && runCursorReadSucceeded) {
    watcher.lastObservedRunId = latestRun.id;
    watcher.lastObservedRunStatus = latestRun.status;
  }
  watcher.initialized = true;
}

function createDashboardRunWatcher(databasePath: string, suppressScheduling: boolean): DashboardRunWatcher {
  stopDashboardRunWatcher();
  const startedWithFile = dashboardDatabaseFileIdentity(databasePath) !== null;
  const watcher: DashboardRunWatcher = {
    databasePath,
    database: null,
    fileIdentity: null,
    interval: null,
    initialized: false,
    startedWithFile,
    lastObservedRunId: null,
    lastObservedRunStatus: null,
    lastTerminalKey: null,
    lastErrorAt: 0,
    suppressScheduling,
  };
  dashboardRunWatcher = watcher;
  pollDashboardRunWatcher(watcher);
  return watcher;
}

function armDashboardRunWatcher(watcher: DashboardRunWatcher): void {
  if (dashboardRunWatcher !== watcher) return;
  const interval = setInterval(() => pollDashboardRunWatcher(watcher), DASHBOARD_RUN_WATCH_INTERVAL_MS);
  interval.unref?.();
  watcher.interval = interval;
}

function startDashboardRunWatcher(databasePath: string): void {
  const existing = dashboardRunWatcher;
  if (existing !== null && existing.databasePath === databasePath) {
    const currentIdentity = dashboardDatabaseFileIdentity(databasePath);
    const sameGeneration = currentIdentity === null
      || existing.fileIdentity === null
      || currentIdentity === existing.fileIdentity;
    if (sameGeneration) {
      // Startup preparation already created and armed this watcher. Reuse its
      // read handle/cursor/timer so the listener callback cannot erase a
      // terminal commit observed by the preparation reconciliation.
      existing.suppressScheduling = false;
      if (existing.interval === null) armDashboardRunWatcher(existing);
      // The listener callback can run after a durable scout commit but before
      // the next cadence tick. Poll once at handoff so the first request can
      // share the already-scheduled bounded prewarm instead of rebuilding the
      // compact index on its own. This is synchronous only for the watcher’s
      // short, busy-timeout-bounded run projection query; the index prewarm
      // remains fire-and-forget and is deduped by the existing maps.
      pollDashboardRunWatcher(existing);
      return;
    }
  }
  const watcher = createDashboardRunWatcher(databasePath, false);
  armDashboardRunWatcher(watcher);
}

function stopDashboardRunWatcher(): void {
  const watcher = dashboardRunWatcher;
  if (watcher === null) return;
  dashboardRunWatcher = null;
  if (watcher.interval !== null) clearInterval(watcher.interval);
  watcher.interval = null;
  closeDashboardRunWatcherDatabase(watcher);
}

export function startDashboardRunWatcherForTests(databasePath: string): void {
  startDashboardRunWatcher(databasePath);
}

export async function prepareDashboardRunWatcherForTests(
  databasePath: string,
  startupPrewarmSucceeded = true,
): Promise<void> {
  await prepareDashboardRunWatcherAfterPrewarm(databasePath, startupPrewarmSucceeded);
}

export function pollDashboardRunWatcherForTests(): void {
  if (dashboardRunWatcher !== null) pollDashboardRunWatcher(dashboardRunWatcher);
}

export function stopDashboardRunWatcherForTests(): void {
  stopDashboardRunWatcher();
}

export function getDashboardRunWatcherStateForTests(): { running: boolean; hasDatabase: boolean; hasTimer: boolean; fileIdentity: string | null } {
  return {
    running: dashboardRunWatcher !== null,
    hasDatabase: dashboardRunWatcher?.database !== null && dashboardRunWatcher?.database !== undefined,
    hasTimer: dashboardRunWatcher?.interval !== null && dashboardRunWatcher?.interval !== undefined,
    fileIdentity: dashboardRunWatcher?.fileIdentity ?? null,
  };
}

function readDashboardStartupRevision(databasePath: string): FastPrewarmRevision | null {
  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 500");
    let latestRunId: number | null = null;
    let latestRunStatus: RunRow["status"] | null = null;
    let latestRunHeartbeat: string | null = null;
    try {
      const row = database.prepare(`
        SELECT id, status, heartbeat_at
        FROM crawl_runs
        ORDER BY id DESC
        LIMIT 1
      `).get() as unknown as { id: number; status: string; heartbeat_at: string | null } | undefined;
      if (row !== undefined) {
        latestRunId = row.id;
        latestRunStatus = row.status === "RUNNING" || row.status === "COMPLETED" || row.status === "FAILED"
          ? row.status
          : null;
        latestRunHeartbeat = row.heartbeat_at ?? null;
      }
    } catch {
      // Legacy stores may not have crawl_runs or heartbeat_at yet. The
      // database revision/file identity still provide a safe best-effort
      // startup boundary, while the normal request path remains authoritative.
      try {
        const row = database.prepare(`
          SELECT id, status
          FROM crawl_runs
          ORDER BY id DESC
          LIMIT 1
        `).get() as unknown as { id: number; status: string } | undefined;
        if (row !== undefined) {
          latestRunId = row.id;
          latestRunStatus = row.status === "RUNNING" || row.status === "COMPLETED" || row.status === "FAILED"
            ? row.status
            : null;
        }
      } catch {
        // Keep the revision unavailable when the legacy schema has no run
        // table at all; startup will still arm the watcher for recovery.
      }
    }
    return {
      databasePath,
      fileIdentity: dashboardDatabaseFileIdentity(databasePath),
      databaseDataVersion: currentFastDatabaseDataVersion(databasePath, database),
      contentKey: "",
      latestRunId,
      latestRunStatus,
      latestRunHeartbeat,
    };
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

function startupPrewarmRevisionIsCurrent(expected: FastPrewarmRevision): boolean | null {
  const current = readDashboardStartupRevision(expected.databasePath);
  if (current === null) return null;
  if (expected.fileIdentity !== current.fileIdentity) return false;
  if (expected.databaseDataVersion !== null && current.databaseDataVersion !== null
    && expected.databaseDataVersion !== current.databaseDataVersion) return false;
  if (expected.latestRunId !== current.latestRunId
    || expected.latestRunStatus !== current.latestRunStatus
    || expected.latestRunHeartbeat !== current.latestRunHeartbeat) return false;
  return true;
}

const STARTUP_PREWARM_RECONCILE_MAX_ATTEMPTS = 2;

async function prepareDashboardRunWatcherAfterPrewarm(
  databasePath: string,
  startupPrewarmSucceeded: boolean,
): Promise<void> {
  consumeFastStartupWatcherBaselineGapTestHook();
  const watcher = createDashboardRunWatcher(databasePath, true);
  try {
    let reconciliationAttempts = 0;
    if (startupPrewarmSucceeded) {
      while (reconciliationAttempts < STARTUP_PREWARM_RECONCILE_MAX_ATTEMPTS) {
        const expected = latestSuccessfulFastPrewarm?.databasePath === databasePath
          ? latestSuccessfulFastPrewarm
          : null;
        if (expected === null) break;
        const beforeBaseline = startupPrewarmRevisionIsCurrent(expected);
        if (beforeBaseline === false) {
          reconciliationAttempts += 1;
          const refreshed = await prewarmFastDashboardIndex(databasePath, "STARTUP RECONCILE");
          if (!refreshed) break;
          continue;
        }
        // Capture the baseline while scheduling is suppressed, then check
        // again. A commit after the first revision read but before baseline
        // must still receive a prewarm before listener readiness.
        pollDashboardRunWatcher(watcher);
        consumeFastStartupWatcherAfterBaselineTestHook();
        const afterBaseline = startupPrewarmRevisionIsCurrent(expected);
        if (afterBaseline !== false) break;
        reconciliationAttempts += 1;
        const refreshed = await prewarmFastDashboardIndex(databasePath, "STARTUP RECONCILE");
        if (!refreshed) break;
      }
    }
    // Refresh the suppressed baseline after reconciliation so a commit in
    // the prewarm→baseline gap is represented by the watcher without causing
    // a duplicate background rebuild. The loop above already captured the
    // normal baseline; this final poll is intentionally cheap for fallback
    // and legacy schemas where no prewarm revision was available.
    pollDashboardRunWatcher(watcher);
    if (startupPrewarmSucceeded && reconciliationAttempts < STARTUP_PREWARM_RECONCILE_MAX_ATTEMPTS) {
      const expected = latestSuccessfulFastPrewarm?.databasePath === databasePath
        ? latestSuccessfulFastPrewarm
        : null;
      if (expected !== null && startupPrewarmRevisionIsCurrent(expected) === false) {
        reconciliationAttempts += 1;
        const refreshed = await prewarmFastDashboardIndex(databasePath, "STARTUP RECONCILE");
        if (refreshed) pollDashboardRunWatcher(watcher);
      }
    }
  } catch (error) {
    console.error(`[DASHBOARD STARTUP RECONCILE FAILED] ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    watcher.suppressScheduling = false;
    armDashboardRunWatcher(watcher);
  }
}

// PRAGMA data_version is only useful when observed on a connection that stays
// open: a new connection starts at its own baseline.  Keep one read-only
// tracker per database path so writes from scout, dashboard actions, or other
// processes invalidate the expensive row-hash revision work immediately.
const fastDatabaseRevisionTrackers = new Map<string, FastDatabaseRevisionTracker>();

function closeFastDatabaseRevisionTrackers(): void {
  for (const tracker of fastDatabaseRevisionTrackers.values()) {
    try {
      tracker.database.close();
    } catch {
      // A replaced/closed database handle is already safe to discard.
    }
  }
  fastDatabaseRevisionTrackers.clear();
}

export function closeFastRevisionTrackersForTests(): void {
  closeFastDatabaseRevisionTrackers();
}

export function clearFastDashboardCacheForTests(): void {
  fastDashboardCacheGeneration += 1;
  fastDashboardIndexCaches.clear();
  fastDashboardCatalogCache.clear();
  fastDashboardCatalogInflight.clear();
  fastRoleCandidateCaches.clear();
  fastDashboardIndexInflight.clear();
  fastDashboardActionProjectionCache.clear();
  fastFilteredPageCache.clear();
  closingSoonNotificationCache.clear();
  closingSoonNotificationInflight.clear();
  latestSuccessfulFastPrewarm = null;
}

class FastSnapshotChangedError extends Error {
  constructor() {
    super("Dashboard data changed while reading a snapshot");
    this.name = "FastSnapshotChangedError";
  }
}

// A one-shot hook keeps the race regression deterministic without adding a
// production delay or changing the public HTTP contract. It is intentionally
// test-only; normal callers never install it.
let fastSnapshotReadTestHook: (() => void) | null = null;
let fastIndexAfterHydrationTestHook: (() => void) | null = null;
let fastStaleSafetyReadTestHook: (() => void) | null = null;

export function setFastIndexAfterHydrationHookForTests(hook: (() => void) | null): void {
  fastIndexAfterHydrationTestHook = hook;
}

export function setFastStaleSafetyReadHookForTests(hook: (() => void) | null): void {
  fastStaleSafetyReadTestHook = hook;
}
// A separate one-shot hook targets the narrower run-progress race: a test can
// commit a pages/heartbeat/status update after the initial latest-run query but
// before the SQLite revision stamp is captured. Production callers never set
// this hook.
let fastRunRevisionCaptureTestHook: (() => void) | null = null;
// Test-only startup sequencing hook: it fires after prewarm completion and
// immediately before the suppressed watcher baseline, reproducing the exact
// handoff window without delaying production startup.
let fastStartupWatcherBaselineGapTestHook: (() => void) | null = null;
let fastStartupWatcherAfterBaselineTestHook: (() => void) | null = null;
let fastDashboardIndexBuildTestHook: (() => void) | null = null;
let fastDashboardBuildBatchTestHook: (() => Promise<void>) | null = null;
let fastRoleFilterEntryTestHook: (() => void) | null = null;
let fastDatabaseRevisionScanTestHook: ((domain: "roles" | "memberships" | "actions" | "identities") => void) | null = null;
let fastChangesAfterHydrationTestHook: (() => void) | null = null;

export function setFastSnapshotReadHookForTests(hook: (() => void) | null): void {
  fastSnapshotReadTestHook = hook;
}

export function setFastRunRevisionCaptureHookForTests(hook: (() => void) | null): void {
  fastRunRevisionCaptureTestHook = hook;
}

export function setFastStartupWatcherBaselineGapHookForTests(hook: (() => void) | null): void {
  fastStartupWatcherBaselineGapTestHook = hook;
}

export function setFastStartupWatcherAfterBaselineHookForTests(hook: (() => void) | null): void {
  fastStartupWatcherAfterBaselineTestHook = hook;
}

export function setFastDashboardIndexBuildHookForTests(hook: (() => void) | null): void {
  fastDashboardIndexBuildTestHook = hook;
}

export function setFastDashboardBuildBatchHookForTests(hook: (() => Promise<void>) | null): void {
  fastDashboardBuildBatchTestHook = hook;
}

export function setFastRoleFilterEntryHookForTests(hook: (() => void) | null): void {
  fastRoleFilterEntryTestHook = hook;
}

export function setFastDatabaseRevisionScanHookForTests(
  hook: ((domain: "roles" | "memberships" | "actions" | "identities") => void) | null,
): void {
  fastDatabaseRevisionScanTestHook = hook;
}

export function setFastChangesAfterHydrationHookForTests(hook: (() => void) | null): void {
  fastChangesAfterHydrationTestHook = hook;
}

function consumeFastSnapshotReadTestHook(): void {
  const hook = fastSnapshotReadTestHook;
  fastSnapshotReadTestHook = null;
  hook?.();
}

function consumeFastRunRevisionCaptureTestHook(): void {
  const hook = fastRunRevisionCaptureTestHook;
  fastRunRevisionCaptureTestHook = null;
  hook?.();
}

function consumeFastChangesAfterHydrationTestHook(): void {
  const hook = fastChangesAfterHydrationTestHook;
  fastChangesAfterHydrationTestHook = null;
  hook?.();
}

function consumeFastStartupWatcherBaselineGapTestHook(): void {
  const hook = fastStartupWatcherBaselineGapTestHook;
  fastStartupWatcherBaselineGapTestHook = null;
  hook?.();
}

function consumeFastStartupWatcherAfterBaselineTestHook(): void {
  const hook = fastStartupWatcherAfterBaselineTestHook;
  fastStartupWatcherAfterBaselineTestHook = null;
  hook?.();
}

interface VerificationSnapshot {
  path: string;
  revision: string;
  urls: Set<string> | null;
}

interface VerificationSnapshotReadOptions extends VerifiedLinkedInUrlsReadOptions {
  // Startup prewarm reads are intentionally kept out of the request-shared
  // promise map. A stalled artifact must never make a later HTTP request wait
  // on abandoned startup work.
  coalesce?: boolean;
  failOnTimeout?: boolean;
}

let verificationSnapshotCache: VerificationSnapshot | null = null;
const verificationSnapshotInflight = new Map<string, Promise<VerificationSnapshot>>();
const FAST_VERIFICATION_READ_TIMEOUT_MS = 5_000;
let fastPrewarmTimeoutOverrideForTests: number | null = null;
let fastVerificationReadTimeoutOverrideForTests: number | null = null;

export function setFastPrewarmTimeoutForTests(timeoutMs: number | null): void {
  fastPrewarmTimeoutOverrideForTests = timeoutMs;
}

export function setFastVerificationReadTimeoutForTests(timeoutMs: number | null): void {
  fastVerificationReadTimeoutOverrideForTests = timeoutMs;
}

export function getVerificationSnapshotInflightSizeForTests(): number {
  return verificationSnapshotInflight.size;
}

export function clearVerificationSnapshotCacheForTests(): void {
  verificationSnapshotCache = null;
}

let backgroundGrindRefresh: Promise<GrindJobBoardSnapshot> | null = null;

function liveBoardReadsAllowed(): boolean {
  return process.env.DASHBOARD_SKIP_LIVE_BOARD !== "1";
}

function readBoardSnapshot(forceRefresh = false): Promise<GrindJobBoardSnapshot> {
  // Tests, offline dashboard mode, and deployments that explicitly separate
  // crawler/network work must never turn a display or action request into a
  // live-board call. The cached projection remains a valid stale snapshot.
  if (!liveBoardReadsAllowed()) return Promise.resolve(grindJobBoardClient.getCachedSnapshot());
  return grindJobBoardClient.getSnapshot(forceRefresh);
}

function asRun(row: RunRow | undefined): RunRow | null {
  return row ?? null;
}

function activeScanIsLive(): boolean {
  return activeScan !== null && !activeScan.cancellation.signal.aborted;
}

function cancelActiveScan(): void {
  if (!activeScanIsLive()) return;
  activeScan?.cancellation.abort();
}

function recordFinalizedCancellations(runIds: number[]): void {
  if (runIds.length === 0) return;
  cancelActiveScan();
  const finishedAt = new Date().toISOString();
  scanState = {
    ...scanState,
    status: "FAILED",
    finishedAt,
    runId: runIds[0] ?? scanState.runId,
    error: "Terminated by user.",
    currentSources: [],
  };
  invalidateDashboardDataCache();
}

interface JsonResponseOptions {
  request?: IncomingMessage;
  etag?: string;
  cacheControl?: string;
  head?: boolean;
}

function normalizedEtag(value: string): string {
  return value.trim().replace(/^W\//i, "");
}

function etagMatches(request: IncomingMessage | undefined, etag: string | undefined): boolean {
  if (!etag) return false;
  const header = request?.headers["if-none-match"];
  if (typeof header !== "string") return false;
  const target = normalizedEtag(etag);
  return header.split(",").map((value) => value.trim()).some((value) => value === "*" || normalizedEtag(value) === target);
}

function weakEtag(value: string): string {
  const normalized = value.trim();
  return normalized.startsWith("W/") ? normalized : `W/${normalized}`;
}

function jsonResponseBody(
  response: ServerResponse,
  status: number,
  body: string,
  options: JsonResponseOptions = {},
): void {
  const headers: Record<string, string | string[]> = {
    ...accountActionScope.getStore()?.responseState?.headers,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": options.cacheControl ?? "no-store",
  };
  if (options.etag) headers.ETag = weakEtag(options.etag);
  if (options.request) headers.Vary = "Accept-Encoding, Cookie";
  const cookies = accountActionScope.getStore()?.responseState?.cookies;
  if (cookies?.length) headers["Set-Cookie"] = cookies;
  const bodyBuffer = Buffer.from(body, "utf8");
  if (etagMatches(options.request, options.etag)) {
    // A 304 has no payload; omit payload framing and content coding rather
    // than claiming a length for the request-dependent JSON representation.
    response.writeHead(304, headers);
    response.end();
    return;
  }
  if (options.head || options.request?.method === "HEAD") {
    if (!responseWouldUseContentEncoding(bodyBuffer, options.request)) {
      headers["Content-Length"] = String(bodyBuffer.byteLength);
    }
    response.writeHead(status, headers);
    response.end();
    return;
  }
  // Use the bounded, quality-5 encoder shared with static delivery. Brotli's
  // default quality 11 blocks every request while compressing live metadata.
  const encoded = encodeResponseBody(bodyBuffer, options.request);
  if (encoded.encoding) headers["Content-Encoding"] = encoded.encoding;
  headers["Content-Length"] = String(encoded.body.byteLength);
  response.writeHead(status, headers);
  response.end(encoded.body);
}

function jsonResponse(
  response: ServerResponse,
  status: number,
  payload: unknown,
  options: JsonResponseOptions = {},
): void {
  jsonResponseBody(response, status, JSON.stringify(payload), options);
}

function invalidateDashboardDataCache(): void {
  // Configuration changes require rebuilding even the shared catalog.
  fastDashboardIndexCaches.clear();
  fastDashboardCatalogCache.clear();
  fastDashboardCatalogInflight.clear();
  fastRoleCandidateCaches.clear();
  fastFilteredPageCache.clear();
}

function invalidateDashboardActionCache(): void {
  // Durable action revisions select a fresh account projection on the next
  // read. Preserve parsed candidates so save/undo never reparses the catalog.
  fastDashboardIndexCaches.delete(accountActionCacheKey());
  fastFilteredPageCache.clear();
}

const BROWSER_PRIVATE_ROLE_FIELDS = new Set([
  "provenance",
  "sourceUrl",
  "listingSource",
  "sources",
  "relevanceReason",
  "statusRunId",
  "missCount",
  "sourceResults",
  "failures",
  "failures24h",
  "errors24h",
  "latestRun",
  "latestCompletedRun",
  "runs",
  "scan",
  "currentSources",
  "relevanceDiagnostics",
  "pageUrl",
  "sourceId",
  "sourceName",
]);

function publicBrowserRecord(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !BROWSER_PRIVATE_ROLE_FIELDS.has(key))
    .map(([key, child]) => [key, publicBrowserValue(child)]));
}

function publicBrowserValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(publicBrowserValue);
  if (value === null || typeof value !== "object") return value;
  return publicBrowserRecord(value);
}

export function roleForBrowserClientForTests(role: object): Record<string, unknown> {
  if (dashboardEdition === "personal") return { ...role };
  return publicBrowserRecord(role);
}

export function getDashboardEditionForTests(): "personal" | "public" {
  return dashboardEdition;
}

export function getDashboardEditionSettingsForTests(): { edition: "personal" | "public"; minRelevanceScore: number } {
  return { edition: dashboardEdition, minRelevanceScore: dashboardSettings.minRelevanceScore };
}

function setDashboardEdition(edition: "personal" | "public"): void {
  dashboardEdition = resolveScoutEditionConfig(edition).edition;
  dashboardSettings = resolveSettings({ databasePath, outputDirectory, edition: dashboardEdition });
  invalidateDashboardDataCache();
}

export function setDashboardEditionForTests(edition: "personal" | "public"): void {
  setDashboardEdition(edition);
}

export function clearDashboardDataCacheForTests(): void {
  invalidateDashboardDataCache();
}

function startBackgroundGrindRefresh(): void {
  if (!liveBoardReadsAllowed()) return;
  if (backgroundGrindRefresh !== null || grindJobBoardClient.isSnapshotFresh()) return;
  // A durable board cache carries the timestamp of its last successful sync,
  // but the integration intentionally treats a process restart as stale so a
  // caller can explicitly refresh it.  For dashboard display, a recent cache
  // is already a coherent local projection; starting a forced network refresh
  // during the first roles request would otherwise change only board status /
  // attempt metadata and invalidate the freshly-built index before search.
  // Revalidation resumes once that same cache TTL has elapsed.
  const cachedBoard = grindJobBoardClient.getCachedSnapshot();
  const cachedAt = cachedBoard.lastSuccessfulSyncAt === null
    ? Number.NaN
    : Date.parse(cachedBoard.lastSuccessfulSyncAt);
  const cacheAgeMs = Date.now() - cachedAt;
  const cacheTtlMs = Math.max(1, cachedBoard.cacheTtlMinutes) * 60_000;
  if (Number.isFinite(cachedAt) && cacheAgeMs >= 0 && cacheAgeMs < cacheTtlMs) return;
  backgroundGrindRefresh = grindJobBoardClient.getSnapshot(true)
    .catch((error: unknown) => {
      console.error(`[DASHBOARD BOARD REFRESH FAILED] ${error instanceof Error ? error.message : String(error)}`);
      return grindJobBoardClient.getCachedSnapshot();
    })
    .finally(() => {
      backgroundGrindRefresh = null;
    });
}

function dashboardVerificationPath(): string {
  return join(outputDirectory, "final-report", "link-verification.json");
}

function verificationRevision(path: string): string {
  try {
    const stat = statSync(path);
    const modifiedNs = (stat as typeof stat & { mtimeNs?: bigint }).mtimeNs;
    const modified = typeof modifiedNs === "bigint" ? modifiedNs.toString() : String(stat.mtimeMs);
    return `${modified}:${stat.size}`;
  } catch {
    return "missing";
  }
}

async function readVerificationSnapshot(options: VerificationSnapshotReadOptions = {}): Promise<VerificationSnapshot> {
  const path = dashboardVerificationPath();
  const revision = verificationRevision(path);
  if (verificationSnapshotCache?.path === path && verificationSnapshotCache.revision === revision) {
    return verificationSnapshotCache;
  }
  const key = `${path}:${revision}`;
  const coalesce = options.coalesce !== false;
  if (coalesce) {
    const existing = verificationSnapshotInflight.get(key);
    if (existing) return existing;
  }
  const promise = (async (): Promise<VerificationSnapshot> => {
    let observedRevision = revision;
    let urls: Set<string> | null = null;
    let timedOut = false;
    // Avoid mixing a parsed verifier result with a revision from a concurrent
    // report write. A second read is rare (only while the artifact changes)
    // and keeps list/detail snapshots coherent.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const verificationReadOptions: VerifiedLinkedInUrlsReadOptions = {
          timeoutMs: options.timeoutMs
            ?? fastVerificationReadTimeoutOverrideForTests
            ?? FAST_VERIFICATION_READ_TIMEOUT_MS,
        };
        if (options.signal !== undefined) verificationReadOptions.signal = options.signal;
        urls = await readVerifiedLinkedInUrls(path, verificationReadOptions);
      } catch (error) {
        if (!(error instanceof VerificationReadTimeoutError) || options.failOnTimeout) throw error;
        // Missing, malformed, and unreadable verification artifacts have
        // always been a valid null projection. Preserve that behavior for a
        // request deadline, but do not cache it: a repaired artifact must be
        // observable on the next request without relying on mtime changes.
        urls = null;
        timedOut = true;
        break;
      }
      const afterReadRevision = verificationRevision(path);
      if (afterReadRevision === observedRevision || attempt === 2) {
        const snapshot = { path, revision: afterReadRevision, urls };
        if (!timedOut) verificationSnapshotCache = snapshot;
        return snapshot;
      }
      observedRevision = afterReadRevision;
    }
    // The loop always returns, but retain a defensive fallback for future
    // changes to the retry bound.
    const snapshot = { path, revision: timedOut ? verificationRevision(path) : observedRevision, urls };
    if (!timedOut) verificationSnapshotCache = snapshot;
    return snapshot;
  })()
    .finally(() => {
      if (verificationSnapshotInflight.get(key) === promise) verificationSnapshotInflight.delete(key);
    });
  if (coalesce) verificationSnapshotInflight.set(key, promise);
  return promise;
}

function contentType(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

async function serveStatic(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
  // Use the dependency-aware delivery path for the jobs shell and its assets.
  // It shares modulepreload/import URLs, compresses text, and makes matching
  // content hashes immutable instead of revalidating every asset on each visit.
  if (pathname === "/jobs" || pathname === "/jobs/"
    || /\.(?:m?js|css|woff2?|ttf|otf|png|jpe?g|webp|svg|ico)$/.test(pathname)) {
    await serveCachedStatic(request, response, pathname, { publicRoot: PUBLIC_ROOT });
    return;
  }
  const relativePath = pathname === "/"
    ? "landing.html"
    : pathname === "/jobs" || pathname === "/jobs/"
      ? "index.html"
      : ["/browser-helper", "/browser-helper/"].includes(pathname)
        ? "browser-helper.html"
      : pathname.replace(/^\/+/, "");
  if (relativePath.includes("..") || relativePath.includes("\\")) {
    jsonResponse(response, 400, { error: "Invalid path" }, { request });
    return;
  }
  const filePath = join(PUBLIC_ROOT, relativePath);
  try {
    let body = await readFile(filePath);
    if (relativePath === "index.html") {
      /* Today feature is dormant for now.
      if (pathname.startsWith("/today")) body = Buffer.from(todayPageHtml(body.toString("utf8")));
      */
      const appVersion = sha256((await readFile(join(PUBLIC_ROOT, "app.js"))).toString("utf8")).slice(0, 12);
      const cssVersion = sha256((await readFile(join(PUBLIC_ROOT, "styles.css"))).toString("utf8")).slice(0, 12);
      body = Buffer.from(
        body.toString("utf8")
          .replaceAll('href="/styles.css"', `href="/styles.css?v=${cssVersion}"`)
          .replaceAll('href="/app.js"', `href="/app.js?v=${appVersion}"`)
          .replaceAll('src="/app.js"', `src="/app.js?v=${appVersion}"`),
        "utf8",
      );
    } else if (relativePath === "landing.html") {
      const appVersion = sha256((await readFile(join(PUBLIC_ROOT, "landing.js"))).toString("utf8")).slice(0, 12);
      const cssVersion = sha256((await readFile(join(PUBLIC_ROOT, "landing.css"))).toString("utf8")).slice(0, 12);
      body = Buffer.from(
        body.toString("utf8")
          .replaceAll('href="/landing.css"', `href="/landing.css?v=${cssVersion}"`)
          .replaceAll('src="/landing.js"', `src="/landing.js?v=${appVersion}"`),
        "utf8",
      );
    }
    response.writeHead(200, {
      "Content-Type": contentType(filePath),
      "Cache-Control": relativePath.endsWith(".html") ? "no-store" : "no-cache",
      "Content-Length": String(body.byteLength),
    });
    if (request.method === "HEAD") response.end();
    else response.end(body);
  } catch {
    jsonResponse(response, 404, { error: "Not found" }, { request });
  }
}

type RunLease = Pick<RunRow, "id" | "started_at" | "status" | "heartbeat_at" | "cancel_requested_at">;
type LatestRun = RunLease & Pick<RunRow, "sources_requested">;

function readRunningRun(databasePath: string): LatestRun | null {
  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    // Keep the lightweight run projection aligned with readDashboardRuns.
    // Older stores may not have either lease column yet, so project explicit
    // NULL aliases rather than falling back to an object with undefined
    // cancellation state. `undefined !== null` would incorrectly advertise
    // a termination request on every active refresh response.
    const heartbeatColumn = runHeartbeatColumn(database);
    const cancelRequestedColumn = runCancelRequestedColumn(database);
    const row = database.prepare(`
      SELECT id, started_at, status, sources_requested, ${heartbeatColumn}, ${cancelRequestedColumn}
      FROM crawl_runs
      WHERE status = 'RUNNING'
      ORDER BY id DESC
      LIMIT 1
    `).get() as unknown as LatestRun | undefined;
    return row ?? null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

function readLatestRunId(databasePath: string): number | null {
  if (!existsSync(databasePath)) return null;
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const row = database.prepare("SELECT id FROM crawl_runs ORDER BY id DESC LIMIT 1").get() as unknown as { id: number | bigint } | undefined;
    if (row?.id === undefined) return null;
    return typeof row.id === "bigint" ? Number(row.id) : Number(row.id);
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

function isFreshRunningRun(run: Pick<RunRow, "status" | "started_at" | "heartbeat_at"> | null): boolean {
  if (!run || run.status !== "RUNNING") return false;
  const startedAt = Date.parse(run.started_at);
  if (Number.isFinite(startedAt) && Date.now() - startedAt >= activeRunMaxDurationMs()) return false;
  const leaseAt = Date.parse(run.heartbeat_at ?? run.started_at);
  if (!Number.isFinite(leaseAt)) return true;
  return Date.now() - leaseAt < RUNNING_SCAN_MAX_AGE_MS;
}

function rememberScanRunId(runId: number): void {
  scanState = { ...scanState, runId };
}

function rememberScanSourceStart(sourceUrl: string, startedAt: string): void {
  scanState = {
    ...scanState,
    currentSources: [
      { url: sourceUrl, startedAt },
      ...scanState.currentSources.filter((source) => source.url !== sourceUrl),
    ],
  };
}

function rememberScanSourceSettled(sourceUrl: string): void {
  scanState = {
    ...scanState,
    currentSources: scanState.currentSources.filter((source) => source.url !== sourceUrl),
  };
}

function readInProgressSources(database: DatabaseSync, runId: number | null | undefined): InProgressSource[] {
  if (runId == null) return [];
  try {
    if (!hasDatabaseColumn(database, "source_run_results", "settled")) return [];
    const startedAtExpr = hasDatabaseColumn(database, "source_run_results", "started_at")
      ? "sr.started_at"
      : "NULL";
    const rows = database.prepare(`
      SELECT s.url, ${startedAtExpr} AS started_at
      FROM source_run_results sr
      JOIN sources s ON s.id = sr.source_id
      WHERE sr.run_id = @runId AND sr.settled = 0
      ORDER BY COALESCE(${startedAtExpr}, '') DESC, s.url
      LIMIT 16
    `).all({ runId: Number(runId) }) as unknown as Array<{ url: string; started_at: string | null }>;
    return rows.map((row) => ({ url: normalizeCatalogSourceUrl(row.url), startedAt: row.started_at }));
  } catch {
    return [];
  }
}

function liveCurrentSources(database: DatabaseSync | undefined, latestRun: Pick<RunRow, "id" | "status" | "heartbeat_at" | "started_at"> | null): InProgressSource[] {
  const runId = activeRunId(latestRun);
  const fromDb = database && runId != null ? readInProgressSources(database, runId) : [];
  const fromMemory = activeScanIsLive() || scanState.status === "RUNNING" ? scanState.currentSources : [];
  const byUrl = new Map<string, InProgressSource>();
  for (const source of [...fromDb, ...fromMemory]) {
    if (source.url) {
      const url = normalizeCatalogSourceUrl(source.url);
      byUrl.set(url, { ...source, url });
    }
  }
  return [...byUrl.values()].toSorted((left, right) => (right.startedAt || "").localeCompare(left.startedAt || "") || left.url.localeCompare(right.url));
}

function activeRunId(latestRun: Pick<RunRow, "id" | "status" | "heartbeat_at" | "started_at"> | null): number | null {
  if (latestRun?.status === "RUNNING" && isFreshRunningRun(latestRun)) return Number(latestRun.id);
  if (scanState.runId != null) return Number(scanState.runId);
  return null;
}

function dashboardSourceRunId(
  latestRun: Pick<RunRow, "id" | "status"> | null,
  latestCompletedRun: Pick<RunRow, "id"> | null,
): number | null {
  // Crawl health, provenance, and latest failures must describe the same run
  // as the status pill. An active crawl uses the live run; otherwise the latest
  // run wins even when it FAILED. Falling back to the last completed run here
  // mixed two crawls (failed 16/19 settled vs the prior completed 19 success).
  if (latestRun?.status === "RUNNING") return Number(latestRun.id);
  if (scanState.status === "RUNNING" && scanState.runId != null) return Number(scanState.runId);
  if (latestRun?.id != null) return Number(latestRun.id);
  return latestCompletedRun?.id ?? null;
}

function readDashboardFailures24h(database: DatabaseSync): FailureDetailRow[] {
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    return database.prepare(`
      SELECT f.id, f.run_id, COALESCE(s.url, '(unknown)') AS source_url,
             f.url, f.error_type, f.status_code, f.message, f.retry_count, f.occurred_at
      FROM failed_pages f LEFT JOIN sources s ON s.id = f.source_id
      WHERE f.occurred_at >= @cutoff
      ORDER BY f.occurred_at DESC, f.id DESC
    `).all({ cutoff }) as unknown as FailureDetailRow[];
  } catch {
    return [];
  }
}

function readDashboardSourceHealth(
  database: DatabaseSync,
  latestRun: Pick<RunRow, "id" | "status"> | null,
  latestCompletedRun: Pick<RunRow, "id"> | null,
  failureLimit = 20,
): DashboardSourceHealth {
  const sourceRunId = dashboardSourceRunId(latestRun, latestCompletedRun);
  const configuredSourceUrls = new Set(readConfiguredSourceUrls(database));
  let sourceResults: CompactSourceResult[] = [];
  if (sourceRunId !== null) {
    try {
      const settledColumn = hasDatabaseColumn(database, "source_run_results", "settled")
        ? "sr.settled"
        : "1 AS settled";
      const startedAtColumn = hasDatabaseColumn(database, "source_run_results", "started_at")
        ? "sr.started_at"
        : "NULL AS started_at";
      const durationColumn = hasDatabaseColumn(database, "source_run_results", "duration_ms")
        ? "sr.duration_ms"
        : "NULL AS duration_ms";
      const rows = database.prepare(`
        SELECT s.url, ${settledColumn}, sr.completed, sr.pages_visited, sr.potential_postings_inspected,
               sr.jobs_discovered, sr.failure_count, ${startedAtColumn}, ${durationColumn}, sr.status
        FROM source_run_results sr JOIN sources s ON s.id = sr.source_id
        WHERE sr.run_id = @runId
        ORDER BY ${hasDatabaseColumn(database, "source_run_results", "settled") ? "sr.settled ASC," : ""} sr.jobs_discovered DESC, s.url
      `).all({ runId: sourceRunId }) as unknown as Array<Omit<CompactSourceResult, "settled" | "completed" | "pages_visited" | "potential_postings_inspected" | "jobs_discovered" | "failure_count" | "duration_ms"> & {
        settled: number | bigint;
        completed: number | bigint;
        pages_visited: number | bigint;
        potential_postings_inspected: number | bigint;
        jobs_discovered: number | bigint;
        failure_count: number | bigint;
        duration_ms: number | bigint | null;
      }>;
      sourceResults = rows.map((row) => ({
        url: normalizeCatalogSourceUrl(row.url),
        settled: asFiniteNumber(row.settled),
        completed: asFiniteNumber(row.completed),
        pages_visited: asFiniteNumber(row.pages_visited),
        potential_postings_inspected: asFiniteNumber(row.potential_postings_inspected),
        jobs_discovered: asFiniteNumber(row.jobs_discovered),
        failure_count: asFiniteNumber(row.failure_count),
        started_at: row.started_at,
        duration_ms: row.duration_ms === null ? null : asFiniteNumber(row.duration_ms),
        status: row.status,
      }));
      // Older/manual runs may have requested both aliases. Keep one outcome
      // per catalog source, preferring a settled and more recent attempt.
      const byUrl = new Map<string, CompactSourceResult>();
      for (const result of sourceResults) {
        const previous = byUrl.get(result.url);
        if (!previous || result.settled > previous.settled
          || (result.settled === previous.settled && (result.started_at ?? "") > (previous.started_at ?? ""))) {
          byUrl.set(result.url, result);
        }
      }
      sourceResults = [...byUrl.values()];
    } catch {
      sourceResults = [];
    }
  }

  const sourcesByUrl = new Map<string, SourceRow>([...configuredSourceUrls].map((url) => [url, { url, last_crawled_at: null, last_status: null, is_configured: 1 }]));
  try {
    const configuredColumn = hasDatabaseColumn(database, "sources", "is_configured") ? ", is_configured" : ", 0 AS is_configured";
    const storedSources = database.prepare(`
      SELECT url, last_crawled_at, last_status${configuredColumn} FROM sources ORDER BY url
    `).all() as unknown as SourceRow[];
    for (const source of storedSources) {
      if (isRetiredInternListSource(source.url)) continue;
      const url = normalizeCatalogSourceUrl(source.url);
      if (!sourcesByUrl.has(url) && source.is_configured !== 1) continue;
      const previous = sourcesByUrl.get(url);
      // Retain historical rows in SQLite while showing the latest crawl under
      // the same identity used by the recurring source catalog.
      if (!previous || (source.last_crawled_at ?? "") > (previous.last_crawled_at ?? "")) {
        sourcesByUrl.set(url, { ...source, url });
      }
    }
  } catch {
    // Keep the configured catalog even when the sources table is missing.
  }
  for (const result of sourceResults) {
    if (!sourcesByUrl.has(result.url)) sourcesByUrl.set(result.url, { url: result.url, last_crawled_at: null, last_status: null, is_configured: 0 });
  }
  const sources = [...sourcesByUrl.values()]
    .toSorted((left, right) => left.url.localeCompare(right.url))
    .map((source) => ({ ...source, isConfigured: configuredSourceUrls.has(source.url) }));

  let failures: FailureRow[] = [];
  if (sourceRunId !== null) {
    try {
      failures = database.prepare(`
        SELECT COALESCE(s.url, '(unknown)') AS source_url, f.error_type,
               f.status_code, f.message, COUNT(*) AS count
        FROM failed_pages f LEFT JOIN sources s ON s.id = f.source_id
        WHERE f.run_id = @runId
        GROUP BY source_url, f.error_type, f.status_code, f.message
        ORDER BY count DESC, source_url
        LIMIT @limit
      `).all({ runId: sourceRunId, limit: failureLimit }) as unknown as FailureRow[];
      failures = failures.map((failure) => ({ ...failure, source_url: failure.source_url === "(unknown)" ? failure.source_url : normalizeCatalogSourceUrl(failure.source_url) }));
    } catch {
      failures = [];
    }
  }
  const failures24h = readDashboardFailures24h(database);
  return { sources, sourceResults, failures, failures24h, errors24h: failures24h.length };
}

function liveSourceState(
  database: DatabaseSync,
  latestRun: RunRow | null,
  latestCompletedRun: RunRow | null,
): { scan: Record<string, unknown> } & DashboardSourceHealth {
  return {
    scan: scanPayload(latestRun, database),
    ...readDashboardSourceHealth(database, latestRun, latestCompletedRun),
  };
}

function scanPayload(
  latestRun: (Pick<RunRow, "id" | "started_at" | "status" | "heartbeat_at" | "cancel_requested_at">
    & Partial<Pick<RunRow, "error_message" | "finished_at">>) | null,
  database?: DatabaseSync,
  databasePath?: string,
): Record<string, unknown> {
  // A crashed worker can leave a RUNNING row behind. Honour the same
  // heartbeat lease used by startup run control so polling does not disable
  // Refresh forever or report an hours-old active crawl.
  const databaseRunIsActive = latestRun?.status === "RUNNING" && isFreshRunningRun(latestRun);
  const active = activeScanIsLive() || databaseRunIsActive;
  const status = active
    ? "RUNNING"
    : scanState.status === "RUNNING"
      ? "IDLE"
      : latestRun?.status === "FAILED" || scanState.status === "FAILED"
        ? "FAILED"
        : scanState.status !== "IDLE"
          ? scanState.status
          : latestRun?.status === "COMPLETED"
            ? "COMPLETED"
            : "IDLE";
  const currentSources = active ? liveCurrentSources(database, latestRun) : [];
  const activeId = activeRunId(latestRun);
  const failedError = latestRun?.status === "FAILED" ? latestRun.error_message ?? null : null;
  return {
    active,
    status,
    trigger: scanState.trigger,
    startedAt: active && databaseRunIsActive ? latestRun?.started_at : scanState.startedAt,
    finishedAt: scanState.finishedAt ?? (active ? null : latestRun?.status === "FAILED" || latestRun?.status === "COMPLETED" ? latestRun.finished_at : null),
    runId: active && databaseRunIsActive ? latestRun?.id : activeId ?? scanState.runId ?? latestRun?.id ?? null,
    terminationRequested: active && databaseRunIsActive ? latestRun?.cancel_requested_at !== null : false,
    error: active ? null : scanState.error ?? failedError,
    configuredSourceCount: database
      ? readConfiguredSourceUrls(database).length
      : databasePath
        ? readConfiguredSourceUrlsAtPath(databasePath).length
        : STATIC_CONFIGURED_SOURCES.length,
    currentSources,
    currentSource: currentSources[0] ?? null,
  };
}

async function addConfiguredSource(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  try {
    let body: Record<string, unknown>;
    const rawBody = await readRequestBody(request);
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new DashboardValidationError("Request body must be valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new DashboardValidationError("Request body must be a JSON object");
    }
    const url = optionalHttpUrl(body.url, "url");
    if (!url) throw new DashboardValidationError("url is required");
    const parsed = new URL(url);
    if (isRetiredInternListSource(url)) throw new DashboardValidationError(RETIRED_INTERN_LIST_MESSAGE);
    if (parsed.username || parsed.password) {
      throw new DashboardValidationError("url must not contain embedded credentials");
    }

    const database = new InternshipDatabase(databasePath);
    let source: ReturnType<InternshipDatabase["configureSource"]>;
    try {
      source = database.configureSource(url);
    } finally {
      database.close();
    }
    invalidateDashboardDataCache();

    let started = false;
    let queued = false;
    if (activeScanIsLive()) {
      queuedSourceScan = {
        databasePath,
        sources: [...new Set([...(queuedSourceScan?.sources ?? []), url])],
      };
      queued = true;
    } else {
      started = startConfiguredSourceScan(databasePath, dashboardSettings, "refresh", [url]);
    }
    jsonResponse(response, started || queued ? 202 : 200, {
      ok: true,
      source,
      started,
      queued,
      scan: scanPayload(readRunningRun(databasePath), undefined, databasePath),
    }, { request, cacheControl: "no-store" });
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

function ensureListingActionsTable(databasePath: string): void {
  if (!existsSync(databasePath)) return;
  const database = new DatabaseSync(databasePath);
  try {
    // Startup can race when two dashboard workers are launched together.
    // Acquire one write reservation before any DDL/backfill so another
    // starter observes either the old schema or the complete migration, never
    // an intermediate identity set.
    database.exec("PRAGMA busy_timeout = 30000");
    database.exec("BEGIN IMMEDIATE");
    try {
      ensureRunCancellationSchema(database);
      ensureListingActionSchema(database);
      ensureDashboardRevisionSchema(database);
      ensureDashboardCatalogIndex(database);
      database.exec(`CREATE INDEX IF NOT EXISTS internships_analytics_inventory_idx
        ON internships(availability_status, lifecycle_status, first_seen_at, id)`);
      backfillListingActionIdentities(database);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.close();
  }
}

function readClosedCount(database: DatabaseSync): number {
  const row = database.prepare(`
    SELECT COUNT(*) AS count
    FROM internships
    WHERE availability_status = 'closed'
  `).get() as unknown as { count: number | bigint };
  return Number(row.count);
}

function readHiddenCount(database: DatabaseSync): number {
  const row = database.prepare(`
    SELECT COUNT(*) AS count
    FROM ${accountActionReadTable()}
    WHERE action = 'cant_fit'
  `).get() as unknown as { count: number | bigint };
  return Number(row.count);
}

function hasDatabaseColumn(database: DatabaseSync, table: string, column: string): boolean {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  return columns.some((item) => item.name === column);
}

function toApplicationItem(
  row: ApplicationActionRow,
  destinations: JobrightDestinationMap,
): Record<string, unknown> {
  let role: FastRoleCard | null = null;
  let roleJobId: string | null = row.job_id;
  if (row.payload_json) {
    try {
      const payload = InternshipSchema.parse(JSON.parse(row.payload_json));
      const resolvedRole = dashboardRoleWithOriginalLinks({
        ...payload,
        listingType: row.listing_type,
        listingId: row.listing_id,
      }, destinations);
      if (resolvedRole) {
        roleJobId = row.job_id ?? resolvedRole.jobId;
        role = compactRole(resolvedRole, false);
      }
    } catch {
      // Keep the durable action visible even if its historical role payload is
      // no longer parseable.
    }
  }
  const stage: ApplicationStage = isApplicationStage(row.application_stage)
    ? row.application_stage
    : applicationStageFromLegacyStatus(row.application_status);
  const location = row.location
    ? row.location.split(" · ").map((value) => value.trim()).filter(Boolean)
    : (role?.location ?? []);
  return {
    listingKey: row.listing_key,
    listingType: row.listing_type,
    listingId: row.listing_id,
    company: row.company,
    title: row.title,
    location,
    jobId: roleJobId ?? role?.jobId ?? null,
    applicationUrl: dashboardLinkForAction(row.application_url, roleJobId, destinations) ?? role?.applicationUrl ?? null,
    postingUrl: dashboardLinkForAction(row.posting_url, roleJobId, destinations) ?? role?.postingUrl ?? null,
    stage,
    // Keep the old field in the response for older dashboard bundles while
    // the stage field becomes the canonical application progress value.
    status: legacyApplicationStatusForStage(stage),
    appliedAt: row.created_at,
    role,
  };
}

function applicationCounts(applications: Array<Record<string, unknown>>): Record<ApplicationStage | "all", number> {
  const counts = {
    all: applications.length,
    applied: 0,
    oa: 0,
    recruiter: 0,
    interview: 0,
    final: 0,
    offer: 0,
    rejected: 0,
  } satisfies Record<ApplicationStage | "all", number>;
  for (const application of applications) {
    const stage = isApplicationStage(application.stage) ? application.stage : "applied";
    counts[stage] += 1;
  }
  return counts;
}

async function serveApplications(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  try {
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      let rows: ApplicationActionRow[];
      try {
        rows = database.prepare(`
          SELECT a.listing_key, a.listing_type, a.listing_id, a.action, a.company,
                 a.normalized_company, a.title, a.created_at, a.application_status,
                 a.application_stage,
                 a.application_url, a.posting_url, a.job_id, a.location,
                 i.payload_json
          FROM ${accountActionReadTable()} a
          LEFT JOIN internships i
            ON a.listing_type = 'internship' AND i.id = a.listing_id
          WHERE a.action = 'applied'
          ORDER BY a.created_at DESC, a.listing_key
        `).all() as unknown as ApplicationActionRow[];
      } catch (error) {
        // A dashboard can briefly serve an old database while startup schema
        // migration is still pending. Treat those historical applications as
        // pending rather than making the track view unavailable.
        if (!(error instanceof Error) || !/no such table|no such column/i.test(error.message)) throw error;
        rows = database.prepare(`
          SELECT a.listing_key, a.listing_type, a.listing_id, a.action, a.company,
                 a.normalized_company, a.title, a.created_at,
                 'pending' AS application_status, 'applied' AS application_stage, a.application_url,
                 a.posting_url, a.job_id, a.location, i.payload_json
          FROM ${accountActionReadTable()} a
          LEFT JOIN internships i
            ON a.listing_type = 'internship' AND i.id = a.listing_id
          WHERE a.action = 'applied'
          ORDER BY a.created_at DESC, a.listing_key
        `).all() as unknown as ApplicationActionRow[];
      }
      const destinations = readJobrightDestinationMap(database);
      /* Today/application reminder support is dormant for now.
      const hasReminders = database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'user_application_reminders'").get();
      const reminders = hasReminders ? database.prepare("SELECT listing_key, follow_up_at, interview_at FROM user_application_reminders WHERE user_id = ?")
        .all(accountActionUserId() ?? "") as unknown as Array<{ listing_key: string; follow_up_at: string | null; interview_at: string | null }> : [];
      const reminderMap = new Map(reminders.map((row) => [row.listing_key, row]));
      const applications = rows.map((row) => ({ ...toApplicationItem(row, destinations),
        followUpAt: reminderMap.get(row.listing_key)?.follow_up_at ?? null,
        interviewAt: reminderMap.get(row.listing_key)?.interview_at ?? null,
      }));
      */
      const applications = rows.map((row) => toApplicationItem(row, destinations));
      jsonResponse(response, 200, {
        contract: "dashboard.applications.v1",
        generatedAt: new Date().toISOString(),
        applications,
        counts: applicationCounts(applications),
      }, { request, cacheControl: "private, no-cache, must-revalidate" });
    } finally {
      database.close();
    }
  } catch (error) {
    jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

async function updateApplicationStage(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  try {
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    const rawBody = await readRequestBody(request);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new DashboardValidationError("Request body must be valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new DashboardValidationError("Request body must be a JSON object");
    if (!isListingType(body.listingType)) throw new DashboardValidationError("listingType must be internship or grind");
    const requestedStage = body.stage ?? (
      body.status === "accepted" ? "offer" : body.status === "pending" ? "applied" : body.status
    );
    if (!isApplicationStage(requestedStage)) {
      throw new DashboardValidationError("stage must be applied, oa, recruiter, interview, final, offer, or rejected");
    }
    const stage: ApplicationStage = requestedStage;
    const listingId = requiredString(body.listingId, "listingId");
    const listingKey = listingActionKey(body.listingType, listingId);
    const database = new DatabaseSync(databasePath);
    try {
      database.exec("PRAGMA busy_timeout = 30000");
      database.exec("BEGIN IMMEDIATE");
      try {
        ensureAccountActionSchema(database);
        const result = database.prepare(`
          UPDATE user_listing_actions
          SET application_stage = @stage,
              application_status = CASE
                WHEN @stage = 'offer' THEN 'accepted'
                WHEN @stage = 'rejected' THEN 'rejected'
                ELSE 'pending'
              END
          WHERE user_id = @userId AND listing_key = @listingKey AND action = 'applied'
        `).run({ listingKey, stage, userId: accountActionUserId()! });
        if (Number(result.changes) === 0) throw new DashboardValidationError("Applied application not found");
        const countRows = database.prepare(`
          SELECT application_stage, COUNT(*) AS count
          FROM ${accountActionReadTable()}
          WHERE action = 'applied'
          GROUP BY application_stage
        `).all() as unknown as Array<{ application_stage: string; count: number | bigint }>;
        const counts: Record<ApplicationStage | "all", number> = {
          all: 0,
          applied: 0,
          oa: 0,
          recruiter: 0,
          interview: 0,
          final: 0,
          offer: 0,
          rejected: 0,
        };
        for (const row of countRows) {
          const rowStage = isApplicationStage(row.application_stage) ? row.application_stage : "applied";
          counts[rowStage] += Number(row.count);
          counts.all += Number(row.count);
        }
        database.exec("COMMIT");
        jsonResponse(response, 200, {
          ok: true,
          listingKey,
          stage,
          status: legacyApplicationStatusForStage(stage),
          counts,
        }, { request, cacheControl: "no-store" });
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    } finally {
      database.close();
    }
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

function readDashboardActionMatcher(database: DatabaseSync) {
  try {
    // Rebuild from both the persisted aliases and the action context. The
    // context rebuild covers legacy rows and actions whose original listing
    // was merged or removed from the internships table.
    return compileListingActionMatcher(readListingActionIdentities(database, accountActionUserId()));
  } catch {
    try {
      // Keep old databases readable while their identity projection is being
      // created or when only the narrow projection is available.
      return compileListingActionMatcher(readPersistedListingActionIdentities(database, accountActionUserId()));
    } catch {
      return compileListingActionMatcher([]);
    }
  }
}

function dashboardRoleIsHandled(
  role: DashboardInternship,
  actionMatcher: ListingActionMatcher,
): boolean {
  const listingKey = listingActionKey(role.listingType ?? "internship", role.listingId ?? role.id);
  return actionMatcher.matches(role, undefined, listingKey);
}

function dashboardAuthorizationText(role: DashboardInternship): string {
  return [
    role.title,
    role.description,
    ...role.responsibilities,
    ...role.requiredQualifications,
    ...role.preferredQualifications,
    ...role.educationRequirements,
    ...role.graduationRequirements,
    ...role.experienceRequirements,
    ...role.workAuthorizationRequirements,
    role.sponsorshipInformation ?? "",
    ...(role.qualificationDetails?.evidence ?? []),
    ...(role.qualificationDetails?.degreeRequirements ?? []),
    ...(role.qualificationDetails?.yearOfStudy ?? []),
    role.qualificationDetails?.expectedGraduation ?? "",
    role.qualificationDetails?.upperYearRequirement ?? "",
  ].join("\n");
}

function dashboardWorkAuthorizationAllowed(role: DashboardInternship): boolean {
  // Sponsorship availability is an offer attribute for applicants to evaluate.
  // Keep the dashboard's hard exclusion for postings that require US citizenship.
  return !hasUSCitizenshipRequirement(dashboardAuthorizationText(role));
}

function dashboardListingContentAllowed(role: DashboardInternship): boolean {
  return isListingKeywordPolicyAllowed(role)
    && dashboardWorkAuthorizationAllowed(role)
    && isSecurityClearanceAllowed(role)
    && !isExcludedJobTitle(role.title)
    && !hasUnavailablePageContent([role.title, role.description, ...role.responsibilities].join("\n"));
}

function dashboardRolePassesHardFilters(
  role: DashboardInternship,
  handled: boolean,
  verifiedLinkedInUrls: Set<string> | null,
  includeHistoricalPosting = false,
  deferLinkedInVerification = false,
): boolean {
  if (handled) return false;
  if (Date.parse(role.firstSeenAt ?? role.discoveredAt) < boardFirstSeenCutoff) return false;
  if (role.csJobsInactiveAt != null && Date.now() >= role.csJobsInactiveAt) return false;
  // This gate applies to every visible status, including closed roles. A
  // closed historical record may be retained for lifecycle tracking, but it
  // must still satisfy the user-facing technical + placement vocabulary.
  if (!hasRequiredListingKeywords(role)) return false;

  // Apply the same fixed dashboard policy to every source. Live-board roles
  // have sparse metadata, but they still carry enough normalized title,
  // location, authorization, destination, and lifecycle data to be checked by
  // the shared rules below.
  if (!dashboardWorkAuthorizationAllowed(role)) return false;
  const isClosed = role.availabilityStatus === "closed";
  if (!isClosed && !dashboardListingContentAllowed(role)) return false;
  if (!isClosed && !deferLinkedInVerification && !hasVerifiedLinkedInDestinations(role, verifiedLinkedInUrls)) return false;
  if (!isClosed && !isAllowedPostingLocation(role.normalizedLocations, role.remoteStatus)) return false;
  if (!isClosed && !includeHistoricalPosting && isDashboardPostingTooOld(role.repostedAt ?? role.postingDate)) return false;
  return true;
}

function isNewLiveBoardJob(job: GrindJob, now = Date.now()): boolean {
  return isWithinNewRoleBannerWindow(job.firstSeen, now);
}

function toLiveBoardInternship(
  job: GrindJob,
  latestCompletedRun: RunRow | null,
  verifiedAt: string,
): DashboardInternship {
  const isNew = isNewLiveBoardJob(job);
  const lifecycleStatus = isNew ? "NEW" : "UNCHANGED";
  const internship = grindJobToInternship(job, GRIND_JOB_BOARD_SOURCE_URL, verifiedAt);
  return {
    ...internship,
    lifecycleStatus,
    listingType: "grind",
    listingId: job.id,
    listingSource: GRIND_JOB_BOARD_SOURCE_URL,
    firstSeenAt: job.firstSeen,
    lastSeenAt: verifiedAt,
    ...(latestCompletedRun ? { statusRunId: latestCompletedRun.id } : {}),
    missCount: 0,
  };
}

function mergeLiveBoardInternships(
  storedInternships: DashboardInternship[],
  liveBoardInternships: DashboardInternship[],
  identityCache?: ListingIdentityCache,
  identityForRole: (role: DashboardInternship) => DashboardInternship = (role) => role,
  now = Date.now(),
): DashboardInternship[] {
  const roles = [...storedInternships, ...liveBoardInternships];
  const quality = new Map(roles.map((role) => [role, internshipQuality(role)]));
  const index = new ListingIdentityIndex<DashboardInternship>(identityCache, true);
  const canonicalByRole = new Map<DashboardInternship, DashboardInternship>();
  // Choose an open employer/ATS posting before a source copy, while retaining
  // the feed's original order and the selected role's durable action key.
  for (const role of roles.toSorted((left, right) =>
    Number(right.availabilityStatus === "open") - Number(left.availabilityStatus === "open")
    || quality.get(right)! - quality.get(left)!)) {
    const identity = identityForRole(role);
    const existing = isRecentListing(role.lastSeenAt ?? role.lastVerifiedAt, now)
      ? index.find(identity, (other) => isRecentListing(other.lastSeenAt ?? other.lastVerifiedAt, now)
        && !(other.repostedAt && role.availabilityStatus === "closed"
          && (role.firstSeenAt ?? role.discoveredAt) < other.repostedAt))
      : undefined;
    if (existing !== undefined) {
      existing.sources = [...new Set([...existing.sources, ...role.sources])];
      existing.postingDate = earliestPostingDate([existing, role]);
      canonicalByRole.set(role, existing);
    } else {
      index.add(role, identity);
      canonicalByRole.set(role, role);
    }
  }
  const merged: DashboardInternship[] = [];
  const seen = new Set<DashboardInternship>();
  for (const role of roles) {
    const canonical = canonicalByRole.get(role)!;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    merged.push(canonical);
  }
  return merged;
}

function asFiniteNumber(value: number | bigint | null | undefined): number {
  if (typeof value === "bigint") return Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function runCancelRequestedColumn(database: DatabaseSync): string {
  return hasDatabaseColumn(database, "crawl_runs", "cancel_requested_at")
    ? "cancel_requested_at"
    : "NULL AS cancel_requested_at";
}

function runHeartbeatColumn(database: DatabaseSync): string {
  return hasDatabaseColumn(database, "crawl_runs", "heartbeat_at")
    ? "heartbeat_at"
    : "NULL AS heartbeat_at";
}

const RECENT_DASHBOARD_RUN_LIMIT = 5;
const DASHBOARD_RUN_HISTORY_LIMIT = 40;

type RecentDashboardRun = Omit<Pick<RunRow, "id" | "started_at" | "finished_at" | "status" | "internships_discovered">, "status"> & {
  status: RunRow["status"] | "TERMINATED";
};

function compactRecentDashboardRuns(runs: RunRow[], limit = RECENT_DASHBOARD_RUN_LIMIT): RecentDashboardRun[] {
  return runs.slice(0, limit).map((run) => ({
    id: run.id,
    started_at: run.started_at,
    finished_at: run.finished_at,
    status: run.status === "FAILED" && /terminated by user/i.test(run.error_message || "")
      ? "TERMINATED"
      : run.status,
    internships_discovered: run.internships_discovered,
  }));
}

function readDashboardRuns(database: DatabaseSync, limit = 12): RunRow[] {
  const cancelRequestedColumn = runCancelRequestedColumn(database);
  const heartbeatColumn = runHeartbeatColumn(database);
  return database.prepare(`
    SELECT id, started_at, finished_at, status, sources_requested, sources_settled, sources_completed,
           pages_visited, potential_postings_inspected, internships_discovered,
           new_count, updated_count, unchanged_count, closed_count, error_message, ${cancelRequestedColumn},
           ${heartbeatColumn}
    FROM crawl_runs ORDER BY id DESC LIMIT @limit
  `).all({ limit }) as unknown as RunRow[];
}

function readLatestCompletedRun(database: DatabaseSync): RunRow | null {
  const cancelRequestedColumn = runCancelRequestedColumn(database);
  const heartbeatColumn = runHeartbeatColumn(database);
  return asRun(database.prepare(`
    SELECT id, started_at, finished_at, status, sources_requested, sources_settled, sources_completed,
           pages_visited, potential_postings_inspected, internships_discovered,
           new_count, updated_count, unchanged_count, closed_count, error_message, ${cancelRequestedColumn},
           ${heartbeatColumn}
    FROM crawl_runs WHERE status = 'COMPLETED' ORDER BY id DESC LIMIT 1
  `).get() as unknown as RunRow | undefined);
}

function fastDatabaseFileIdentity(databasePath: string): string {
  try {
    const stat = statSync(databasePath);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return databasePath;
  }
}

function readTrackerDataVersion(tracker: FastDatabaseRevisionTracker): number | null {
  try {
    const row = tracker.database.prepare("PRAGMA data_version").get() as unknown as { data_version?: number | bigint } | undefined;
    const value = row?.data_version;
    const numeric = typeof value === "bigint" ? Number(value) : value;
    return typeof numeric === "number" && Number.isFinite(numeric) ? numeric : null;
  } catch {
    return null;
  }
}

function readDatabaseDataVersion(database: DatabaseSync): number | null {
  try {
    const row = database.prepare("PRAGMA data_version").get() as unknown as { data_version?: number | bigint } | undefined;
    const value = row?.data_version;
    const numeric = typeof value === "bigint" ? Number(value) : value;
    return typeof numeric === "number" && Number.isFinite(numeric) ? numeric : null;
  } catch {
    return null;
  }
}

function readFastDatabaseRevisionTracker(databasePath: string): FastDatabaseRevisionTracker | null {
  const trackerKey = `${databasePath}:${accountActionCacheKey()}:${currentCatalogScope()}`;
  const fileIdentity = fastDatabaseFileIdentity(databasePath);
  const existing = fastDatabaseRevisionTrackers.get(trackerKey);
  if (existing?.fileIdentity === fileIdentity) return existing;
  if (existing) {
    try {
      existing.database.close();
    } catch {
      // The old file may already have been replaced or closed by the runtime.
    }
    fastDatabaseRevisionTrackers.delete(trackerKey);
  }
  try {
    const tracker: FastDatabaseRevisionTracker = {
      database: new DatabaseSync(databasePath, { readOnly: true }),
      fileIdentity,
      snapshot: null,
    };
    tracker.database.exec("PRAGMA busy_timeout = 5000");
    fastDatabaseRevisionTrackers.set(trackerKey, tracker);
    while (fastDatabaseRevisionTrackers.size > 16) {
      const oldest = fastDatabaseRevisionTrackers.keys().next().value;
      if (oldest === undefined) break;
      fastDatabaseRevisionTrackers.get(oldest)?.database.close();
      fastDatabaseRevisionTrackers.delete(oldest);
    }
    return tracker;
  } catch {
    return null;
  }
}

function readFastDatabaseRevisionSnapshot(
  databasePath: string,
  database: DatabaseSync,
): FastDatabaseRevisionSnapshot {
  const tracker = readFastDatabaseRevisionTracker(databasePath);
  const fileIdentity = tracker?.fileIdentity ?? fastDatabaseFileIdentity(databasePath);
  let before = tracker ? readTrackerDataVersion(tracker) : null;
  if (before === null) before = readDatabaseDataVersion(database);
  if (tracker?.snapshot && before !== null && tracker.snapshot.dataVersion === before) {
    // A writer may commit between the first data_version read and this cache
    // check. Confirm the stamp immediately before returning the cached rows;
    // otherwise a poll could briefly publish a validator for the prior DB
    // revision.
    const confirmed = readTrackerDataVersion(tracker);
    if (confirmed === before) return tracker.snapshot;
    before = confirmed;
  }

  const readCurrentSnapshot = (snapshotDataVersion: number | null): FastDatabaseRevisionSnapshot => {
    // A read transaction keeps the cheap durable revision counters coherent
    // with aggregate metadata. This matters when a crawler commits during a
    // poll and also lets heartbeat-only writes skip catalog materialization.
    database.exec("BEGIN");
    let committed = false;
    try {
      const revisions = readDashboardRevisionCounters(database);
      const previous = tracker?.snapshot?.fileIdentity === fileIdentity
        && tracker.snapshot.revisionCounters !== null
        ? tracker.snapshot
        : null;
      const countersUnchanged = revisions !== null
        && previous !== null
        && revisions.roles === previous.revisionCounters?.roles
        && revisions.memberships === previous.revisionCounters?.memberships
        && revisions.actions === previous.revisionCounters?.actions
        && revisions.identities === previous.revisionCounters?.identities;
      if (countersUnchanged && previous !== null) {
        database.exec("COMMIT");
        committed = true;
        return {
          ...previous,
          dataVersion: snapshotDataVersion,
          fileIdentity,
          revisionCounters: revisions,
        };
      }

      const readActionMeta = (): FastActionRevisionMeta => database.prepare(`
        SELECT COUNT(*) AS action_count,
               MAX(created_at) AS action_created,
               SUM(CASE WHEN action = 'cant_fit' THEN 1 ELSE 0 END) AS hidden_count,
               COUNT(CASE WHEN action = 'applied' THEN 1 END) AS applied_roles
        FROM ${accountActionReadTable()}
      `).get() as unknown as FastActionRevisionMeta;

      const actionMeta = revisions !== null
        && previous !== null
        && revisions.actions === previous.revisionCounters?.actions
        ? previous.actionMeta
        : (() => {
          try {
            return readActionMeta();
          } catch {
            // Legacy databases may not have action tables until dashboard startup finishes its migration.
            return { action_count: 0, action_created: null, hidden_count: 0, applied_roles: 0 };
          }
        })();

      let roleRevision: string;
      let newListingRevision: string;
      let actionRevision: string;
      if (revisions !== null) {
        // The file identity prevents equal counter values in a replaced DB
        // from colliding with the prior file's cached catalog.
        roleRevision = sha256(JSON.stringify({ fileIdentity, revision: revisions.roles }));
        newListingRevision = sha256(JSON.stringify({ fileIdentity, revision: revisions.memberships }));
        actionRevision = sha256(JSON.stringify({
          fileIdentity,
          actions: revisions.actions,
          identities: revisions.identities,
        }));
      } else {
        fastDatabaseRevisionScanTestHook?.("roles");
        const roleRevisionRows = database.prepare(`
          SELECT id, payload_json, content_hash, lifecycle_status, availability_status, first_seen_at,
                 last_seen_at, last_verified_at, status_run_id, miss_count
          FROM internships ORDER BY id
        `).all() as unknown as Array<Record<string, unknown>>;
        // Legacy stores without the complete trigger set retain payload-only
        // write detection through the original full-content hashes.
        roleRevision = sha256(JSON.stringify(roleRevisionRows));
        let newListingRows: Array<Record<string, unknown>> = [];
        let membershipHistoryAvailable = false;
        try {
          fastDatabaseRevisionScanTestHook?.("memberships");
          newListingRows = database.prepare(`
            SELECT run_id, internship_id, lifecycle_status
            FROM run_internships ORDER BY run_id, internship_id
          `).all();
          membershipHistoryAvailable = true;
        } catch {
          // Legacy fixtures may not include run membership history.
        }
        newListingRevision = membershipHistoryAvailable ? sha256(JSON.stringify(newListingRows)) : "none";
        actionRevision = "none";
        try {
          fastDatabaseRevisionScanTestHook?.("actions");
          const actionRevisionRows = database.prepare(`
            SELECT listing_key, listing_type, listing_id, action, company, normalized_company, title,
                   application_status, application_stage, application_url, posting_url, job_id, location, created_at
            FROM ${accountActionReadTable()} ORDER BY listing_key
          `).all() as unknown as Array<Record<string, unknown>>;
          let identityRevisionRows: Array<Record<string, unknown>> = [];
          try {
            fastDatabaseRevisionScanTestHook?.("identities");
            identityRevisionRows = database.prepare(`
              SELECT listing_key, identity_key, direct_job_ids_json
              FROM ${accountActionReadTable(true)} ORDER BY listing_key, identity_key
            `).all();
          } catch {
            // The identity table is optional on the oldest dashboard databases.
          }
          actionRevision = sha256(JSON.stringify({ actions: actionRevisionRows, identities: identityRevisionRows }));
        } catch {
          // Keep the legacy no-action schema versionable.
        }
        // Store the scoped revision values in the generic revision fields to
        // match the legacy fallback's original semantics.
        const snapshot: FastDatabaseRevisionSnapshot = {
          dataVersion: snapshotDataVersion,
          fileIdentity,
          revisionCounters: null,
          actionMeta,
          roleRevision,
          newListingRevision,
          actionRevision,
        };
        database.exec("COMMIT");
        committed = true;
        return snapshot;
      }
      database.exec("COMMIT");
      committed = true;
      return {
        dataVersion: snapshotDataVersion,
        fileIdentity,
        revisionCounters: revisions,
        actionMeta,
        roleRevision,
        newListingRevision,
        actionRevision,
      };
    } finally {
      if (!committed) {
        try {
          database.exec("ROLLBACK");
        } catch {
          // Preserve the original read error.
        }
      }
    }
  };

  let snapshot = readCurrentSnapshot(before);
  // A writer can commit while the metadata transaction is open. Retry from
  // the newly observed stamp so the hash and its stamp always describe the
  // same SQLite snapshot. If churn persists, return an uncached snapshot with
  // its starting stamp; the list builder's post-read check will discard it.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const after = (tracker ? readTrackerDataVersion(tracker) : null) ?? readDatabaseDataVersion(database);
    if (after === before) {
      snapshot = { ...snapshot, dataVersion: after };
      if (tracker && after !== null) tracker.snapshot = snapshot;
      return snapshot;
    }
    before = after;
    if (attempt < 2) snapshot = readCurrentSnapshot(before);
  }
  return snapshot;
}

function currentFastDatabaseDataVersion(databasePath: string, database: DatabaseSync): number | null {
  const tracker = readFastDatabaseRevisionTracker(databasePath);
  return (tracker ? readTrackerDataVersion(tracker) : null) ?? readDatabaseDataVersion(database);
}

function fastDatabaseRevisionIsCurrent(
  databasePath: string,
  expectedDataVersion: number | null,
  database: DatabaseSync,
): boolean {
  const currentDataVersion = currentFastDatabaseDataVersion(databasePath, database);
  // A database connection that cannot expose data_version is exceptionally
  // old/unsupported. Preserve the legacy read path in that case; normal
  // Node 24 SQLite connections always provide the stamp.
  return expectedDataVersion === null || currentDataVersion === null || currentDataVersion === expectedDataVersion;
}

function readFastVersionMetadata(
  database: DatabaseSync,
  board: GrindJobBoardSnapshot,
  verification: VerificationSnapshot,
  databasePath: string,
  relativeBase = Date.now(),
): FastVersionMetadata {
  const metadataStarted = dashboardPerfStart();
  // In the deterministic race test, perform the initial run query before the
  // revision capture and commit the injected progress update immediately
  // afterward. Production requests skip this test-only pre-query; their run
  // read below happens after the revision boundary, avoiding an extra query on
  // the warm path.
  if (fastRunRevisionCaptureTestHook !== null) {
    readDashboardRuns(database, 1);
    consumeFastRunRevisionCaptureTestHook();
  }
  const revisionStarted = dashboardPerfStart();
  const revisionSnapshot = readFastDatabaseRevisionSnapshot(databasePath, database);
  dashboardPerfLog("metadata.revisionSnapshot", revisionStarted, { path: databasePath });
  const latestRun = asRun(readDashboardRuns(database, 1)[0]);
  if (!fastDatabaseRevisionIsCurrent(databasePath, revisionSnapshot.dataVersion, database)) {
    throw new FastSnapshotChangedError();
  }
  const { actionMeta, roleRevision, newListingRevision, actionRevision } = revisionSnapshot;
  let recentActionCount = 0;
  try {
    recentActionCount = Number((database.prepare(`SELECT COUNT(*) AS count FROM ${accountActionReadTable()} WHERE created_at > ?`)
      .get(listingDuplicateCutoff(relativeBase)) as { count: number }).count);
  } catch { /* Legacy databases can predate actions. */ }
  const latestRunId = latestRun?.id ?? null;
  const latestRunStatus = latestRun?.status ?? null;
  const latestRunHeartbeat = latestRun?.heartbeat_at ?? null;
  const destinationRevision = sha256(JSON.stringify([...readListingDestinations(database, relativeBase)]));
  const boardLastSuccessfulSyncAt = board.lastSuccessfulSyncAt;
  const boardJobsRevision = sha256(JSON.stringify(board.jobs));
  // A crawler heartbeat/progress write changes SQLite's data_version but does
  // not change any role-card content. Clock windows stay in the public version,
  // while their card visibility/banner effects are projected from the cached
  // base index at request time.
  const latestCompletedRun = readLatestCompletedRun(database);
  const latestCompletedRunRevision = sha256(JSON.stringify(latestCompletedRun === null
    ? null
    : {
      id: latestCompletedRun.id,
      started_at: latestCompletedRun.started_at,
      finished_at: latestCompletedRun.finished_at,
      status: latestCompletedRun.status,
    }));
  const staleSafetyKey = sha256(JSON.stringify({
    boardFirstSeenCutoff,
    destinationRevision,
    databaseFileIdentity: revisionSnapshot.fileIdentity,
    account: accountActionCacheKey(),
    actionRevision,
    recentActionCount,
    board: { jobsRevision: boardJobsRevision, lastSuccessfulSyncAt: boardLastSuccessfulSyncAt },
    verification: { path: verification.path, revision: verification.revision },
  }));
  const catalogKey = sha256(JSON.stringify({
    boardFirstSeenCutoff,
    edition: dashboardEdition,
    destinationRevision,
    databaseFileIdentity: revisionSnapshot.fileIdentity,
    roles: { roleRevision, newListingRevision },
    latestCompletedRunRevision,
    board: { jobsRevision: boardJobsRevision, lastSuccessfulSyncAt: boardLastSuccessfulSyncAt },
    verification: { path: verification.path, revision: verification.revision },
  }));
  // Row revisions below cover payload and lifecycle changes. These external
  // dependencies invalidate every derived candidate, including rejected rows.
  const candidateKey = sha256(JSON.stringify({
    boardFirstSeenCutoff,
    edition: dashboardEdition,
    destinationRevision,
    databaseFileIdentity: revisionSnapshot.fileIdentity,
  }));
  const contentKey = sha256(JSON.stringify({
    boardFirstSeenCutoff,
    account: accountActionCacheKey(),
    roles: { roleRevision, newListingRevision },
    latestCompletedRunRevision,
    actions: actionRevision,
    destinationRevision,
    recentActionCount,
    board: { jobsRevision: boardJobsRevision, lastSuccessfulSyncAt: boardLastSuccessfulSyncAt },
    verificationRevision: verification.revision,
  }));
  const version = sha256(JSON.stringify({
    // Include the coherent SQLite revision itself as a final invalidation
    // boundary. This covers a committed payload/provenance change even when
    // an older database writer forgot to update content_hash.
    account: accountActionCacheKey(),
    databaseDataVersion: revisionSnapshot.dataVersion,
    // Relative labels such as "yesterday" change meaning at local midnight
    // even when the database and board are untouched.
    relativeDay: dashboardLocalDayKey(relativeBase),
    newRoleBannerWindow: newRoleBannerCacheKey(relativeBase),
    boardFirstSeenCutoff,
    postingAgeWindow: dashboardPostingAgeKey(relativeBase),
    roles: {
      revision: roleRevision,
      newListingRevision,
    },
    actions: {
      recentActionCount,
      destinationRevision,
      revision: actionRevision,
      count: asFiniteNumber(actionMeta.action_count),
      created: actionMeta.action_created,
      hidden: asFiniteNumber(actionMeta.hidden_count),
      appliedRoles: asFiniteNumber(actionMeta.applied_roles),
    },
    latestRun,
    scanState: {
      status: scanState.status,
      trigger: scanState.trigger,
      startedAt: scanState.startedAt,
      finishedAt: scanState.finishedAt,
      runId: scanState.runId,
      error: scanState.error,
      currentSources: scanState.currentSources,
    },
    scan: scanPayload(latestRun, database),
    board: {
      revision: boardJobsRevision,
      status: board.status,
      lastAttemptAt: board.lastAttemptAt,
      lastSuccessfulSyncAt: boardLastSuccessfulSyncAt,
      count: board.jobCount,
      freshCount: board.freshCount,
      companyCount: board.companyCount,
      companiesSynced: board.companiesSynced,
      companiesRefreshed: board.companiesRefreshed,
      cacheTtlMinutes: board.cacheTtlMinutes,
      attempts: board.attempts,
      retrievalUrl: board.retrievalUrl,
      failures: board.failures,
      latestFirstSeen: board.jobs.reduce<string | null>((latest, job) => (
        latest === null || job.firstSeen > latest ? job.firstSeen : latest
      ), null),
    },
    verification: {
      path: verification.path,
      revision: verification.revision,
    },
  }));
  const metadata: FastVersionMetadata = {
    version,
    contentKey,
    catalogKey,
    candidateKey,
    staleSafetyKey,
    databaseFileIdentity: revisionSnapshot.fileIdentity,
    usesDashboardRevisionCounters: revisionSnapshot.revisionCounters !== null,
    isStaleProjection: false,
    databaseDataVersion: revisionSnapshot.dataVersion,
    actionCount: asFiniteNumber(actionMeta.action_count),
    hiddenCount: asFiniteNumber(actionMeta.hidden_count),
    appliedRoleCount: asFiniteNumber(actionMeta.applied_roles),
    latestRunId,
    latestRunStatus,
    latestRunHeartbeat,
    boardLastSuccessfulSyncAt,
    verificationRevision: verification.revision,
  };
  dashboardPerfLog("metadata.total", metadataStarted, { path: databasePath });
  return metadata;
}

function fastListingKey(role: Pick<DashboardInternship, "id" | "listingType" | "listingId">): string {
  return listingActionKey(role.listingType ?? "internship", role.listingId ?? role.id);
}

function fastRoleSearchText(role: DashboardInternship): string {
  return [
    role.company,
    role.title,
    ...role.location,
    ...role.technologies,
    ...role.categories,
    role.description,
    role.listingSource ?? "",
    role.sourceUrl,
    ...role.sources,
  ].join(" ").toLocaleLowerCase();
}

function fastRolePublicSearchText(role: DashboardInternship): string {
  return [
    role.company,
    role.title,
    ...role.location,
    ...role.technologies,
    ...role.categories,
    role.description,
  ].join(" ").toLocaleLowerCase();
}

type SponsorshipOfferStatus = FastRoleCard["sponsorshipOfferStatus"];

function sponsorshipOfferStatusForRole(role: DashboardInternship): SponsorshipOfferStatus {
  const qualificationDetails = role.qualificationDetails;
  if (qualificationDetails?.conflicts?.some((conflict) => conflict.key === "sponsorship")) {
    return "not_stated";
  }
  if (qualificationDetails?.sponsorship === "available") return "offered";
  if (qualificationDetails?.sponsorship === "unavailable") return "not_offered";
  // `required` describes the candidate's need for sponsorship, not the
  // employer's offer. Unknown and future enum values also stay conservative.
  return "not_stated";
}

function compactRole(
  role: DashboardInternship,
  isNew: boolean,
): FastRoleCard {
  const listingType = role.listingType ?? "internship";
  const listingId = role.listingId ?? role.id;
  return {
    id: role.id,
    listingType,
    listingId,
    jobId: role.jobId,
    company: role.company,
    title: role.title,
    location: role.location,
    canadianLocation: canadianLocationForRole(role),
    remoteStatus: role.remoteStatus,
    applicationUrl: role.applicationUrl,
    postingUrl: role.postingUrl,
    sourceUrl: role.listingSource ?? role.sourceUrl,
    sources: role.sources,
    technologies: role.technologies,
    categories: role.categories,
    relevanceScore: role.relevanceScore,
    relevanceReason: role.relevanceReason,
    seasons: dashboardRoleSeasons(role),
    internshipTerm: role.internshipTerm,
    internshipYear: role.internshipYear,
    duration: role.duration,
    salary: role.salary,
    sponsorshipOfferStatus: sponsorshipOfferStatusForRole(role),
    postingDate: role.postingDate,
    deadline: role.deadline,
    lifecycleStatus: role.lifecycleStatus,
    availabilityStatus: role.availabilityStatus,
    discoveredAt: role.discoveredAt,
    lastVerifiedAt: role.lastVerifiedAt,
    firstSeenAt: role.firstSeenAt ?? role.discoveredAt,
    lastSeenAt: role.lastSeenAt ?? role.lastVerifiedAt,
    statusRunId: role.statusRunId ?? 0,
    missCount: role.missCount ?? 0,
    isNew,
  };
}

function fastRoleHasNewBanner(
  role: DashboardInternship,
  hasNewEvidence: boolean,
  relativeBase: number,
): boolean {
  if ((role.listingType ?? "internship") === "grind") {
    return isWithinNewRoleBannerWindow(role.firstSeenAt, relativeBase);
  }
  if (!hasNewEvidence || !role.firstSeenAt) return false;
  // Keep stored-role semantics aligned with readNewListingKeys, whose SQL
  // compares stored timestamps to this ISO cutoff and includes future values.
  return role.firstSeenAt >= newRoleBannerCutoffIso(relativeBase);
}

function createFastRoleEntry(
  role: DashboardInternship,
  hasNewEvidence: boolean,
  relativeBase: number,
): FastRoleEntry {
  const key = fastListingKey(role);
  const isNew = fastRoleHasNewBanner(role, hasNewEvidence, relativeBase);
  const card = compactRole(role, isNew);
  return {
    key,
    identity: role,
    actionIdentities: internshipListingActionIdentities(role),
    role,
    card,
    searchText: fastRoleSearchText(role),
    tabs: new Set(roleTabsForRole(role, card)),
    hasNewEvidence,
    isNew,
  };
}

interface FastStoredRoleCandidate {
  entry: FastRoleEntry;
  availabilityStatus: string;
  relevanceScore: number;
  company: string;
  title: string;
  companySortKey: Buffer;
  titleSortKey: Buffer;
  idSortKey: Buffer;
}

function sqliteNoCaseKey(value: string): Buffer {
  // SQLite's built-in NOCASE collation folds ASCII only. Preserve that rule
  // instead of using localeCompare, whose order varies by machine locale.
  const folded = value.replace(/[A-Z]/g, (letter) => (
    String.fromCharCode(letter.charCodeAt(0) + 32)
  ));
  return Buffer.from(folded, "utf8");
}

function compareFastStoredRoleCandidates(left: FastStoredRoleCandidate, right: FastStoredRoleCandidate): number {
  const availability = Number(left.availabilityStatus !== "open") - Number(right.availabilityStatus !== "open");
  if (availability !== 0) return availability;
  if (left.relevanceScore !== right.relevanceScore) return right.relevanceScore - left.relevanceScore;
  const company = Buffer.compare(left.companySortKey, right.companySortKey);
  if (company !== 0) return company;
  return Buffer.compare(left.titleSortKey, right.titleSortKey)
    || Buffer.compare(left.idSortKey, right.idSortKey);
}

async function yieldFastDashboardBuildBatch(rowCount: number): Promise<void> {
  if (fastDashboardBuildBatchTestHook !== null) {
    await fastDashboardBuildBatchTestHook();
    return;
  }
  if (rowCount === FAST_DASHBOARD_INDEX_BATCH_SIZE) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function fastTimedProjectionBucket(relativeBase: number): string {
  return [
    dashboardLocalDayKey(relativeBase),
    String(newRoleBannerCacheKey(relativeBase)),
    dashboardPostingAgeKey(relativeBase),
  ].join("|");
}

function canServeStaleFastDashboardIndex(
  versionMetadata: FastVersionMetadata,
  relativeBase: number,
  options: FastDashboardIndexReadOptions,
): FastDashboardIndex | null {
  if (options.allowStaleDuringCatalogRefresh !== true || !versionMetadata.usesDashboardRevisionCounters) return null;
  const cached = fastDashboardIndexCache.current;
  if (!cached?.projectedIndex || cached.base.versionMetadata.staleSafetyKey !== versionMetadata.staleSafetyKey) return null;
  const oldMetadata = cached.base.versionMetadata;
  const oldBucket = cached.projectionKey?.split("|").slice(1).join("|") ?? null;
  const currentBucket = fastTimedProjectionBucket(relativeBase);
  const staleVersionMetadata: FastVersionMetadata = {
    ...oldMetadata,
    version: oldBucket === currentBucket
      ? oldMetadata.version
      : sha256(JSON.stringify({
        staleContentKey: oldMetadata.contentKey,
        staleVersion: oldMetadata.version,
        timeBucket: currentBucket,
      })),
    isStaleProjection: true,
  };
  // Reproject age and NEW labels from the immutable old candidate pool, while
  // deriving validators only from that old snapshot and the current time.
  // Never pair stale cards with the current database version.
  return projectTimedFastDashboardIndex(cached.key, cached.base, staleVersionMetadata, relativeBase);
}

function projectTimedFastDashboardIndex(
  cacheKey: string,
  baseIndex: FastDashboardIndexBase,
  versionMetadata: FastVersionMetadata = baseIndex.versionMetadata,
  relativeBase = Date.now(),
): FastDashboardIndex {
  const projectionKey = [
    versionMetadata.contentKey,
    fastTimedProjectionBucket(relativeBase),
  ].join("|");
  const cached = fastDashboardIndexCache.current;
  if (cached?.key === cacheKey
    && cached.base === baseIndex
    && cached.projectionKey === projectionKey
    && cached.projectedIndex !== null) {
    return {
      ...cached.projectedIndex,
      versionMetadata,
      deadlineNotifications: buildClosingSoonNotifications(
        cached.projectedIndex.entries.map((entry) => entry.role as DeadlineNotificationRole),
        relativeBase,
      ),
    };
  }

  const projectEntry = (entry: FastRoleEntry): FastRoleEntry => {
    const isNew = fastRoleHasNewBanner(entry.role, entry.hasNewEvidence, relativeBase);
    const lifecycleStatus = (entry.role.listingType ?? "internship") === "grind"
      ? isNew ? "NEW" : "UNCHANGED"
      : entry.role.lifecycleStatus;
    // Projection is memoized once per time bucket. Clone the role and its
    // source list so mergeLiveBoardInternships can add board provenance
    // without mutating the immutable base candidate pools.
    const role: DashboardInternship = {
      ...entry.role,
      sources: [...entry.role.sources],
      lifecycleStatus,
    };
    return {
      ...entry,
      role,
      isNew,
      card: {
        ...entry.card,
        sources: role.sources,
        lifecycleStatus,
        isNew,
      },
    };
  };
  const visibleStoredEntries = baseIndex.storedEntries
    .filter((entry) => entry.role.csJobsInactiveAt == null || relativeBase < entry.role.csJobsInactiveAt)
    .filter((entry) => entry.role.availabilityStatus === "closed"
      || !isDashboardPostingTooOld(entry.role.repostedAt ?? entry.role.postingDate, relativeBase))
    .map(projectEntry);
  const visibleBoardEntries = baseIndex.boardEntries
    .filter((entry) => entry.role.csJobsInactiveAt == null || relativeBase < entry.role.csJobsInactiveAt)
    .filter((entry) => entry.role.availabilityStatus === "closed"
      || !isDashboardPostingTooOld(entry.role.repostedAt ?? entry.role.postingDate, relativeBase))
    .map(projectEntry);

  // Age-filter the independent sources before merging. Otherwise an expired
  // stored row could still suppress the same fresh live-board posting.
  const entryByRole = new Map<DashboardInternship, FastRoleEntry>();
  for (const entry of [...visibleStoredEntries, ...visibleBoardEntries]) {
    entryByRole.set(entry.role, entry);
  }
  const mergedRoles = mergeLiveBoardInternships(
    visibleStoredEntries.map((entry) => entry.role),
    visibleBoardEntries.map((entry) => entry.role),
    baseIndex.catalog.identityCache,
    (role) => entryByRole.get(role)!.identity,
    relativeBase,
  );
  const entries = mergedRoles.map((role) => {
    const entry = entryByRole.get(role);
    if (!entry) throw new Error("Merged role is missing its fast dashboard entry");
    if (entry.card.sources === role.sources && entry.card.postingDate === role.postingDate) return entry;
    return {
      ...entry,
      role,
      searchText: fastRoleSearchText(role),
      card: { ...entry.card, sources: role.sources, postingDate: role.postingDate },
    };
  });
  const tabCounts = Object.fromEntries(ROLE_TABS.map((tab) => [
    tab,
    entries.filter((entry) => entry.tabs.has(tab) && entry.role.availabilityStatus === "open").length,
  ])) as Record<RoleTab, number>;
  const categories = [...new Set(entries.flatMap((entry) => entry.role.categories))].toSorted();
  const stats = {
    total: entries.length,
    closed: baseIndex.closedCount,
    hidden: baseIndex.hiddenCount,
    open: entries.filter((entry) => entry.role.availabilityStatus === "open").length,
    unknown: entries.filter((entry) => entry.role.availabilityStatus === "unknown").length,
    new: entries.filter((entry) => entry.isNew && entry.role.availabilityStatus === "open").length,
    updated: entries.filter((entry) => !entry.isNew && entry.role.lifecycleStatus === "UPDATED" && entry.role.availabilityStatus === "open").length,
    unchanged: entries.filter((entry) => !entry.isNew && entry.role.lifecycleStatus === "UNCHANGED" && entry.role.availabilityStatus === "open").length,
  };
  const sharedIndex: Omit<FastDashboardIndexBase, "catalog" | "storedEntries" | "boardEntries" | "closedCount" | "hiddenCount"> = {
    scope: baseIndex.scope,
    versionMetadata: baseIndex.versionMetadata,
    generatedAt: baseIndex.generatedAt,
    latestRun: baseIndex.latestRun,
    latestCompletedRun: baseIndex.latestCompletedRun,
    runs: baseIndex.runs,
    scan: baseIndex.scan,
    sources: baseIndex.sources,
    sourceResults: baseIndex.sourceResults,
    failures: baseIndex.failures,
    failures24h: baseIndex.failures24h,
    errors24h: baseIndex.errors24h,
    appliedRoleCount: baseIndex.appliedRoleCount,
  };
  const projectedIndex: FastDashboardIndex = {
    ...sharedIndex,
    versionMetadata,
    entries,
    tabCounts,
    categories,
    stats,
    deadlineNotifications: buildClosingSoonNotifications(
      entries.map((entry) => entry.role as DeadlineNotificationRole),
      relativeBase,
    ),
  };
  if (fastDashboardIndexCache.current?.key === cacheKey && fastDashboardIndexCache.current.base === baseIndex) {
    fastDashboardIndexCache.current.projectionKey = projectionKey;
    fastDashboardIndexCache.current.projectedIndex = projectedIndex;
  }
  return projectedIndex;
}

function firstParseableFastSortValue(values: Array<string | null | undefined>, relativeBase: number): string | null {
  for (const value of values) {
    if (value && parseDashboardSortDate(value, relativeBase) !== null) return value;
  }
  return null;
}

function postingSortValueForFastSort(role: DashboardInternship, relativeBase: number): string | null {
  // Publication order must not promote undated jobs using crawler timestamps.
  return firstParseableFastSortValue([role.postingDate], relativeBase);
}

function postingTimestampForFastSort(role: DashboardInternship, relativeBase: number): number | null {
  const value = postingSortValueForFastSort(role, relativeBase);
  return value === null ? null : parseDashboardSortDate(value, relativeBase);
}

function postingDayForFastSort(role: DashboardInternship, relativeBase: number): number | null {
  const timestamp = postingTimestampForFastSort(role, relativeBase);
  if (timestamp === null) return null;
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function seenTimestampForFastSort(role: DashboardInternship, relativeBase: number): number | null {
  const value = firstParseableFastSortValue([role.firstSeenAt, role.discoveredAt], relativeBase);
  return value === null ? null : parseDashboardSortDate(value, relativeBase);
}

function compareFastRelevance(left: FastRoleEntry, right: FastRoleEntry): number {
  return right.role.relevanceScore - left.role.relevanceScore
    || left.role.company.localeCompare(right.role.company)
    || left.role.title.localeCompare(right.role.title);
}

function compareFastPosted(left: FastRoleEntry, right: FastRoleEntry, relativeBase: number): number {
  const leftPostingDay = postingDayForFastSort(left.role, relativeBase);
  const rightPostingDay = postingDayForFastSort(right.role, relativeBase);
  if (leftPostingDay === null && rightPostingDay !== null) return 1;
  if (leftPostingDay !== null && rightPostingDay === null) return -1;
  if (leftPostingDay !== null && rightPostingDay !== null && rightPostingDay !== leftPostingDay) {
    return rightPostingDay - leftPostingDay;
  }
  const leftTimestamp = postingTimestampForFastSort(left.role, relativeBase);
  const rightTimestamp = postingTimestampForFastSort(right.role, relativeBase);
  if (leftTimestamp !== null && rightTimestamp !== null && rightTimestamp !== leftTimestamp) {
    return rightTimestamp - leftTimestamp;
  }
  // Date-only postings share midnight. Use discovery time as a stable
  // recency tie-break so a newly found role reaches the head of that day's
  // queue immediately.
  const leftSeen = seenTimestampForFastSort(left.role, relativeBase);
  const rightSeen = seenTimestampForFastSort(right.role, relativeBase);
  if (leftSeen === null && rightSeen !== null) return 1;
  if (leftSeen !== null && rightSeen === null) return -1;
  if (leftSeen !== null && rightSeen !== null && rightSeen !== leftSeen) return rightSeen - leftSeen;
  return compareFastRelevance(left, right);
}

function compareFastDefault(left: FastRoleEntry, right: FastRoleEntry, query: FastRolesQuery): number {
  if (query.tab === "main") return compareFastPosted(left, right, query.relativeBase);
  const newRank = Number(right.isNew) - Number(left.isNew);
  if (newRank) return newRank;
  return left.isNew && right.isNew ? compareFastPosted(left, right, query.relativeBase) : compareFastRelevance(left, right);
}

function compareFastEntries(left: FastRoleEntry, right: FastRoleEntry, query: FastRolesQuery): number {
  if (query.sort === "company") return left.role.company.localeCompare(right.role.company);
  if (query.sort === "posted") return compareFastPosted(left, right, query.relativeBase);
  if (query.sort === "season") return compareByDashboardSeason(left.role, right.role);
  if (query.sort === "recent" || query.sort === "last-seen") {
    const leftValue = query.sort === "recent" ? seenTimestampForFastSort(left.role, query.relativeBase)
      : parseDashboardSortDate(left.role.lastSeenAt ?? left.role.lastVerifiedAt, query.relativeBase);
    const rightValue = query.sort === "recent" ? seenTimestampForFastSort(right.role, query.relativeBase)
      : parseDashboardSortDate(right.role.lastSeenAt ?? right.role.lastVerifiedAt, query.relativeBase);
    if (leftValue === null && rightValue !== null) return 1;
    if (leftValue !== null && rightValue === null) return -1;
    if (leftValue !== null && rightValue !== null && rightValue !== leftValue) return rightValue - leftValue;
    return compareFastRelevance(left, right);
  }
  return compareFastDefault(left, right, query);
}

function parseFastSeasonFilters(requestUrl: URL): DashboardSeasonFilter[] {
  const rawValues = [
    ...requestUrl.searchParams.getAll("season"),
    ...requestUrl.searchParams.getAll("seasons"),
  ];
  const normalized = [...new Set(rawValues
    .flatMap((value) => value.split(","))
    .map((value) => value.trim().toLocaleLowerCase())
    .filter(Boolean))];
  const invalid = normalized.find((value) => (
    value !== "all" && !DASHBOARD_SEASON_FILTERS.includes(value as DashboardSeasonFilter)
  ));
  if (invalid) throw new DashboardValidationError("season must be winter, spring, summer, fall, unknown, or all");
  if (normalized.includes("all")) return [];
  return DASHBOARD_SEASON_FILTERS.filter((season) => normalized.includes(season));
}

function parseFastQuery(requestUrl: URL): FastRolesQuery {
  const read = (name: string, fallback: string): string => requestUrl.searchParams.get(name)?.trim() || fallback;
  const view = read("view", "all") as FastExperienceView;
  if (view !== "all" && view !== "matches") throw new DashboardValidationError("view must be all or matches");
  const tabValue = read("tab", "canada");
  if (!ROLE_TABS.includes(tabValue as RoleTab)) throw new DashboardValidationError(`tab must be one of ${ROLE_TABS.join(", ")}`);
  const status = read("status", "open") as FastStatusFilter;
  if (!["open", "closed", "new", "updated", "all"].includes(status)) {
    throw new DashboardValidationError("status must be open, closed, new, updated, or all");
  }
  const requestedSort = read("sort", "recent") as FastSort;
  const sort: FastSort = "recent";
  if (!["relevance", "posted", "season", "recent", "last-seen", "company"].includes(requestedSort)) {
    throw new DashboardValidationError("sort must be relevance, posted, season, recent, last-seen, or company");
  }
  const integerParam = (name: string, fallback: number, maximum: number, minimum = 0): number => {
    const raw = requestUrl.searchParams.get(name);
    if (raw === null || raw.trim() === "") return fallback;
    if (!/^\d+$/.test(raw.trim())) throw new DashboardValidationError(`${name} must be a non-negative integer`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new DashboardValidationError(`${name} is out of range`);
    return value;
  };
  const search = (requestUrl.searchParams.get("q") ?? requestUrl.searchParams.get("search") ?? "").trim().toLocaleLowerCase();
  if (search.length > 200) throw new DashboardValidationError("search is too long");
  const categoryValue = requestUrl.searchParams.get("category")?.trim() ?? "";
  const workModeValue = requestUrl.searchParams.get("workMode")?.trim().toLocaleLowerCase() ?? "";
  if (workModeValue && workModeValue !== "all" && !["onsite", "hybrid", "remote"].includes(workModeValue)) {
    throw new DashboardValidationError("workMode must be onsite, hybrid, remote, or all");
  }
  const locationValue = requestUrl.searchParams.get("location")?.trim().toLocaleLowerCase() ?? "";
  if (locationValue.length > 200) throw new DashboardValidationError("location is too long");
  const seasons = parseFastSeasonFilters(requestUrl);
  return {
    view,
    tab: tabValue as RoleTab,
    status,
    category: categoryValue && categoryValue !== "all" ? categoryValue : null,
    workMode: workModeValue && workModeValue !== "all" ? workModeValue as Internship["remoteStatus"] : null,
    seasons,
    location: locationValue && locationValue !== "all" ? locationValue : null,
    search,
    sort,
    limit: integerParam("limit", 8, tabValue === "canada" ? 5_000 : 100, 1),
    offset: integerParam("offset", 0, 5_000_000),
    relativeBase: Date.now(),
  };
}

function fastStatusMatches(entry: FastRoleEntry, status: FastStatusFilter): boolean {
  if (status === "open") return entry.role.availabilityStatus === "open";
  if (status === "closed") return entry.role.availabilityStatus === "closed";
  if (status === "new") return entry.isNew && entry.role.availabilityStatus === "open";
  // The legacy dashboard's Updated tab is the set of currently available,
  // non-new roles whose latest lifecycle state is UPDATED.  A role can retain
  // an UPDATED lifecycle marker while still being NEW in the 16-hour banner
  // window (or while having closed since that run), so lifecycle alone is not a
  // sufficient filter.
  if (status === "updated") {
    return !entry.isNew
      && entry.role.availabilityStatus === "open"
      && entry.role.lifecycleStatus === "UPDATED";
  }
  return true;
}

function fastFilterCacheKey(index: FastDashboardIndex, query: FastRolesQuery): string {
  return [
    index.scope,
    index.versionMetadata.contentKey,
    dashboardEdition,
    query.view,
    query.tab,
    query.status,
    query.category ?? "",
    query.workMode ?? "",
    query.seasons.join(","),
    query.location ?? "",
    query.search,
    query.sort,
    dashboardLocalDayKey(query.relativeBase),
    String(newRoleBannerCacheKey(query.relativeBase)),
    dashboardPostingAgeKey(query.relativeBase),
  ].join("|");
}

function rememberFastFilteredPage(key: string, entries: FastRoleEntry[]): void {
  fastFilteredPageCache.delete(key);
  fastFilteredPageCache.set(key, entries);
  while (fastFilteredPageCache.size > FAST_FILTERED_PAGE_CACHE_MAX) {
    const oldestKey = fastFilteredPageCache.keys().next().value;
    if (oldestKey === undefined) break;
    fastFilteredPageCache.delete(oldestKey);
  }
}

function fastFilterAndPage(
  index: FastDashboardIndex,
  query: FastRolesQuery,
  preferences: InternshipPreferences | null = null,
): FastFilteredPage {
  const cacheKey = query.view === "all" ? fastFilterCacheKey(index, query) : null;
  if (cacheKey) {
    const cached = fastFilteredPageCache.get(cacheKey);
    if (cached) {
      rememberFastFilteredPage(cacheKey, cached);
      const page = cached.slice(query.offset, query.offset + query.limit);
      const nextOffset = query.offset + page.length < cached.length ? query.offset + page.length : null;
      return { items: page.map((entry) => entry.card), total: cached.length, hasMore: nextOffset !== null, nextOffset };
    }
  }

  const requestedLocation = query.location;
  const filtered = index.entries
    .filter((entry) => {
      fastRoleFilterEntryTestHook?.();
      return entry.tabs.has(query.tab);
    })
    .filter((entry) => fastStatusMatches(entry, query.status))
    .filter((entry) => query.category === null || entry.role.categories.includes(query.category as Internship["categories"][number]))
    .filter((entry) => query.workMode === null || entry.role.remoteStatus === query.workMode)
    .filter((entry) => query.seasons.length === 0 || query.seasons.some((season) => (
      season === "unknown" ? entry.card.seasons.length === 0 : entry.card.seasons.includes(season)
    )))
    .filter((entry) => {
      if (requestedLocation === null) return true;
      return entry.role.location.some((value) => value.toLocaleLowerCase().includes(requestedLocation));
    })
    .filter((entry) => !query.search || (dashboardEdition === "personal"
      ? entry.searchText
      : fastRolePublicSearchText(entry.role)).includes(query.search));

  if (query.view === "matches") {
    if (!preferences) throw new Error("Completed preferences are required for the matches view.");
    const matcher = compileMatcher(preferences);
    const evaluations = matcher.evaluateMany(filtered.map((entry) => entry.role));
    const evaluated = filtered.flatMap((entry, index) => {
      const match = evaluations[index];
      return match ? [{ entry, match }] : [];
    });
    const matching = evaluated
      .filter(({ match }) => match.matched)
      .toSorted((left, right) => {
        // Matching decides membership; every visible list uses discovery order.
        return compareFastEntries(left.entry, right.entry, query);
      });
    const page = matching.slice(query.offset, query.offset + query.limit);
    const nextOffset = query.offset + page.length < matching.length ? query.offset + page.length : null;
    return {
      items: page.map(({ entry, match }) => ({
        ...entry.card,
        matchScore: match.score,
        matchMatched: match.matched,
        matchStatus: match.status,
        matchScoreVersion: match.version,
        matchExplanation: match.explanation,
        matchReasons: match.reasons,
        matchUnknownCount: match.unknown.length,
        eligibility: match.eligibility,
        eligibilityStatus: match.eligibility.status,
        eligibilityVersion: match.eligibility.version,
        eligibilityReasons: match.eligibility.criterionResults.map(({ reason }) => reason),
        eligibilityUnknown: match.unknown,
      })),
      total: matching.length,
      hasMore: nextOffset !== null,
      nextOffset,
      matchingDiagnostics: {
        evaluated: matcher.diagnostics.evaluated,
        // Match evaluations retain positive preference-fit signals for
        // uncertain-term roles, which the Matches view can still surface.
        userMatched: matching.length,
        userFiltered: matcher.diagnostics.evaluated - matching.length,
        hardExcluded: evaluated.filter(({ match }) => match.status === "excluded").length,
        insufficientFit: evaluated.filter(({ match }) => match.status === "insufficient_fit").length,
        uncertain: evaluated.filter(({ match }) => match.status === "recommended_with_uncertainty").length,
      },
    };
  }

  const matching = filtered.toSorted((left, right) => compareFastEntries(left, right, query));
  const publicCacheKey = cacheKey ?? fastFilterCacheKey(index, query);
  rememberFastFilteredPage(publicCacheKey, matching);
  const page = matching.slice(query.offset, query.offset + query.limit);
  const nextOffset = query.offset + page.length < matching.length ? query.offset + page.length : null;
  return {
    items: page.map((entry) => entry.card),
    total: matching.length,
    hasMore: nextOffset !== null,
    nextOffset,
  };
}

function prewarmFastTabPages(index: FastDashboardIndex, relativeBase = Date.now()): void {
  // Internship is typically the largest tab; warm it first so a later switch
  // is a slice instead of a full filter+sort of thousands of intern roles.
  const tabOrder: RoleTab[] = index.scope === "canada" ? ["canada"]
    : ["internship", ...ROLE_TABS.filter((tab) => tab !== "internship")];
  for (const tab of tabOrder) {
    fastFilterAndPage(index, {
      view: "all",
      tab,
      status: "open",
      category: null,
      workMode: null,
      seasons: [],
      location: null,
      search: "",
      sort: "recent",
      limit: 1,
      offset: 0,
      relativeBase,
    });
  }
  // The initial dashboard view defaults to Canada plus the broad internship
  // season choices. Warm the exact first-page filter so opening the feed is a
  // cache lookup even when those defaults differ from the unfiltered tab set.
  fastFilterAndPage(index, {
    view: "all",
    tab: "canada",
    status: "open",
    category: null,
    workMode: null,
    seasons: ["summer", "unknown"],
    location: null,
    search: "",
    sort: "recent",
    limit: 1,
    offset: 0,
    relativeBase,
  });
}

const FAST_DASHBOARD_INDEX_BATCH_SIZE = 40;

async function buildFastDashboardIndexBase(
  database: DatabaseSync,
  databasePath: string,
  versionMetadata: FastVersionMetadata,
  board: GrindJobBoardSnapshot,
  verification: VerificationSnapshot,
  latestRun: RunRow | null,
  runs: RunRow[],
  relativeBase: number,
): Promise<FastDashboardIndexBase> {
  const buildStarted = dashboardPerfStart();
  // Let the request path return the prior coherent catalog before any setup
  // query or object construction for a potentially large background refresh.
  const initialYieldStarted = dashboardPerfStart();
  await new Promise<void>((resolve) => setImmediate(resolve));
  dashboardPerfLog("roles.build.initialYield", initialYieldStarted);
  const setupStarted = dashboardPerfStart();
  const latestCompletedStarted = dashboardPerfStart();
  const latestCompletedRun = readLatestCompletedRun(database);
  dashboardPerfLog("roles.build.latestCompletedRun", latestCompletedStarted);
  const verifiedLinkedInUrls = verification.urls;

  const actionsStarted = dashboardPerfStart();
  const actionProjection = await readFastDashboardActionProjection(database, databasePath, versionMetadata);
  const listingActionRows = actionProjection.actionRows;
  const actionMatcher = actionProjection.actionMatcher;
  dashboardPerfLog("roles.build.actionContext", actionsStarted, { actionRows: listingActionRows.length });
  const catalogCacheKey = `${databasePath}:${currentCatalogScope()}:${versionMetadata.catalogKey}`;
  let catalog = fastDashboardCatalogCache.get(catalogCacheKey);
  if (!catalog) {
    let pendingCatalog = fastDashboardCatalogInflight.get(catalogCacheKey);
    if (!pendingCatalog) {
      pendingCatalog = (async (): Promise<FastDashboardCatalog> => {
        const jobrightStarted = dashboardPerfStart();
        const jobrightDestinations = readJobrightDestinationMap(database);
        dashboardPerfLog("roles.build.jobrightDestinations", jobrightStarted, { count: jobrightDestinations.size });
        const storedCandidates: FastStoredRoleCandidate[] = [];
        const candidateCacheKey = `${databasePath}:${versionMetadata.candidateKey}:${sha256(JSON.stringify([...jobrightDestinations]))}`;
        let candidateCache = fastRoleCandidateCaches.get(candidateCacheKey);
        if (!candidateCache) {
          candidateCache = { rows: new RevisionedProjectionCache(75_000), identityCache: new ListingIdentityCache() };
          fastRoleCandidateCaches.set(candidateCacheKey, candidateCache);
          while (fastRoleCandidateCaches.size > 2) {
            const oldest = fastRoleCandidateCaches.keys().next().value;
            if (oldest !== undefined) fastRoleCandidateCaches.delete(oldest);
          }
        }
        // Old rows cannot display a NEW banner. Avoid a history-index lookup
        // for each of them when scanning a large catalog on a cold start.
        const canadaRows = currentCatalogScope() === "canada" ? canadaCatalogRowIds(database) : null;
        const selectFirstBatch = database.prepare(`
          SELECT rowid AS row_cursor, id, company, title,
                 CASE WHEN first_seen_at >= @newCutoff THEN EXISTS (
                   SELECT 1 FROM run_internships ri
                   WHERE ri.internship_id = internships.id AND ri.lifecycle_status = 'NEW'
                 ) ELSE 0 END AS has_new_evidence,
                 payload_json, lifecycle_status, availability_status, first_seen_at,
                 last_seen_at, last_verified_at, status_run_id, miss_count
          FROM internships ORDER BY rowid LIMIT @limit
        `);
        const selectNextBatch = database.prepare(`
          SELECT rowid AS row_cursor, id, company, title,
                 CASE WHEN first_seen_at >= @newCutoff THEN EXISTS (
                   SELECT 1 FROM run_internships ri
                   WHERE ri.internship_id = internships.id AND ri.lifecycle_status = 'NEW'
                 ) ELSE 0 END AS has_new_evidence,
                 payload_json, lifecycle_status, availability_status, first_seen_at,
                 last_seen_at, last_verified_at, status_run_id, miss_count
          FROM internships WHERE rowid > @after ORDER BY rowid LIMIT @limit
        `);
        const selectCanadaBatch = canadaRows ? database.prepare(`
          SELECT rowid AS row_cursor, id, company, title,
                 CASE WHEN first_seen_at >= @newCutoff THEN EXISTS (
                   SELECT 1 FROM run_internships ri
                   WHERE ri.internship_id = internships.id AND ri.lifecycle_status = 'NEW'
                 ) ELSE 0 END AS has_new_evidence,
                 payload_json, lifecycle_status, availability_status, first_seen_at,
                 last_seen_at, last_verified_at, status_run_id, miss_count
          FROM internships WHERE rowid IN (SELECT value FROM json_each(@rowids)) ORDER BY rowid
        `) : null;
        dashboardPerfLog("roles.build.setup", setupStarted);
        const batchesStarted = dashboardPerfStart();
        let batchCount = 0;
        let totalRowsRead = 0;
        let maxBatchQueryMs = 0;
        let maxBatchProcessMs = 0;
        // Reading in storage order avoids random table-page reads for every
        // hashed ID. The final comparator retains the prior ID order for ties.
        let cursor: number | null = null;
        const newCutoff = newRoleBannerCutoffIso(relativeBase);
        while (true) {
          const batchQueryStarted = dashboardPerfStart();
          const rows = (selectCanadaBatch && canadaRows
            ? selectCanadaBatch.all({ newCutoff, rowids: JSON.stringify(canadaRows.slice(totalRowsRead, totalRowsRead + FAST_DASHBOARD_INDEX_BATCH_SIZE)) })
            : cursor === null
            ? selectFirstBatch.all({ limit: FAST_DASHBOARD_INDEX_BATCH_SIZE, newCutoff })
            : selectNextBatch.all({ after: cursor, limit: FAST_DASHBOARD_INDEX_BATCH_SIZE, newCutoff })) as unknown as Array<FastInternshipRow & { row_cursor: number }>;
          maxBatchQueryMs = Math.max(maxBatchQueryMs, performance.now() - batchQueryStarted);
          if (rows.length === 0) break;
          const batchProcessStarted = dashboardPerfStart();
          for (const row of rows) {
            const { payload_json: payloadJson, ...rowMetadata } = row;
            // Hash the actual bytes rather than trusting content_hash: legacy
            // writers and direct payload edits do not always update that field.
            const rowRevision = `${sha256(payloadJson)}:${JSON.stringify(rowMetadata)}`;
            const cachedCandidate = candidateCache.rows.resolve(row.id, rowRevision, () => {
              try {
                const payload = InternshipSchema.parse(JSON.parse(payloadJson));
                const candidate: DashboardInternship = {
                  ...payload,
                  sources: visibleProvenanceSources(payload.sources),
                  lifecycleStatus: row.lifecycle_status,
                  availabilityStatus: row.availability_status,
                  firstSeenAt: row.first_seen_at,
                  lastSeenAt: row.last_seen_at,
                  statusRunId: row.status_run_id,
                  missCount: row.miss_count,
                };
                const resolved = dashboardRoleWithOriginalLinks(candidate, jobrightDestinations);
                if (resolved && dashboardRolePassesHardFilters(
                  resolved,
                  false,
                  verifiedLinkedInUrls,
                  true,
                  true,
                )) {
                  return {
                    entry: createFastRoleEntry(
                      resolved,
                      asFiniteNumber(row.has_new_evidence) === 1,
                      relativeBase,
                    ),
                    availabilityStatus: row.availability_status,
                    relevanceScore: payload.relevanceScore,
                    company: row.company,
                    title: row.title,
                    companySortKey: sqliteNoCaseKey(row.company),
                    titleSortKey: sqliteNoCaseKey(row.title),
                    idSortKey: Buffer.from(row.id, "utf8"),
                  };
                }
              } catch {
                // A malformed legacy row is not a user-facing listing.
              }
              return null;
            });
            // Verification artifacts can change during every crawl. Recheck
            // that narrow gate without invalidating all parsed role payloads.
            if (cachedCandidate && (cachedCandidate.availabilityStatus === "closed"
              || hasVerifiedLinkedInDestinations(cachedCandidate.entry.role, verifiedLinkedInUrls))) {
              storedCandidates.push(cachedCandidate);
            }
          }
          maxBatchProcessMs = Math.max(maxBatchProcessMs, performance.now() - batchProcessStarted);
          batchCount += 1;
          totalRowsRead += rows.length;
          cursor = rows[rows.length - 1]?.row_cursor ?? cursor;
          const finished = rows.length < FAST_DASHBOARD_INDEX_BATCH_SIZE;
          await yieldFastDashboardBuildBatch(rows.length);
          if (finished) break;
        }
        dashboardPerfLog("roles.build.batches", batchesStarted, {
          batches: batchCount,
          rows: totalRowsRead,
          accepted: storedCandidates.length,
          maxQueryMs: +maxBatchQueryMs.toFixed(1),
          maxProcessMs: +maxBatchProcessMs.toFixed(1),
        });
        const sortStarted = dashboardPerfStart();
        const visibleStoredInternships = storedCandidates
          .toSorted(compareFastStoredRoleCandidates)
          .map((candidate) => candidate.entry);
        dashboardPerfLog("roles.build.finalize.sort", sortStarted, { entries: visibleStoredInternships.length });
        const boardStarted = dashboardPerfStart();
        const boardEntries: FastRoleEntry[] = [];
        const boardVerifiedAt = board.lastSuccessfulSyncAt ?? new Date().toISOString();
        let maxBoardSliceMs = 0;
        for (let offset = 0; offset < board.jobs.length; offset += FAST_DASHBOARD_INDEX_BATCH_SIZE) {
          const boardSliceStarted = dashboardPerfStart();
          for (const job of board.jobs.slice(offset, offset + FAST_DASHBOARD_INDEX_BATCH_SIZE)) {
            const role = toLiveBoardInternship(job, latestCompletedRun, boardVerifiedAt);
            if (currentCatalogScope() === "canada" && (role.availabilityStatus !== "open" || !isCanadaRole(role))) continue;
            if (dashboardRolePassesHardFilters(
              role,
              false,
              verifiedLinkedInUrls,
              true,
            )) boardEntries.push(createFastRoleEntry(role, true, relativeBase));
          }
          maxBoardSliceMs = Math.max(maxBoardSliceMs, performance.now() - boardSliceStarted);
          if (offset + FAST_DASHBOARD_INDEX_BATCH_SIZE < board.jobs.length) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
        dashboardPerfLog("roles.build.finalize.board", boardStarted, {
          jobs: board.jobs.length,
          entries: boardEntries.length,
          maxSliceMs: +maxBoardSliceMs.toFixed(1),
        });
        return { storedEntries: visibleStoredInternships, boardEntries, identityCache: candidateCache.identityCache };
      })();
      fastDashboardCatalogInflight.set(catalogCacheKey, pendingCatalog);
    }
    try {
      // Anonymous warmup and account reads share the same immutable source
      // catalog. Their decisions and visibility are applied separately below.
      catalog = await pendingCatalog;
    } finally {
      if (fastDashboardCatalogInflight.get(catalogCacheKey) === pendingCatalog) {
        fastDashboardCatalogInflight.delete(catalogCacheKey);
      }
    }
  } else {
    dashboardPerfLog("roles.build.catalogCacheHit", setupStarted);
  }
  const finalizeStarted = dashboardPerfStart();
  const isVisible = (entry: FastRoleEntry): boolean => !actionMatcher.matches(entry.role, entry.actionIdentities, entry.key);
  const visibleStoredInternships = catalog.storedEntries.filter(isVisible);
  const boardEntries = catalog.boardEntries.filter(isVisible);
  const countsStarted = dashboardPerfStart();
  const closedCount = readClosedCount(database);
  const hiddenCount = readHiddenCount(database);
  const appliedRoleCount = listingActionRows.filter((row) => row.action === "applied").length;
  dashboardPerfLog("roles.build.finalize.counts", countsStarted);
  const sourceStateStarted = dashboardPerfStart();
  const sourceState = liveSourceState(database, latestRun, latestCompletedRun);
  dashboardPerfLog("roles.build.finalize.sourceState", sourceStateStarted);
  const baseIndex: FastDashboardIndexBase = {
    scope: currentCatalogScope(),
    catalog,
    versionMetadata,
    generatedAt: new Date().toISOString(),
    storedEntries: visibleStoredInternships,
    boardEntries,
    closedCount,
    hiddenCount,
    latestRun,
    latestCompletedRun,
    runs,
    appliedRoleCount,
    ...sourceState,
  };
  dashboardPerfLog("roles.build.finalize", finalizeStarted, { entries: visibleStoredInternships.length });
  dashboardPerfLog("roles.build.total", buildStarted, { entries: catalog.storedEntries.length });
  return baseIndex;
}

function canPublishFastCrawlSnapshot(
  built: FastVersionMetadata,
  latest: FastVersionMetadata,
  options: FastDashboardIndexReadOptions,
): boolean {
  return (options.allowStaleDuringCatalogRefresh === true || options.allowCrawlSnapshotPublication === true)
    && built.usesDashboardRevisionCounters
    && latest.staleSafetyKey === built.staleSafetyKey;
}

function canadaFeedSnapshotRevision(metadata: FastVersionMetadata, relativeBase: number): string {
  return [dashboardEdition, metadata.databaseFileIdentity, metadata.contentKey,
    metadata.staleSafetyKey, fastTimedProjectionBucket(relativeBase)].join(":");
}

// Unit callers can explicitly enable persistence; normal requests use it in the server.
function persistentCanadaFeedEnabled(): boolean {
  return currentCatalogScope() === "canada" && (isDashboardEntrypoint || process.env.DASHBOARD_PERSIST_INDEX === "1");
}

async function readFastDashboardIndexAttempt(
  databasePath: string,
  options: FastDashboardIndexReadOptions = {},
): Promise<FastDashboardIndex> {
  const attemptStarted = dashboardPerfStart();
  if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
  const relativeBase = options.relativeBase ?? Date.now();
  if (options.startBackgroundBoardRefresh !== false) startBackgroundGrindRefresh();
  const verification = await readVerificationSnapshot(options.verification);
  const board = grindJobBoardClient.getCachedSnapshot();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  let databaseOwnedByBuild = false;
  try {
    const versionMetadata = readFastVersionMetadata(database, board, verification, databasePath, relativeBase);
    consumeFastSnapshotReadTestHook();
    const runs = readDashboardRuns(database);
    const latestRun = asRun(runs[0]);
    const cacheKey = `${databasePath}:${currentCatalogScope()}:${versionMetadata.contentKey}`;
    if (persistentCanadaFeedEnabled() && fastDashboardIndexCache.current?.key !== cacheKey) {
      const saved = await readFeedSnapshot<FastDashboardIndex>(databasePath, accountActionCacheKey(),
        canadaFeedSnapshotRevision(versionMetadata, relativeBase));
      if (saved?.scope === "canada" && Array.isArray(saved.entries)
        && saved.versionMetadata.contentKey === versionMetadata.contentKey
        && fastDatabaseRevisionIsCurrent(databasePath, versionMetadata.databaseDataVersion, database)) {
        const confirmed = readFastVersionMetadata(database, grindJobBoardClient.getCachedSnapshot(), verification, databasePath, relativeBase);
        if (confirmed.contentKey !== versionMetadata.contentKey
          || verificationRevision(verification.path) !== verification.revision) throw new FastSnapshotChangedError();
        const current = { ...saved, versionMetadata: confirmed, latestRun, runs,
          ...liveSourceState(database, latestRun, saved.latestCompletedRun) };
        if (!fastDatabaseRevisionIsCurrent(databasePath, versionMetadata.databaseDataVersion, database)) {
          throw new FastSnapshotChangedError();
        }
        dashboardPerfLog("roles.index.diskHit", attemptStarted);
        return current;
      }
    }

    if (fastDashboardIndexCache.current?.key === cacheKey) {
      if (!fastDatabaseRevisionIsCurrent(databasePath, versionMetadata.databaseDataVersion, database)) {
        throw new FastSnapshotChangedError();
      }
      const index = projectTimedFastDashboardIndex(cacheKey, fastDashboardIndexCache.current.base, versionMetadata, relativeBase);
      const currentIndex = {
        ...index,
        latestRun,
        runs,
        ...liveSourceState(database, latestRun, index.latestCompletedRun),
      };
      if (!fastDatabaseRevisionIsCurrent(databasePath, versionMetadata.databaseDataVersion, database)) {
        throw new FastSnapshotChangedError();
      }
      if (fastFilteredPageCache.size === 0) queueMicrotask(() => prewarmFastTabPages(index, relativeBase));
      dashboardPerfLog("roles.index.cacheHit", attemptStarted);
      return currentIndex;
    }
    const staleIndex = canServeStaleFastDashboardIndex(versionMetadata, relativeBase, options);
    const activeBuild = fastDashboardIndexInflight.get(`${databasePath}:${accountActionCacheKey()}:${currentCatalogScope()}`);
    if (activeBuild) {
      if (staleIndex) {
        dashboardPerfLog("roles.index.staleInflightReturn", attemptStarted);
        return staleIndex;
      }
      const baseIndex = await activeBuild.promise;
      const latestVerification = await readVerificationSnapshot(options.verification);
      const latestBoard = grindJobBoardClient.getCachedSnapshot();
      const latestMetadata = readFastVersionMetadata(database, latestBoard, latestVerification, databasePath, relativeBase);
      if (latestMetadata.contentKey !== baseIndex.versionMetadata.contentKey) {
        // Requests joining a cold build may observe more crawl commits while
        // they wait. Keep the completed coherent snapshot under its own
        // revision, using the same action/file/verification safety boundary
        // as the builder, instead of starting another full catalog build.
        if (!canPublishFastCrawlSnapshot(baseIndex.versionMetadata, latestMetadata, options)
          || !fastDatabaseRevisionIsCurrent(databasePath, latestMetadata.databaseDataVersion, database)) {
          throw new FastSnapshotChangedError();
        }
        return projectTimedFastDashboardIndex(activeBuild.key, baseIndex, {
          ...baseIndex.versionMetadata,
          isStaleProjection: true,
        }, relativeBase);
      }
      const latestRuns = readDashboardRuns(database);
      const latestRunSnapshot = asRun(latestRuns[0]);
      const index = projectTimedFastDashboardIndex(activeBuild.key, baseIndex, latestMetadata, relativeBase);
      const currentIndex = {
        ...index,
        latestRun: latestRunSnapshot,
        runs: latestRuns,
        ...liveSourceState(database, latestRunSnapshot, index.latestCompletedRun),
      };
      if (fastDatabaseFileIdentity(databasePath) !== latestMetadata.databaseFileIdentity
        || !fastDatabaseRevisionIsCurrent(databasePath, latestMetadata.databaseDataVersion, database)) {
        throw new FastSnapshotChangedError();
      }
      return currentIndex;
    }

    fastDashboardIndexBuildTestHook?.();
    const cacheGeneration = fastDashboardCacheGeneration;
    // A stale response transfers this request's DB handle to the async builder;
    // its tracked promise closes the handle after final validation and handoff.
    databaseOwnedByBuild = staleIndex !== null;
    const buildPromise = (async (): Promise<FastDashboardIndexBase> => {
      let transactionStarted = false;
      let baseIndex: FastDashboardIndexBase;
      try {
        // A WAL read snapshot keeps batches coherent while ready listings are
        // committed continuously. Readers do not block the crawler's writer.
        database.exec("BEGIN");
        transactionStarted = true;
        readDashboardRuns(database, 1); // Establish the SQLite snapshot before the first yield.
        if (!fastDatabaseRevisionIsCurrent(databasePath, versionMetadata.databaseDataVersion, database)) {
          throw new FastSnapshotChangedError();
        }
        baseIndex = await buildFastDashboardIndexBase(
          database,
          databasePath,
          versionMetadata,
          board,
          verification,
          latestRun,
          runs,
          relativeBase,
        );
        if (transactionStarted) {
          database.exec("COMMIT");
          transactionStarted = false;
        }
      } catch (error) {
        if (transactionStarted) {
          try {
            database.exec("ROLLBACK");
          } catch {
            // Preserve the original build error.
          }
        }
        throw error;
      }
      const latestVerification = await readVerificationSnapshot(options.verification);
      const latestBoard = grindJobBoardClient.getCachedSnapshot();
      const latestMetadata = readFastVersionMetadata(database, latestBoard, latestVerification, databasePath, relativeBase);
      const catalogChanged = latestMetadata.contentKey !== versionMetadata.contentKey;
      const snapshotPublicationAllowed = canPublishFastCrawlSnapshot(versionMetadata, latestMetadata, options);
      let canPublishCrawlSnapshot = catalogChanged && snapshotPublicationAllowed;
      if ((catalogChanged && !canPublishCrawlSnapshot)
        || latestMetadata.databaseFileIdentity !== versionMetadata.databaseFileIdentity
        || (!versionMetadata.usesDashboardRevisionCounters
          && (versionMetadata.databaseDataVersion === null
            || latestMetadata.databaseDataVersion !== versionMetadata.databaseDataVersion))) {
        throw new FastSnapshotChangedError();
      }
      const latestRuns = readDashboardRuns(database);
      const latestRunSnapshot = asRun(latestRuns[0]);
      const liveState = liveSourceState(database, latestRunSnapshot, baseIndex.latestCompletedRun);
      fastIndexAfterHydrationTestHook?.();
      // Revalidate after all dynamic rows are hydrated. An external writer can
      // commit while source health is assembled, so install only the complete
      // candidate observed before this final stamp.
      if (!fastDatabaseRevisionIsCurrent(databasePath, latestMetadata.databaseDataVersion, database)) {
        // A late crawl/heartbeat commit must not discard an entire completed
        // cold build. Publish its original coherent version; the route's
        // final stale-safety check still rejects changed account decisions.
        if (!snapshotPublicationAllowed) throw new FastSnapshotChangedError();
        canPublishCrawlSnapshot = true;
      }
      if (cacheGeneration !== fastDashboardCacheGeneration) throw new FastSnapshotChangedError();
      // Keep a progressing crawl's catalog paired with its own revision. The
      // next poll can advance it again; continuous writes must not discard
      // every completed build and leave users on the pre-crawl catalog.
      const readyBase: FastDashboardIndexBase = canPublishCrawlSnapshot
        ? { ...baseIndex, versionMetadata: { ...versionMetadata, isStaleProjection: true } }
        : {
          ...baseIndex,
          versionMetadata: latestMetadata,
          latestRun: latestRunSnapshot,
          runs: latestRuns,
          ...liveState,
        };
      const catalogCacheKey = `${databasePath}:${currentCatalogScope()}:${versionMetadata.catalogKey}`;
      fastDashboardCatalogCache.set(catalogCacheKey, baseIndex.catalog);
      while (fastDashboardCatalogCache.size > 2) {
        const oldestKey = fastDashboardCatalogCache.keys().next().value;
        if (oldestKey !== undefined) fastDashboardCatalogCache.delete(oldestKey);
      }
      fastFilteredPageCache.clear();
      fastDashboardIndexCache.current = {
        key: cacheKey,
        base: readyBase,
        projectionKey: null,
        projectedIndex: null,
      };
      const ready = projectTimedFastDashboardIndex(cacheKey, readyBase, readyBase.versionMetadata, relativeBase);
      if (persistentCanadaFeedEnabled()) {
        // Save under the snapshot's own revision, even if a crawl advanced while
        // building. Disk readers require an exact match before using it.
        void writeFeedSnapshot(databasePath, accountActionCacheKey(),
          canadaFeedSnapshotRevision(ready.versionMetadata, relativeBase), ready);
      }
      return readyBase;
    })();
    const trackedBuild = buildPromise.finally(() => {
      if (fastDashboardIndexInflight.get(`${databasePath}:${accountActionCacheKey()}:${currentCatalogScope()}`)?.promise === trackedBuild) {
        fastDashboardIndexInflight.delete(`${databasePath}:${accountActionCacheKey()}:${currentCatalogScope()}`);
      }
      if (databaseOwnedByBuild) database.close();
    });
    fastDashboardIndexInflight.set(`${databasePath}:${accountActionCacheKey()}:${currentCatalogScope()}`, { key: cacheKey, promise: trackedBuild });
    if (staleIndex) {
      // Attach a handler now because this build can outlive its initiating HTTP
      // request. A later read will retry against the newest durable revision.
      void trackedBuild.catch((error: unknown) => {
        if (!(error instanceof FastSnapshotChangedError)) {
          console.error(`[DASHBOARD INDEX REFRESH FAILED] ${error instanceof Error ? error.message : String(error)}`);
        }
      });
      dashboardPerfLog("roles.index.staleReturn", attemptStarted);
      return staleIndex;
    }
    const baseIndex = await trackedBuild;
    const index = projectTimedFastDashboardIndex(cacheKey, baseIndex, baseIndex.versionMetadata, relativeBase);
    queueMicrotask(() => prewarmFastTabPages(index, relativeBase));
    dashboardPerfLog("roles.index.freshReturn", attemptStarted);
    return index;
  } finally {
    if (!databaseOwnedByBuild) database.close();
  }
}

const FAST_SNAPSHOT_MAX_RETRIES = 3;

async function cachedFastDashboardIndexForDatabase(
  databasePath: string,
  options: FastDashboardIndexReadOptions,
): Promise<FastDashboardIndex | null> {
  const cached = fastDashboardIndexCache.current;
  if (!cached || !cached.projectedIndex || !cached.key.startsWith(`${databasePath}:`)) return null;
  if (options.allowStaleDuringCatalogRefresh !== true) return null;
  const relativeBase = options.relativeBase ?? Date.now();
  const verification = await readVerificationSnapshot(options.verification);
  const board = grindJobBoardClient.getCachedSnapshot();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const versionMetadata = readFastVersionMetadata(database, board, verification, databasePath, relativeBase);
    if (cached.base.versionMetadata.staleSafetyKey !== versionMetadata.staleSafetyKey) return null;
    // Exhausted snapshot retries may reuse only a same-file, action-safe old
    // representation. The helper reprojects time-dependent fields and keeps
    // its validator tied to that cached catalog revision.
    return canServeStaleFastDashboardIndex(versionMetadata, relativeBase, options);
  } catch {
    return null;
  } finally {
    database.close();
  }
}

async function readFastDashboardIndex(
  databasePath: string,
  retryCount = 0,
  options: FastDashboardIndexReadOptions = {},
): Promise<FastDashboardIndex> {
  const stableOptions = options.relativeBase === undefined
    ? { ...options, relativeBase: Date.now() }
    : options;
  try {
    return await readFastDashboardIndexAttempt(databasePath, stableOptions);
  } catch (error) {
    if (error instanceof FastSnapshotChangedError) {
      dashboardPerfLog("roles.index.snapshotChanged", dashboardPerfStart(), {
        attempt: retryCount + 1,
        stack: error.stack,
      });
    }
    if (error instanceof FastSnapshotChangedError && retryCount < FAST_SNAPSHOT_MAX_RETRIES - 1) {
      return readFastDashboardIndex(databasePath, retryCount + 1, stableOptions);
    }
    if (error instanceof FastSnapshotChangedError) {
      // A crawl can commit often enough that three coherent read attempts all
      // lose the revision race. Reuse the prior view only when the current
      // action/identity, verifier, board, and database safety key still match.
      const cached = await cachedFastDashboardIndexForDatabase(databasePath, stableOptions);
      if (cached) return cached;
    }
    throw error;
  }
}

const FAST_DASHBOARD_PREWARM_TIMEOUT_MS = 15_000;

async function prewarmFastDashboardIndex(databasePath: string, logLabel = "PREWARM"): Promise<boolean> {
  if (isDashboardEntrypoint && currentCatalogScope() !== "canada") {
    return catalogScope.run("canada", () => prewarmFastDashboardIndex(databasePath, logLabel));
  }
  if (accountActionUserId() === undefined) {
    // Warm the configured local owner's projection before accepting requests.
    // An anonymous-only warmup leaves the first personal feed rebuilding all
    // decision visibility while the user waits. HTTP access stays independently
    // authenticated and account caches remain isolated.
    const localUser = dashboardEdition === "personal" ? getLocalPersonalUser({
      headers: { host: `127.0.0.1:${port}` },
      socket: { remoteAddress: "127.0.0.1" },
    } as IncomingMessage) : null;
    return accountActionScope.run({ userId: localUser?.id ?? null }, () => prewarmFastDashboardIndex(databasePath, logLabel));
  }
  if (process.env.DASHBOARD_SKIP_FAST_PREWARM === "1") return false;
  const timeoutMs = fastPrewarmTimeoutOverrideForTests ?? FAST_DASHBOARD_PREWARM_TIMEOUT_MS;
  const startedAt = Date.now();
  const cancellation = new AbortController();
  // Do not coalesce startup artifact work into the request-shared map. If the
  // artifact is a stalled FIFO, aborting this read must not cancel a live
  // request or leave that request awaiting an abandoned promise.
  const prewarm = readFastDashboardIndex(databasePath, 0, {
    startBackgroundBoardRefresh: false,
    // A coherent catalog remains useful when the crawler commits newer rows
    // during this build. Apply the same safety checks as a live list request
    // so a running crawl cannot keep throwing away every startup warmup.
    allowCrawlSnapshotPublication: true,
    verification: {
      signal: cancellation.signal,
      timeoutMs,
      coalesce: false,
      failOnTimeout: true,
    },
  });
  let prewarmTimedOut = false;
  const prewarmOutcome = prewarm.then((index) => {
    if (!prewarmTimedOut) {
      latestSuccessfulFastPrewarm = {
        databasePath,
        fileIdentity: dashboardDatabaseFileIdentity(databasePath),
        databaseDataVersion: index.versionMetadata.databaseDataVersion,
        contentKey: index.versionMetadata.contentKey,
        latestRunId: index.versionMetadata.latestRunId,
        latestRunStatus: index.versionMetadata.latestRunStatus,
        latestRunHeartbeat: index.versionMetadata.latestRunHeartbeat,
      };
    }
    return "ready" as const;
  }).catch((error: unknown) => {
    if (!(prewarmTimedOut && cancellation.signal.aborted)) {
      console.error(`[DASHBOARD PREWARM FAILED] ${error instanceof Error ? error.message : String(error)}`);
    }
    return "failed" as const;
  });
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const outcomePromise = new Promise<"timeout">((resolve) => {
    timeout = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const outcome = await Promise.race([
    prewarmOutcome,
    outcomePromise,
  ]);
  if (timeout !== null) clearTimeout(timeout);
  if (outcome === "ready") {
    console.log(`[DASHBOARD ${logLabel}] Fast index ready in ${Date.now() - startedAt}ms`);
    return true;
  }
  if (outcome === "timeout") {
    prewarmTimedOut = true;
    cancellation.abort(new Error("Dashboard prewarm deadline exceeded"));
    console.error(`[DASHBOARD ${logLabel}] Timed out after ${timeoutMs}ms; serving with on-demand fallback`);
  }
  return false;
}

/**
 * Begin the read-side index rebuild as soon as a crawl commit is durable.
 * `runScout` still owns the crawl promise and its export work; this observer
 * is intentionally fire-and-forget so a failed/slow display prewarm cannot
 * change run status or hold the crawler's completion path hostage. The map
 * only deduplicates the short overlap between consecutive run commits; the
 * normal content-key in-flight map remains the correctness boundary.
 */
function schedulePostRunFastDashboardPrewarm(databasePath: string, runKey: string | null = null): void {
  if (process.env.DASHBOARD_SKIP_FAST_PREWARM === "1") return;
  const activeKey = postRunFastDashboardPrewarmActiveKeys.get(databasePath);
  if (runKey !== null && postRunFastDashboardPrewarmSuccessfulKeys.get(databasePath) === runKey) return;
  if (postRunFastDashboardPrewarms.has(databasePath)) {
    // A second run can commit while the first observer is still hashing its
    // snapshot. Ensure that revision receives a follow-up attempt after the
    // current bounded prewarm settles instead of relying on a user request.
    if (runKey !== null && activeKey !== runKey) {
      postRunFastDashboardPrewarmPendingKeys.set(databasePath, runKey);
    }
    return;
  }
  const prewarm = prewarmFastDashboardIndex(databasePath, "POSTRUN PREWARM")
    .catch((error: unknown) => {
      console.error(`[DASHBOARD POSTRUN PREWARM FAILED] ${error instanceof Error ? error.message : String(error)}`);
      return false;
    })
    .then((succeeded) => {
      if (succeeded && runKey !== null) postRunFastDashboardPrewarmSuccessfulKeys.set(databasePath, runKey);
      return succeeded;
    });
  const trackedPrewarm = prewarm.finally(() => {
    if (postRunFastDashboardPrewarms.get(databasePath) === trackedPrewarm) {
      postRunFastDashboardPrewarms.delete(databasePath);
    }
    if (runKey !== null && postRunFastDashboardPrewarmActiveKeys.get(databasePath) === runKey) {
      postRunFastDashboardPrewarmActiveKeys.delete(databasePath);
    }
    const pendingKey = postRunFastDashboardPrewarmPendingKeys.get(databasePath);
    if (pendingKey !== undefined) {
      postRunFastDashboardPrewarmPendingKeys.delete(databasePath);
      schedulePostRunFastDashboardPrewarm(databasePath, pendingKey);
    }
  });
  postRunFastDashboardPrewarms.set(databasePath, trackedPrewarm);
  if (runKey !== null) postRunFastDashboardPrewarmActiveKeys.set(databasePath, runKey);
}

export function schedulePostRunFastDashboardPrewarmForTests(databasePath: string): void {
  schedulePostRunFastDashboardPrewarm(databasePath);
}

export async function prewarmFastDashboardIndexForTests(databasePath: string): Promise<boolean> {
  return prewarmFastDashboardIndex(databasePath);
}

interface FastDetailInternshipRow extends InternshipRow {
  id: string;
  content_hash: string;
}

function readFastActionContextRows(database: DatabaseSync): FastActionContextRow[] {
  try {
    return database.prepare(`
      SELECT listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at,
             application_url, posting_url, job_id, location
      FROM ${accountActionReadTable()}
    `).all() as unknown as FastActionContextRow[];
  } catch {
    // The action schema is created lazily for old databases. A detail read
    // remains useful while that migration is pending.
    return [];
  }
}

const FAST_ACTION_CONTEXT_BATCH_SIZE = 40;

async function readFastActionContextRowsCooperatively(database: DatabaseSync): Promise<FastActionContextRow[]> {
  const rows: FastActionContextRow[] = [];
  try {
    const firstPage = database.prepare(`
      SELECT rowid AS row_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at,
             application_url, posting_url, job_id, location
      FROM ${accountActionReadTable()}
      ORDER BY rowid
      LIMIT @limit
    `);
    const nextPage = database.prepare(`
      SELECT rowid AS row_id, listing_key, listing_type, listing_id, action, company, normalized_company, title, created_at,
             application_url, posting_url, job_id, location
      FROM ${accountActionReadTable()}
      WHERE rowid > @after
      ORDER BY rowid
      LIMIT @limit
    `);
    let after: number | null = null;
    while (true) {
      const page = (after === null
        ? firstPage.all({ limit: FAST_ACTION_CONTEXT_BATCH_SIZE })
        : nextPage.all({ after, limit: FAST_ACTION_CONTEXT_BATCH_SIZE })) as unknown as Array<FastActionContextRow & { row_id: number }>;
      if (page.length === 0) break;
      rows.push(...page);
      after = page[page.length - 1]?.row_id ?? after;
      if (page.length === FAST_ACTION_CONTEXT_BATCH_SIZE) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      } else {
        break;
      }
    }
  } catch {
    // Keep old databases readable while action columns are being migrated.
    return [];
  }
  return rows;
}

async function readFastDashboardActionProjection(
  database: DatabaseSync,
  databasePath: string,
  versionMetadata: FastVersionMetadata,
): Promise<FastDashboardActionProjection> {
  const revisionKey = versionMetadata.usesDashboardRevisionCounters
    // Crawl role writes do not change saved decisions. Reuse this expensive
    // account projection across catalog revisions and notification reads.
    ? versionMetadata.staleSafetyKey
    : `${versionMetadata.contentKey}:${versionMetadata.databaseDataVersion ?? "unknown"}`;
  const cacheKey = `${databasePath}:${versionMetadata.databaseFileIdentity}:${revisionKey}`;
  const cached = fastDashboardActionProjectionCache.get(cacheKey);
  if (cached) {
    dashboardPerfLog("roles.build.actionContext.cacheHit", performance.now());
    return cached;
  }

  const projectionPromise = (async (): Promise<FastDashboardActionProjection> => {
    const actionRowsStarted = dashboardPerfStart();
    const actionRows = await readFastActionContextRowsCooperatively(database);
    dashboardPerfLog("roles.build.actionRows", actionRowsStarted, { rows: actionRows.length });
    const matcherStarted = dashboardPerfStart();
    const actionMatcher = await readListingActionMatcherCooperatively(database, FAST_ACTION_CONTEXT_BATCH_SIZE, accountActionUserId());
    dashboardPerfLog("roles.build.actionMatcher", matcherStarted, { rows: actionRows.length });
    return { actionRows, actionMatcher };
  })();
  fastDashboardActionProjectionCache.set(cacheKey, projectionPromise);
  if (fastDashboardActionProjectionCache.size > 8) {
    const oldestKey = fastDashboardActionProjectionCache.keys().next().value;
    if (oldestKey !== undefined && oldestKey !== cacheKey) fastDashboardActionProjectionCache.delete(oldestKey);
  }
  try {
    return await projectionPromise;
  } catch (error) {
    if (fastDashboardActionProjectionCache.get(cacheKey) === projectionPromise) {
      fastDashboardActionProjectionCache.delete(cacheKey);
    }
    throw error;
  }
}

function readFastDetailActionMatcher(database: DatabaseSync) {
  return readDashboardActionMatcher(database);
}

function readFastDetailActionRevision(
  database: DatabaseSync,
  actionRows: readonly FastActionContextRow[],
): string {
  let identityRows: unknown[] = [];
  try {
    identityRows = database.prepare(`
      SELECT listing_key, identity_key, direct_job_ids_json
      FROM ${accountActionReadTable(true)} ORDER BY listing_key, identity_key
    `).all();
  } catch {
    // Legacy databases may not have the persisted identity projection.
  }
  return sha256(JSON.stringify({ actions: actionRows, identities: identityRows }));
}

interface FastRunRevisionRead {
  latestRun: RunRow | null;
  dataVersion: number | null;
}

function readFastLatestRunWithRevision(databasePath: string, database: DatabaseSync): FastRunRevisionRead {
  // Capture a stamp before and after the run query. The run itself is read
  // after the first stamp and is accepted only when no commit crossed the
  // boundary. This keeps detail's lazy single-role query independent of the
  // full list revision hash while still making run progress coherent.
  const before = currentFastDatabaseDataVersion(databasePath, database);
  const latestRun = asRun(readDashboardRuns(database, 1)[0]);
  consumeFastRunRevisionCaptureTestHook();
  const after = currentFastDatabaseDataVersion(databasePath, database);
  if (before !== null && after !== null && before !== after) {
    throw new FastSnapshotChangedError();
  }
  return { latestRun, dataVersion: after ?? before };
}

async function readFastRoleDetailAttempt(
  databasePath: string,
  listingType: ListingType,
  listingId: string,
): Promise<FastRoleDetailRead | null> {
  if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
  startBackgroundGrindRefresh();
  // Resolve verification before opening the database. This gives detail and
  // list reads one artifact revision and avoids holding a SQLite handle over
  // an awaited filesystem operation.
  const verification = await readVerificationSnapshot();
  const board = grindJobBoardClient.getCachedSnapshot();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const runRevision = readFastLatestRunWithRevision(databasePath, database);
    const { latestRun } = runRevision;
    const latestCompletedRun = readLatestCompletedRun(database);
    const newListingKeys = new Set(readNewListingKeys(database));
    const actionRows = readFastActionContextRows(database);
    const actionMatcher = readFastDetailActionMatcher(database);
    const jobrightDestinations = readJobrightDestinationMap(database);
    let role: DashboardInternship | null = null;
    let roleIsNew = false;
    let roleVersion: Record<string, unknown> = { listingType, listingId };

    if (listingType === "internship") {
      const row = database.prepare(`
        SELECT id, payload_json, content_hash, lifecycle_status, availability_status, first_seen_at,
               last_seen_at, last_verified_at, status_run_id, miss_count
        FROM internships WHERE id = @id
      `).get({ id: listingId }) as unknown as FastDetailInternshipRow | undefined;
      if (!row) {
        if (!fastDatabaseRevisionIsCurrent(databasePath, runRevision.dataVersion, database)) {
          throw new FastSnapshotChangedError();
        }
        return null;
      }
      const payload = InternshipSchema.parse(JSON.parse(row.payload_json));
      const listingKey = listingActionKey("internship", row.id);
      const isNew = newListingKeys.has(listingKey);
      roleIsNew = isNew;
      const candidate: DashboardInternship = {
        ...payload,
        sources: visibleProvenanceSources(payload.sources),
        lifecycleStatus: row.lifecycle_status,
        availabilityStatus: row.availability_status,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        statusRunId: row.status_run_id,
        missCount: row.miss_count,
        listingType: "internship",
        listingId: row.id,
      };
      const resolvedCandidate = dashboardRoleWithOriginalLinks(candidate, jobrightDestinations);
      if (resolvedCandidate) {
        const handled = dashboardRoleIsHandled(resolvedCandidate, actionMatcher);
        if (dashboardRolePassesHardFilters(resolvedCandidate, handled, verification.urls, true)) role = resolvedCandidate;
      }
      roleVersion = {
        listingType,
        listingId,
        contentHash: row.content_hash,
        lifecycleStatus: row.lifecycle_status,
        availabilityStatus: row.availability_status,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        lastVerifiedAt: row.last_verified_at,
        statusRunId: row.status_run_id,
        missCount: row.miss_count,
        isNew,
      };
    } else {
      const job = board.jobs.find((candidate) => candidate.id === listingId);
      if (!job) {
        if (!fastDatabaseRevisionIsCurrent(databasePath, runRevision.dataVersion, database)) {
          throw new FastSnapshotChangedError();
        }
        return null;
      }
      const candidate = dashboardRoleWithOriginalLinks(
        toLiveBoardInternship(job, latestCompletedRun, board.lastSuccessfulSyncAt ?? new Date().toISOString()),
        jobrightDestinations,
      );
      const listingKey = listingActionKey("grind", listingId);
      const isNew = candidate?.lifecycleStatus === "NEW" || newListingKeys.has(listingKey);
      roleIsNew = isNew;
      if (candidate) {
        const handled = dashboardRoleIsHandled(candidate, actionMatcher);
        if (dashboardRolePassesHardFilters(candidate, handled, verification.urls, true)) role = candidate;
      }
      roleVersion = {
        listingType,
        listingId,
        isNew,
        job,
      };
    }
    if (!role) {
      if (!fastDatabaseRevisionIsCurrent(databasePath, runRevision.dataVersion, database)) {
        throw new FastSnapshotChangedError();
      }
      return null;
    }
    const actionRevision = readFastDetailActionRevision(database, actionRows);
    let actionVersion: { count: number; latest: string | null; revision: string } = {
      count: 0,
      latest: null,
      revision: actionRevision,
    };
    if (actionRows.length > 0) {
      actionVersion = {
        count: actionRows.length,
        latest: actionRows.reduce<string | null>((latest, row) => (
          latest === null || row.created_at > latest ? row.created_at : latest
        ), null),
        revision: actionRevision,
      };
    }
    const version = sha256(JSON.stringify({
      databaseDataVersion: runRevision.dataVersion,
      account: accountActionCacheKey(),
      role: roleVersion,
      edition: dashboardEdition,
      latestRun,
      scanState,
      actions: actionVersion,
      verification: { path: verification.path, revision: verification.revision },
      board: {
        status: board.status,
        lastAttemptAt: board.lastAttemptAt,
        lastSuccessfulSyncAt: board.lastSuccessfulSyncAt,
        attempts: board.attempts,
        failures: board.failures,
      },
    }));
    if (!fastDatabaseRevisionIsCurrent(databasePath, runRevision.dataVersion, database)) {
      throw new FastSnapshotChangedError();
    }
    return { role, isNew: roleIsNew, version, generatedAt: new Date().toISOString() };
  } finally {
    database.close();
  }
}

async function readFastRoleDetail(
  databasePath: string,
  listingType: ListingType,
  listingId: string,
  retryCount = 0,
): Promise<FastRoleDetailRead | null> {
  try {
    return await readFastRoleDetailAttempt(databasePath, listingType, listingId);
  } catch (error) {
    if (error instanceof FastSnapshotChangedError && retryCount < FAST_SNAPSHOT_MAX_RETRIES - 1) {
      return readFastRoleDetail(databasePath, listingType, listingId, retryCount + 1);
    }
    throw error;
  }
}

interface ClosingSoonNotificationCache {
  edition: "personal" | "public";
  contentKey: string;
  roles: DeadlineNotificationRole[];
  notifications: ClosingSoonNotification[];
  nextRefreshAt: number;
}

interface ClosingSoonNotificationRead {
  notifications: ClosingSoonNotification[];
  pendingCache: ClosingSoonNotificationCache | null;
}

const closingSoonNotificationCache = new Map<string, ClosingSoonNotificationCache>();
const closingSoonNotificationInflight = new Map<string, {
  contentKey: string;
  promise: Promise<ClosingSoonNotificationRead>;
}>();
const FAST_CHANGES_NOTIFICATION_BATCH_SIZE = 64;

function closingSoonNotificationCacheKey(
  databasePath: string,
  edition: "personal" | "public",
): string {
  return `${databasePath}\u0000${edition}`;
}

async function readStoredClosingSoonNotifications(
  database: DatabaseSync,
  databasePath: string,
  edition: "personal" | "public",
  contentKey: string,
  versionMetadata: FastVersionMetadata,
  now = Date.now(),
  requestKey = contentKey,
): Promise<ClosingSoonNotificationRead> {
  const cacheKey = closingSoonNotificationCacheKey(databasePath, edition);
  const cached = closingSoonNotificationCache.get(cacheKey);
  if (cached?.edition === edition && cached.contentKey === contentKey) {
    if (now < cached.nextRefreshAt) return { notifications: cached.notifications, pendingCache: null };
    const notifications = buildClosingSoonNotifications(cached.roles, now);
    const nextRefreshAt = nextClosingSoonRefreshAt(cached.roles, now) ?? Number.POSITIVE_INFINITY;
    closingSoonNotificationCache.set(cacheKey, { ...cached, notifications, nextRefreshAt });
    return { notifications, pendingCache: null };
  }

  const activeBuild = closingSoonNotificationInflight.get(cacheKey);
  if (activeBuild) {
    if (activeBuild.contentKey === requestKey) return activeBuild.promise;
    await activeBuild.promise.catch(() => undefined);
    return readStoredClosingSoonNotifications(database, databasePath, edition, contentKey, versionMetadata, now, requestKey);
  }

  const buildPromise = (async (): Promise<ClosingSoonNotificationRead> => {
    const setupStarted = dashboardPerfStart();
    const roles: DeadlineNotificationRole[] = [];
    const jobrightDestinations = readJobrightDestinationMap(database);
    const actionProjection = await readFastDashboardActionProjection(database, databasePath, versionMetadata);
    const { actionRows, actionMatcher } = actionProjection;
    const selectFirstBatch = database.prepare(`
      SELECT id, availability_status
      FROM internships
      WHERE availability_status = 'open'
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.deadline') END IS NOT NULL
      ORDER BY id
      LIMIT @limit
    `);
    const selectNextBatch = database.prepare(`
      SELECT id, availability_status
      FROM internships
      WHERE availability_status = 'open'
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.deadline') END IS NOT NULL
        AND id > @after
      ORDER BY id
      LIMIT @limit
    `);
    dashboardPerfLog("changes.notifications.setup", setupStarted, {
      actions: actionRows.length,
      jobrightDestinations: jobrightDestinations.size,
    });
    let batchCount = 0;
    let totalRows = 0;
    let maxPageReadMs = 0;
    let maxPayloadReadMs = 0;
    let maxParseMs = 0;
    const notificationBuildStarted = dashboardPerfStart();
    let cursor: string | null = null;
    while (true) {
      const pageReadStarted = dashboardPerfStart();
      const rows = (cursor === null
        ? selectFirstBatch.all({ limit: FAST_CHANGES_NOTIFICATION_BATCH_SIZE })
        : selectNextBatch.all({ after: cursor, limit: FAST_CHANGES_NOTIFICATION_BATCH_SIZE })) as unknown as Array<{ id: string; availability_status: string }>;
      maxPageReadMs = Math.max(maxPageReadMs, performance.now() - pageReadStarted);
      if (rows.length === 0) break;
      const openIds = rows
        .filter((row) => row.availability_status === "open")
        .map((row) => row.id);
      let payloadRows: Array<{ id: string; payload_json: string }> = [];
      if (openIds.length > 0) {
        const placeholders = openIds.map(() => "?").join(",");
        const payloadReadStarted = dashboardPerfStart();
        payloadRows = database.prepare(`
          SELECT id, payload_json FROM internships WHERE id IN (${placeholders})
        `).all(...openIds) as unknown as Array<{ id: string; payload_json: string }>;
        maxPayloadReadMs = Math.max(maxPayloadReadMs, performance.now() - payloadReadStarted);
      }
      const payloadById = new Map(payloadRows.map((row) => [row.id, row]));
      const parseStarted = dashboardPerfStart();
      for (const id of openIds) {
        const row = payloadById.get(id);
        if (!row) continue;
        try {
          const role = InternshipSchema.parse(JSON.parse(row.payload_json));
          const candidate = dashboardRoleWithOriginalLinks(
            { ...role, availabilityStatus: "open", listingType: "internship" as const, listingId: row.id },
            jobrightDestinations,
          );
          if (!candidate) continue;
          if (dashboardRoleIsHandled(candidate, actionMatcher)) continue;
          if (!hasRequiredListingKeywords(candidate)) continue;
          roles.push(candidate);
        } catch {
          // A malformed historical payload cannot produce a trustworthy alert.
        }
      }
      maxParseMs = Math.max(maxParseMs, performance.now() - parseStarted);
      batchCount += 1;
      totalRows += rows.length;
      cursor = rows[rows.length - 1]?.id ?? cursor;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    dashboardPerfLog("changes.notifications.scan", notificationBuildStarted, {
      batches: batchCount,
      rows: totalRows,
      eligible: roles.length,
      maxPageReadMs: +maxPageReadMs.toFixed(1),
      maxPayloadReadMs: +maxPayloadReadMs.toFixed(1),
      maxParseMs: +maxParseMs.toFixed(1),
    });

    const notifications = buildClosingSoonNotifications(roles, now);
    const nextRefreshAt = nextClosingSoonRefreshAt(roles, now) ?? Number.POSITIVE_INFINITY;
    return {
      notifications,
      pendingCache: { edition, contentKey, roles, notifications, nextRefreshAt },
    };
  })();
  closingSoonNotificationInflight.set(cacheKey, { contentKey: requestKey, promise: buildPromise });
  try {
    return await buildPromise;
  } finally {
    if (closingSoonNotificationInflight.get(cacheKey)?.promise === buildPromise) {
      closingSoonNotificationInflight.delete(cacheKey);
    }
  }
}

type FastChangesRead = {
  metadata: FastVersionMetadata;
  latestRun: RunRow | null;
  latestCompletedRun: RunRow | null;
  runs: RecentDashboardRun[];
  deadlineNotifications: ClosingSoonNotification[];
  scan: Record<string, unknown>;
  board: Pick<GrindJobBoardSnapshot, "status" | "lastAttemptAt" | "lastSuccessfulSyncAt">;
} & DashboardSourceHealth;

async function readFastChangesAttempt(databasePath: string): Promise<FastChangesRead> {
  const attemptStarted = dashboardPerfStart();
  const edition = dashboardEdition;
  if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
  const cacheGeneration = fastDashboardCacheGeneration;
  const verification = await readVerificationSnapshot();
  const board = grindJobBoardClient.getCachedSnapshot();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const initialMetadata = readFastVersionMetadata(database, board, verification, databasePath);
    const notificationsStarted = dashboardPerfStart();
    const notificationRead = await readStoredClosingSoonNotifications(
      database,
      databasePath,
      edition,
      initialMetadata.contentKey,
      initialMetadata,
      Date.now(),
      initialMetadata.usesDashboardRevisionCounters
        ? initialMetadata.contentKey
      : `${initialMetadata.contentKey}:${initialMetadata.databaseDataVersion ?? "unknown"}`,
    );
    dashboardPerfLog("changes.notifications.await", notificationsStarted);
    const metadata = readFastVersionMetadata(database, board, verification, databasePath);
    if (metadata.contentKey !== initialMetadata.contentKey
      || metadata.staleSafetyKey !== initialMetadata.staleSafetyKey
      || (!metadata.usesDashboardRevisionCounters
        && metadata.databaseDataVersion !== initialMetadata.databaseDataVersion)) {
      throw new FastSnapshotChangedError();
    }
    const recentRuns = readDashboardRuns(database, RECENT_DASHBOARD_RUN_LIMIT);
    const latestRun = asRun(recentRuns[0]);
    const latestCompletedRun = readLatestCompletedRun(database);
    const sourceHealth = liveSourceState(database, latestRun, latestCompletedRun);
    consumeFastChangesAfterHydrationTestHook();
    const confirmedMetadata = readFastVersionMetadata(database, board, verification, databasePath);
    if (confirmedMetadata.contentKey !== metadata.contentKey
      || confirmedMetadata.staleSafetyKey !== metadata.staleSafetyKey
      || confirmedMetadata.databaseDataVersion !== metadata.databaseDataVersion
      || !fastDatabaseRevisionIsCurrent(databasePath, metadata.databaseDataVersion, database)) {
      throw new FastSnapshotChangedError();
    }
    dashboardPerfLog("changes.dynamicHydration", attemptStarted);
    if (notificationRead.pendingCache && cacheGeneration === fastDashboardCacheGeneration) {
      const cacheKey = closingSoonNotificationCacheKey(databasePath, edition);
      closingSoonNotificationCache.set(cacheKey, notificationRead.pendingCache);
      if (closingSoonNotificationCache.size > 16) {
        const oldestKey = closingSoonNotificationCache.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== cacheKey) closingSoonNotificationCache.delete(oldestKey);
      }
    }
    return {
      metadata,
      latestRun,
      latestCompletedRun,
      runs: compactRecentDashboardRuns(recentRuns),
      deadlineNotifications: notificationRead.notifications,
      board: {
        status: board.status,
        lastAttemptAt: board.lastAttemptAt,
        lastSuccessfulSyncAt: board.lastSuccessfulSyncAt,
      },
      ...sourceHealth,
    };
  } finally {
    database.close();
  }
}

async function readFastChanges(
  databasePath: string,
  retryCount = 0,
): Promise<FastChangesRead> {
  try {
    return await readFastChangesAttempt(databasePath);
  } catch (error) {
    if (error instanceof FastSnapshotChangedError && retryCount < FAST_SNAPSHOT_MAX_RETRIES - 1) {
      return readFastChanges(databasePath, retryCount + 1);
    }
    throw error;
  }
}

function fastRolesEtag(index: FastDashboardIndex, query: FastRolesQuery): string {
  // `relativeBase` is captured per request for deterministic sorting but is
  // not itself representation state. Excluding the clock timestamp keeps
  // polling validators stable; include the local calendar day so relative
  // values can move to a new posting day at midnight.
  const { relativeBase, ...stableQuery } = query;
  const dayKey = dashboardLocalDayKey(relativeBase);
  return `"${sha256(JSON.stringify({
    version: index.versionMetadata.version,
    edition: dashboardEdition,
    query: stableQuery,
    relativeDay: dayKey,
    failureIds24h: dashboardEdition === "personal" ? index.failures24h.map((failure) => failure.id) : [],
  }))}"`;
}

function fastChangesEtag(changes: FastChangesRead): string {
  return `"${sha256(JSON.stringify({
    version: changes.metadata.version,
    edition: dashboardEdition,
    errors24h: dashboardEdition === "personal" ? changes.errors24h : null,
    failureIds24h: dashboardEdition === "personal" ? changes.failures24h.map((failure) => failure.id) : [],
    deadlineNotifications: changes.deadlineNotifications.map((notification) => [notification.id, notification.deadlineAt]),
  }))}"`;
}

async function staleFastDashboardIndexStillSafe(
  databasePath: string,
  index: FastDashboardIndex,
  relativeBase: number,
): Promise<boolean> {
  if (!index.versionMetadata.isStaleProjection) return true;
  if (!existsSync(databasePath)) return false;
  const verification = await readVerificationSnapshot();
  const board = grindJobBoardClient.getCachedSnapshot();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    // Validate only the dependencies that can make a coherent old catalog
    // unsafe. A role or heartbeat commit must not force a strict full rebuild.
    database.exec("BEGIN");
    const revisions = readDashboardRevisionCounters(database);
    if (!revisions) return false;
    const fileIdentity = fastDatabaseFileIdentity(databasePath);
    const destinationRevision = sha256(JSON.stringify([...readListingDestinations(database, relativeBase)]));
    const recentActionCount = Number((database.prepare(`SELECT COUNT(*) AS count FROM ${accountActionReadTable()} WHERE created_at > ?`)
      .get(listingDuplicateCutoff(relativeBase)) as { count: number }).count);
    const safetyKey = sha256(JSON.stringify({
      boardFirstSeenCutoff,
      destinationRevision,
      databaseFileIdentity: fileIdentity,
      account: accountActionCacheKey(),
      actionRevision: sha256(JSON.stringify({ fileIdentity, actions: revisions.actions, identities: revisions.identities })),
      recentActionCount,
      board: { jobsRevision: sha256(JSON.stringify(board.jobs)), lastSuccessfulSyncAt: board.lastSuccessfulSyncAt },
      verification: { path: verification.path, revision: verification.revision },
    }));
    database.exec("COMMIT");
    fastStaleSafetyReadTestHook?.();
    const latestDestinations = sha256(JSON.stringify([...readListingDestinations(database, relativeBase)]));
    const latestRevisions = readDashboardRevisionCounters(database);
    return safetyKey === index.versionMetadata.staleSafetyKey
      && latestRevisions?.actions === revisions.actions
      && latestRevisions.identities === revisions.identities
      && latestDestinations === destinationRevision
      && fastDatabaseFileIdentity(databasePath) === index.versionMetadata.databaseFileIdentity
      && verificationRevision(verification.path) === verification.revision;
  } catch {
    return false;
  } finally {
    database.close();
  }
}

/* Today feature and its application reminders are dormant for now.
async function serveTodayRequest(request: IncomingMessage, response: ServerResponse, databasePath: string, pathname: string): Promise<void> {
  if (request.method !== "POST") {
    jsonResponse(response, 405, { error: "Use POST for Today and application reminders." }, { request, cacheControl: "private, no-store" });
    return;
  }
  try {
    const body = JSON.parse(await readRequestBody(request)) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new DashboardValidationError("Send a JSON object.");
    const userId = accountActionUserId()!;
    if (pathname === "/api/today/visit" || pathname === "/api/applications/reminders") {
      const database = new DatabaseSync(databasePath);
      try {
        database.exec("PRAGMA busy_timeout = 5000");
        if (pathname === "/api/today/visit") recordTodayVisit(database, userId, body.visitedAt, body.savedSnapshots);
        else {
          if (!isListingType(body.listingType)) throw new DashboardValidationError("Invalid listing type.");
          saveApplicationReminders(database, userId, listingActionKey(body.listingType, requiredString(body.listingId, "listingId")), body.followUpAt, body.interviewAt);
        }
        jsonResponse(response, 200, { ok: true }, { request, cacheControl: "private, no-store" });
      } finally { database.close(); }
      return;
    }
    const now = Date.now();
    const index = await readFastDashboardIndex(databasePath, 0);
    const database = new DatabaseSync(databasePath);
    try {
      database.exec("PRAGMA busy_timeout = 5000");
      const visit = readTodayVisit(database, userId);
      const requestedSince = typeof body.since === "string" ? Date.parse(body.since) : NaN;
      if (body.since !== undefined && (!Number.isFinite(requestedSince) || requestedSince > now)) {
        throw new DashboardValidationError("Send a valid past timestamp for since.");
      }
      const since = body.since === undefined ? visit.visitedAt : new Date(requestedSince).toISOString();
      const listings = buildTodayListings({ roles: index.entries.map((entry) => entry.card), since, now });
      jsonResponse(response, 200, roleForBrowserClientForTests(listings), { request, cacheControl: "private, no-store" });
    } finally { database.close(); }
  } catch (error) {
    const status = error instanceof DashboardValidationError || error instanceof TodayValidationError || error instanceof SyntaxError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request, cacheControl: "private, no-store" });
  }
}
*/

async function serveFastRoles(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
  requestUrl: URL,
): Promise<void> {
  const routeStarted = dashboardPerfStart();
  try {
    const query = parseFastQuery(requestUrl);
    if (query.tab === "canada" && ["open", "new", "updated"].includes(query.status)
      && currentCatalogScope() !== "canada") {
      return await catalogScope.run("canada", () => serveFastRoles(request, response, databasePath, requestUrl));
    }
    const matchAccess = query.view === "matches"
      ? await loadAuthenticatedMatchPreferences(request, response, databasePath)
      : null;
    if (query.view === "matches" && !matchAccess) return;
    let index = await readFastDashboardIndex(databasePath, 0, {
      relativeBase: query.relativeBase,
      allowStaleDuringCatalogRefresh: true,
    });
    dashboardPerfLog("roles.route.index", routeStarted, { stale: index.versionMetadata.isStaleProjection });
    const filterStarted = dashboardPerfStart();
    let page = fastFilterAndPage(index, query, matchAccess?.preferences ?? null);
    dashboardPerfLog("roles.route.filter", filterStarted);
    const safetyStarted = dashboardPerfStart();
    const staleSafe = await staleFastDashboardIndexStillSafe(databasePath, index, query.relativeBase);
    dashboardPerfLog("roles.route.staleSafety", safetyStarted, { stale: index.versionMetadata.isStaleProjection, safe: staleSafe });
    if (!staleSafe) {
      // A handled-action or identity update crossed the stale response window.
      // Wait for a projection built from that newer safety state before sending.
      index = await readFastDashboardIndex(databasePath, 0, { relativeBase: query.relativeBase });
      page = fastFilterAndPage(index, query, matchAccess?.preferences ?? null);
    }
    const etag = fastRolesEtag(index, query);
    const privateDashboardView = dashboardEdition === "personal";
    // Counts for unopened tabs are unknown until their catalog is requested.
    const counts = index.scope === "canada" ? { canada: index.tabCounts.canada } : index.tabCounts;
    const payload = {
      contract: "dashboard.roles.v1",
      version: index.versionMetadata.version,
      contentVersion: index.versionMetadata.contentKey,
      generatedAt: index.generatedAt,
      view: query.view,
      filters: {
        view: query.view,
        tab: query.tab,
        status: query.status,
        category: query.category,
        workMode: query.workMode,
        season: query.seasons.length === 1 ? query.seasons[0] : null,
        seasons: query.seasons,
        location: query.location,
        search: query.search,
        sort: query.sort,
      },
      filterMeta: {
        tabs: ROLE_TABS,
        tabCounts: counts,
        categories: index.categories,
        workModes: ["onsite", "hybrid", "remote"],
        seasons: DASHBOARD_SEASON_FILTERS,
        statuses: ["open", "new", "updated", "all", "closed"],
        sorts: ["recent"],
      },
      stats: index.stats,
      counts,
      appliedRoleCount: index.appliedRoleCount,
      deadlineNotifications: index.deadlineNotifications,
      capabilities: {
        crawlerAdministration: resolveScoutEditionConfig(dashboardEdition).features.crawlerAdministration,
      },
      ...(privateDashboardView ? {
        scan: index.scan,
        status: index.scan,
        latestRun: index.latestRun,
        latestCompletedRun: index.latestCompletedRun,
        runs: compactRecentDashboardRuns(index.runs),
        configuredSourceCount: index.sources.filter((source) => source.isConfigured).length,
        sources: index.sources,
        sourceResults: index.sourceResults,
        failures: index.failures,
        failures24h: index.failures24h,
        errors24h: index.errors24h,
      } : {}),
      pagination: {
        limit: query.limit,
        offset: query.offset,
        total: page.total,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
      },
      items: page.items.map(roleForBrowserClientForTests),
      ...(page.matchingDiagnostics ? { matchingDiagnostics: page.matchingDiagnostics } : {}),
      ...(matchAccess ? {
        preferences: {
          remote: matchAccess.preferences.remote,
          countries: matchAccess.preferences.countries,
          cityCount: matchAccess.preferences.cities.length,
          updatedAt: matchAccess.preferences.updatedAt,
        },
      } : {}),
    };
    dashboardPerfLog("roles.route.ready", routeStarted, { stale: index.versionMetadata.isStaleProjection });
    if (matchAccess) {
      writeAuthJson(response, 200, payload, matchAccess.context.config, matchAccess.context.responseState);
    } else {
      jsonResponse(response, 200, payload, {
        request,
        etag,
        cacheControl: "private, no-cache, must-revalidate",
      });
    }
  } catch (error) {
    dashboardPerfLog("roles.route.error", routeStarted, { error: error instanceof Error ? error.message : String(error) });
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

async function serveFastRoleDetail(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
  listingType: string,
  listingId: string,
): Promise<void> {
  try {
    if (!isListingType(listingType)) throw new DashboardValidationError("listingType must be internship or grind");
    const detail = await readFastRoleDetail(databasePath, listingType, listingId);
    if (!detail) {
      jsonResponse(response, 404, { error: "Role not found" }, { request });
      return;
    }
    const role = {
      ...detail.role,
      listingType,
      listingId,
      isNew: detail.isNew,
      canadianLocation: canadianLocationForRole(detail.role),
      sponsorshipOfferStatus: sponsorshipOfferStatusForRole(detail.role),
    };
    const etag = `"${detail.version}"`;
    jsonResponse(response, 200, {
      contract: "dashboard.role.v1",
      version: detail.version,
      generatedAt: detail.generatedAt,
      role: roleForBrowserClientForTests(role),
      capabilities: {
        crawlerAdministration: resolveScoutEditionConfig(dashboardEdition).features.crawlerAdministration,
      },
    }, {
      request,
      etag,
      cacheControl: "private, no-cache, must-revalidate",
    });
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

async function serveFastChanges(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  try {
    const changes = await readFastChanges(databasePath);
    const etag = fastChangesEtag(changes);
    const privateDashboardView = dashboardEdition === "personal";
    jsonResponse(response, 200, {
      contract: "dashboard.changes.v1",
      version: changes.metadata.version,
      contentVersion: changes.metadata.contentKey,
      changed: !etagMatches(request, etag),
      deadlineNotifications: changes.deadlineNotifications,
      appliedRoleCount: changes.metadata.appliedRoleCount,
      hiddenCount: changes.metadata.hiddenCount,
      stats: {
        hidden: changes.metadata.hiddenCount,
      },
      capabilities: {
        crawlerAdministration: resolveScoutEditionConfig(dashboardEdition).features.crawlerAdministration,
      },
      ...(privateDashboardView ? {
        status: changes.scan,
        scan: changes.scan,
        latestRun: changes.latestRun,
        latestCompletedRun: changes.latestCompletedRun,
        runs: changes.runs,
        board: changes.board,
        sources: changes.sources,
        sourceResults: changes.sourceResults,
        failures: changes.failures,
        failures24h: changes.failures24h,
        errors24h: changes.errors24h,
      } : {}),
    }, {
      request,
      etag,
      cacheControl: "private, no-cache, must-revalidate",
    });
  } catch (error) {
    jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

function readAnalyticsDecisions(database: DatabaseSync, userId: string) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const rows = database.prepare(`
    SELECT action, application_stage, application_status, COUNT(*) AS count,
      COALESCE(SUM(julianday(created_at) >= julianday(@cutoff)
        AND julianday(created_at) <= julianday(@now)), 0) AS recent_count
    FROM ${listingActionReadTable(userId)}
    GROUP BY action, application_stage, application_status
  `).all({ cutoff: cutoff.toISOString(), now: now.toISOString() }) as unknown as Array<{
    action: string; application_stage: string; application_status: string; count: number; recent_count: number;
  }>;
  const counts = applicationCounts([]);
  let hiddenCount = 0;
  let recentApplications = 0;
  for (const row of rows) {
    if (row.action === "cant_fit") hiddenCount += row.count;
    if (row.action !== "applied") continue;
    const stage = isApplicationStage(row.application_stage)
      ? row.application_stage : applicationStageFromLegacyStatus(row.application_status);
    counts.all += row.count;
    counts[stage] += row.count;
    recentApplications += row.recent_count;
  }
  return { hiddenCount, appliedRoleCount: counts.all, applicationCounts: counts,
    applicationsPerDay: Math.round(recentApplications / 7 * 10) / 10 };
}

async function serveFastAnalytics(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  let database: DatabaseSync | null = null;
  try {
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    database = new DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 500");
    database.exec("BEGIN");
    // Crawler analytics summarize the stored inventory, independently of
    // listing filters, card construction, external services, and account auth.
    // A SQLite read snapshot also remains coherent during crawler writes.
    const stats = database.prepare(`
      WITH inventory AS (
        SELECT availability_status, lifecycle_status,
          CASE WHEN first_seen_at >= @cutoff THEN EXISTS (
            SELECT 1 FROM run_internships ri
            WHERE ri.internship_id = internships.id AND ri.lifecycle_status = 'NEW'
          ) ELSE 0 END AS is_new
        FROM internships
      )
      SELECT COUNT(*) AS total,
        COALESCE(SUM(availability_status = 'open'), 0) AS open,
        COALESCE(SUM(availability_status = 'closed'), 0) AS closed,
        COALESCE(SUM(availability_status = 'unknown'), 0) AS unknown,
        COALESCE(SUM(availability_status = 'open' AND is_new), 0) AS new,
        COALESCE(SUM(availability_status = 'open' AND NOT is_new AND lifecycle_status = 'UPDATED'), 0) AS updated,
        COALESCE(SUM(availability_status = 'open' AND NOT is_new AND lifecycle_status = 'UNCHANGED'), 0) AS unchanged
      FROM inventory
    `).get({ cutoff: newRoleBannerCutoffIso() });
    const runs = readDashboardRuns(database, RECENT_DASHBOARD_RUN_LIMIT);
    const latestRun = asRun(runs[0]);
    const latestCompletedRun = readLatestCompletedRun(database);
    const sourceHealth = dashboardEdition === "personal" ? liveSourceState(database, latestRun, latestCompletedRun) : null;
    // This installation's configured local owner needs no provider session.
    // Include saved decisions in the same snapshot so auth bootstrap cannot
    // gate personal analytics. Public/remote requests never get this field.
    const localUser = dashboardEdition === "personal" ? getLocalPersonalUser(request) : null;
    const payload = {
      contract: "dashboard.analytics.v1",
      generatedAt: new Date().toISOString(),
      statisticsScope: "crawler_inventory",
      stats,
      ...(localUser ? { personalWorkspace: readAnalyticsDecisions(database, localUser.id) } : {}),
      capabilities: {
        crawlerAdministration: resolveScoutEditionConfig(dashboardEdition).features.crawlerAdministration,
      },
      ...(sourceHealth ? {
        latestRun,
        latestCompletedRun,
        runs: compactRecentDashboardRuns(runs),
        configuredSourceCount: sourceHealth.sources.filter((source) => source.isConfigured).length,
        ...sourceHealth,
      } : {}),
    };
    const version = sha256(JSON.stringify({ ...payload, generatedAt: undefined }));
    jsonResponse(response, 200, { ...payload, version }, {
      request,
      etag: `"${version}"`,
      cacheControl: "private, no-cache, must-revalidate",
    });
  } catch (error) {
    jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request });
  } finally {
    database?.close();
  }
}

function serveAnalyticsAccount(request: IncomingMessage, response: ServerResponse, databasePath: string): void {
  let database: DatabaseSync | null = null;
  try {
    const userId = accountActionUserId();
    if (!userId) {
      jsonResponse(response, 200, { contract: "dashboard.analytics-account.v1", account: { status: "anonymous" },
        hiddenCount: null, appliedRoleCount: null, applicationsPerDay: null }, { request, cacheControl: "private, no-store" });
      return;
    }
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    database = new DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 500");
    // Count saved decisions, including roles which have since closed or left
    // the current listing feed. Never join them to today's visible role cards.
    const counts = readAnalyticsDecisions(database, userId);
    jsonResponse(response, 200, { contract: "dashboard.analytics-account.v1",
      account: { status: "authenticated", userId }, ...counts }, { request, cacheControl: "private, no-store" });
  } catch (error) {
    jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request });
  } finally {
    database?.close();
  }
}

async function serveFastRunHistory(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
  requestUrl: URL,
): Promise<void> {
  let database: DatabaseSync | null = null;
  try {
    const requestedLimit = requestUrl.searchParams.has("limit")
      ? Number(requestUrl.searchParams.get("limit"))
      : DASHBOARD_RUN_HISTORY_LIMIT;
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      throw new DashboardValidationError("limit must be a positive integer");
    }
    const limit = Math.min(requestedLimit, DASHBOARD_RUN_HISTORY_LIMIT);
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    database = new DatabaseSync(databasePath, { readOnly: true });
    const rows = readDashboardRuns(database, limit + 1);
    const payload = {
      contract: "dashboard.runs.v1",
      runs: compactRecentDashboardRuns(rows.slice(0, limit), limit),
      hasMore: rows.length > limit,
    };
    const etag = `"${sha256(JSON.stringify(payload))}"`;
    jsonResponse(response, 200, payload, {
      request,
      etag,
      cacheControl: "private, no-cache, must-revalidate",
    });
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  } finally {
    database?.close();
  }
}

function isListingType(value: unknown): value is ListingType {
  return value === "internship" || value === "grind";
}

function isListingAction(value: unknown): value is ListingAction {
  return value === "applied" || value === "cant_fit";
}

function requiredString(value: unknown, field: string, maximumLength = 500): string {
  if (typeof value !== "string") throw new DashboardValidationError(`${field} must be a string`);
  const normalized = value.trim();
  if (!normalized) throw new DashboardValidationError(`${field} is required`);
  if (normalized.length > maximumLength) throw new DashboardValidationError(`${field} is too long`);
  return normalized;
}

function optionalString(value: unknown, field: string, maximumLength = 2_000): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requiredString(value, field, maximumLength);
}

function optionalHttpUrl(value: unknown, field: string): string | null {
  const normalized = optionalString(value, field);
  if (!normalized) return null;
  try {
    const canonical = canonicalizeUrl(normalized);
    if (!/^https?:$/i.test(new URL(canonical).protocol)) throw new DashboardValidationError(`${field} must be an HTTP(S) URL`);
    return canonical;
  } catch (error) {
    if (error instanceof DashboardValidationError) throw error;
    throw new DashboardValidationError(error instanceof Error ? error.message : String(error));
  }
}

async function readRequestBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 100_000) throw new DashboardValidationError("Request body is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readResumeRequestBody(request: IncomingMessage, maximumBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  const rawLength = request.headers["content-length"];
  const advertisedLength = Array.isArray(rawLength) ? Number(rawLength[0]) : typeof rawLength === "string" ? Number(rawLength) : Number.NaN;
  if (Number.isFinite(advertisedLength) && advertisedLength > maximumBytes) {
    throw new ResumeError(413, "The resume request is too large.");
  }
  for await (const chunk of request as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > maximumBytes) throw new ResumeError(413, "The resume request is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function assertResumeSameOrigin(request: IncomingMessage): void {
  const host = request.headers.host ?? "";
  const origin = request.headers.origin;
  if (request.headers["sec-fetch-site"] === "cross-site"
    || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
    throw new ResumeError(403, "This request did not come from Scout. Reload the page and try again.");
  }
}

function requestDraftAbortSignal(request: IncomingMessage, response: ServerResponse): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAborted = () => controller.abort(new Error("client disconnected"));
  const onClosed = () => {
    if (!response.writableEnded) controller.abort(new Error("client disconnected"));
  };
  const requestEvents = typeof request.once === "function";
  const responseEvents = typeof response.once === "function";
  if (requestEvents) request.once("aborted", onAborted);
  if (responseEvents) response.once("close", onClosed);
  return {
    signal: controller.signal,
    cleanup: () => {
      if (requestEvents) request.removeListener("aborted", onAborted);
      if (responseEvents) response.removeListener("close", onClosed);
    },
  };
}

function resumeRouteError(error: unknown, genericMessage: string): { status: number; message: string } {
  const candidate = error as { status?: unknown; message?: unknown };
  if (typeof candidate?.status === "number" && candidate.status >= 400 && candidate.status <= 599) {
    const message = error instanceof Error ? error.message : typeof candidate.message === "string" ? candidate.message : genericMessage;
    return { status: candidate.status, message };
  }
  return { status: 503, message: genericMessage };
}

async function recordListingAction(
  request: IncomingMessage,
  response: ServerResponse,
  databasePath: string,
): Promise<void> {
  try {
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    let body: Record<string, unknown>;
    const rawBody = await readRequestBody(request);
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new DashboardValidationError("Request body must be valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new DashboardValidationError("Request body must be a JSON object");
    if (!isListingType(body.listingType)) throw new DashboardValidationError("listingType must be internship or grind");
    if (!isListingAction(body.action)) throw new DashboardValidationError("action must be applied or cant_fit");
    const listingType = body.listingType;
    const action = body.action;
    const listingId = requiredString(body.listingId, "listingId");
    const company = requiredString(body.company, "company");
    const title = requiredString(body.title, "title");
    let actionContext: ListingActionContext = {
      applicationUrl: optionalHttpUrl(body.applicationUrl, "applicationUrl"),
      postingUrl: optionalHttpUrl(body.postingUrl, "postingUrl"),
      jobId: optionalString(body.jobId, "jobId"),
      location: optionalString(body.location, "location"),
    };
    if (listingType === "grind" && !Object.values(actionContext).some(Boolean)) {
      try {
        const board = await readBoardSnapshot();
        const job = board.jobs.find((candidate) => candidate.id === listingId);
        if (job) {
          actionContext = {
            applicationUrl: job.link,
            postingUrl: job.link,
            jobId: job.jobId,
            location: job.location,
          };
        }
      } catch {
        // The action itself remains valid if the read-only live board is
        // temporarily unavailable; the listing key is still recorded.
      }
    }
    const listingKey = listingActionKey(listingType, listingId);
    const createdAt = new Date().toISOString();
    const database = new DatabaseSync(databasePath);
    try {
      database.exec("PRAGMA busy_timeout = 30000");
      database.exec("BEGIN IMMEDIATE");
      try {
        // Keep schema creation/migration under the same write reservation as
        // the action.  A dashboard request can race a scout constructor or
        // another action request on a legacy database.
        ensureAccountActionSchema(database);
        let internship: Internship | null = null;
        if (listingType === "internship") {
          const row = database.prepare("SELECT payload_json FROM internships WHERE id = @id").get({ id: listingId }) as unknown as { payload_json: string } | undefined;
          if (row) {
            try {
              internship = InternshipSchema.parse(JSON.parse(row.payload_json));
            } catch {
              internship = null;
            }
          }
        }
        const resolvedActionContext = mergeListingActionContext(actionContext, internship);
        database.prepare(`
          INSERT INTO user_listing_actions (
            user_id, listing_key, listing_type, listing_id, action, company, normalized_company, title,
            application_url, posting_url, job_id, location, created_at
          ) VALUES (
            @userId, @listingKey, @listingType, @listingId, @action, @company, @normalizedCompany, @title,
            @applicationUrl, @postingUrl, @jobId, @location, @createdAt
          )
          ON CONFLICT (user_id, listing_key) DO UPDATE SET
            action = excluded.action,
            company = excluded.company,
            normalized_company = excluded.normalized_company,
            title = excluded.title,
            application_url = COALESCE(excluded.application_url, user_listing_actions.application_url),
            posting_url = COALESCE(excluded.posting_url, user_listing_actions.posting_url),
            job_id = COALESCE(excluded.job_id, user_listing_actions.job_id),
            location = COALESCE(excluded.location, user_listing_actions.location),
            application_status = CASE
              WHEN excluded.action = 'applied' AND user_listing_actions.action <> 'applied' THEN 'pending'
              ELSE user_listing_actions.application_status
            END,
            application_stage = CASE
              WHEN excluded.action = 'applied' AND user_listing_actions.action <> 'applied' THEN 'applied'
              ELSE user_listing_actions.application_stage
            END,
            created_at = excluded.created_at
        `).run({
          userId: accountActionUserId()!,
          listingKey,
          listingType,
          listingId,
          action,
          company,
          normalizedCompany: normalizeCompanyIdentity(company),
          title,
          applicationUrl: resolvedActionContext.applicationUrl ?? null,
          postingUrl: resolvedActionContext.postingUrl ?? null,
          jobId: resolvedActionContext.jobId ?? null,
          location: resolvedActionContext.location ?? null,
          createdAt,
        });
        replaceListingActionIdentities(database, listingKey, listingType, listingId, company, title, internship, resolvedActionContext, accountActionUserId()!);
        const countRow = database.prepare(`
          SELECT COUNT(*) AS count
          FROM ${accountActionReadTable()}
          WHERE action = 'applied'
        `).get() as unknown as { count: number | bigint };
        const listingAction: ListingActionRecord = {
          listingKey,
          listingType,
          listingId,
          action,
          company,
          title,
          createdAt,
        };
        const payload = {
          ok: true,
          listingAction,
          appliedRoleCount: Number(countRow.count),
          closedCount: readClosedCount(database),
          hiddenCount: readHiddenCount(database),
        };
        database.exec("COMMIT");
        invalidateDashboardActionCache();
        jsonResponse(response, 200, payload);
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    } finally {
      database.close();
    }
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

function undoListingAction(
  request: IncomingMessage,
  requestUrl: URL,
  response: ServerResponse,
  databasePath: string,
): void {
  try {
    if (!existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
    const listingType = requestUrl.searchParams.get("listingType");
    if (!isListingType(listingType)) throw new DashboardValidationError("listingType must be internship or grind");
    const listingId = requiredString(requestUrl.searchParams.get("listingId"), "listingId");
    const listingKey = listingActionKey(listingType, listingId);
    const database = new DatabaseSync(databasePath);
    try {
      database.exec("PRAGMA busy_timeout = 30000");
      database.exec("BEGIN IMMEDIATE");
      try {
        ensureAccountActionSchema(database);
        const result = database.prepare(`
          DELETE FROM user_listing_actions WHERE user_id = @userId AND listing_key = @listingKey
        `).run({ listingKey, userId: accountActionUserId()! });
        database.prepare("DELETE FROM user_listing_action_identities WHERE user_id = @userId AND listing_key = @listingKey")
          .run({ listingKey, userId: accountActionUserId()! });
        const countRow = database.prepare(`
          SELECT COUNT(*) AS count
          FROM ${accountActionReadTable()}
          WHERE action = 'applied'
        `).get() as unknown as { count: number | bigint };
        const payload = {
          ok: true,
          removed: Number(result.changes) > 0,
          listingKey,
          appliedRoleCount: Number(countRow.count),
          closedCount: readClosedCount(database),
          hiddenCount: readHiddenCount(database),
        };
        database.exec("COMMIT");
        invalidateDashboardActionCache();
        jsonResponse(response, 200, payload);
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    } finally {
      database.close();
    }
  } catch (error) {
    const status = error instanceof DashboardValidationError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, { request });
  }
}

function startConfiguredSourceScan(
  databasePath: string,
  settings: ScoutSettings,
  trigger: Exclude<DashboardScanTrigger, "existing" | null>,
  sourcesToCrawl = readConfiguredSourceUrlsAtPath(databasePath),
): boolean {
  recordFinalizedCancellations(finalizeCancellationRequests(databasePath));
  if (activeScan?.cancellation.signal.aborted) activeScan = null;
  if (activeScan) return false;

  const existingRun = readRunningRun(databasePath);
  if (isFreshRunningRun(existingRun)) {
    scanState = {
      status: "RUNNING",
      trigger: "existing",
      startedAt: existingRun?.started_at ?? null,
      finishedAt: null,
      runId: existingRun?.id ?? null,
      error: null,
      currentSources: [],
    };
    return false;
  }

  const startedAt = new Date().toISOString();
  scanState = {
    status: "RUNNING",
    trigger,
    startedAt,
    finishedAt: null,
    runId: null,
    error: null,
    currentSources: [],
  };
  const cancellation = new AbortController();
  let execution: Promise<ScoutExecution | null>;
  try {
    const scoutOptions: ScoutRunOptions = {
      sources: sourcesToCrawl,
      settings,
      cancellationSignal: cancellation.signal,
      onRunStarted: rememberScanRunId,
      onSourceStarted: rememberScanSourceStart,
      onSourceSettled: rememberScanSourceSettled,
      // Let persistRun finish its synchronous legacy result projection and
      // allow its export writes to be queued before the read-side prewarm
      // consumes CPU. The durable commit notification remains immediate, but
      // the expensive observer starts at the next event-loop turn.
      onRunCommitted: (runId) => {
        setImmediate(() => schedulePostRunFastDashboardPrewarm(databasePath, `run:${runId}`));
      },
      filters: {
        categories: [],
        newOnly: false,
        minScore: settings.minRelevanceScore,
      },
    };
    const runner = dashboardScoutRunnerForTests;
    execution = runner
      ? runner(scoutOptions)
      : (dashboardCrawlLauncherForTests ?? launchDashboardCrawlWorker)(scoutOptions);
  } catch (error) {
    // `runScout` is async and normally reports setup failures through its
    // promise. Keep this guard for injected runners and future synchronous
    // setup so startup cannot lose its listener to an uncaught throw.
    scanState = {
      ...scanState,
      status: "FAILED",
      finishedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    };
    throw error;
  }
  const currentScan: ActiveScan = { execution, cancellation };
  activeScan = currentScan;
  void execution.then(
    (result) => {
      if (activeScan !== currentScan) return;
      const latestRunId = result?.persisted.runId ?? readLatestRunId(databasePath);
      scanState = {
        ...scanState,
        status: "COMPLETED",
        finishedAt: new Date().toISOString(),
        runId: latestRunId,
        error: null,
        currentSources: [],
      };
      if (latestRunId !== null) {
        setImmediate(() => schedulePostRunFastDashboardPrewarm(databasePath, `run:${latestRunId}`));
      }
    },
    (error: unknown) => {
      if (activeScan !== currentScan) return;
      scanState = {
        ...scanState,
        status: "FAILED",
        finishedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
        currentSources: [],
      };
      console.error(`[DASHBOARD SCAN FAILED] ${scanState.error}`);
    },
  ).finally(() => {
    if (activeScan !== currentScan) return;
    activeScan = null;
    const queued = queuedSourceScan;
    queuedSourceScan = null;
    if (queued) {
      setImmediate(() => {
        try {
          // Resolve the current profile only when queued work launches. The
          // active scan keeps its original immutable settings snapshot.
          startConfiguredSourceScan(queued.databasePath, dashboardSettings, "refresh", queued.sources);
        } catch (error) {
          scanState = {
            ...scanState,
            status: "FAILED",
            finishedAt: new Date().toISOString(),
            error: error instanceof Error ? error.message : String(error),
          };
          console.error(`[DASHBOARD QUEUED SCAN FAILED] ${scanState.error}`);
        }
      });
    }
  });
  return true;
}

function startDashboardStartupScan(databasePath: string, settings: ScoutSettings): boolean {
  if (process.env.DASHBOARD_SKIP_STARTUP_SCAN === "1") {
    console.log("[DASHBOARD SCAN] Startup scan disabled by DASHBOARD_SKIP_STARTUP_SCAN");
    return false;
  }
  try {
    const started = startConfiguredSourceScan(databasePath, settings, "startup");
    console.log(started
      ? `[DASHBOARD SCAN] Checking all ${readConfiguredSourceUrlsAtPath(databasePath).length} configured sources`
      : "[DASHBOARD SCAN] An existing source check is already running");
    return started;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    scanState = {
      ...scanState,
      status: "FAILED",
      finishedAt: new Date().toISOString(),
      error: message,
    };
    console.error(`[DASHBOARD SCAN START FAILED] ${message}`);
    return false;
  }
}

export function startDashboardStartupScanForTests(databasePath: string, settings: ScoutSettings): boolean {
  return startDashboardStartupScan(databasePath, settings);
}

async function serveDevelopmentEditionSwitcher(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!canUseEditionSwitcher(request)) {
    jsonResponse(response, 404, { error: "Not found" }, { request, cacheControl: "no-store" });
    return;
  }
  if (request.method === "GET" || request.method === "HEAD") {
    jsonResponse(response, 200, { enabled: true, edition: dashboardEdition }, { request, cacheControl: "no-store" });
    return;
  }
  if (request.method !== "POST") {
    jsonResponse(response, 405, { error: "Use GET or POST for the local edition switcher" }, { request, cacheControl: "no-store" });
    return;
  }
  try {
    const rawBody = await readRequestBody(request);
    const body = JSON.parse(rawBody) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new DashboardValidationError("Send an edition object.");
    }
    let edition: "personal" | "public";
    try {
      edition = parseEditionSwitcherValue((body as Record<string, unknown>).edition);
    } catch (error) {
      throw new DashboardValidationError(error instanceof Error ? error.message : String(error));
    }
    setDashboardEdition(edition);
    jsonResponse(response, 200, { ok: true, enabled: true, edition }, { request, cacheControl: "no-store" });
  } catch (error) {
    const status = error instanceof DashboardValidationError || error instanceof SyntaxError ? 400 : 503;
    jsonResponse(response, status, { error: error instanceof Error ? error.message : String(error) }, {
      request,
      cacheControl: "no-store",
    });
  }
}

export async function requestHandler(request: IncomingMessage, response: ServerResponse, databasePath: string): Promise<void> {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (pathname === "/api/deals" || pathname === "/api/deals/refresh" || pathname === "/api/deals/status") {
    serveDeals(request, response);
    return;
  }
  if (pathname === "/api/price-watch") {
    await servePriceWatch(request, response, PROJECT_ROOT, dashboardEdition);
    return;
  }
  if (pathname === "/" && dashboardEdition === "personal" && getLocalPersonalUser(request)
    && (request.method === "GET" || request.method === "HEAD")) {
    response.writeHead(302, { Location: "/jobs?view=all", "Cache-Control": "private, no-store" });
    response.end();
    return;
  }
  if (pathname === "/api/dev/edition") {
    await serveDevelopmentEditionSwitcher(request, response);
    return;
  }
  if (dashboardEdition === "public"
    && ["/api/sources", "/api/refresh", "/api/scan", "/api/terminate", "/api/runs"].includes(pathname)) {
    jsonResponse(response, 404, { error: "Not found" }, { request, cacheControl: "no-store" });
    return;
  }
  if (pathname === "/api/data") {
    jsonResponse(response, 410, { error: "The full dashboard snapshot has been retired. Use /api/roles and /api/changes." },
      { request, cacheControl: "private, no-store" });
    return;
  }
  const privateRoute = pathname === "/api/applications" || pathname === "/api/applications/status" || pathname === "/api/actions";
  const accountRead = privateRoute || pathname === "/api/roles" || pathname.startsWith("/api/roles/")
    || pathname === "/api/status" || pathname === "/api/changes" || pathname === "/api/runs" || pathname === "/api/analytics/account";
  if (!accountRead) {
    await accountActionScope.run({ userId: null }, () => dispatchDashboardRequest(request, response, databasePath));
    return;
  }
  const access = await dashboardAccountAccess(request, response, privateRoute, {
    allowLocalPersonal: dashboardEdition === "personal",
  });
  if (!access) return;
  await accountActionScope.run({ userId: access.userId, ...(access.context ? { responseState: access.context.responseState } : {}) },
    () => dispatchDashboardRequest(request, response, databasePath));
}

async function dispatchDashboardRequest(request: IncomingMessage, response: ServerResponse, databasePath: string): Promise<void> {
  const requestStarted = dashboardPerfStart();
  const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
  const pathname = requestUrl.pathname;
  if (typeof response.once === "function") {
    response.once("finish", () => dashboardPerfLog(`http.${pathname}`, requestStarted, {
      method: request.method ?? "GET",
      status: response.statusCode,
    }));
  }
  if (await handleAuthRequest(request, response, requestUrl)) return;
  if (await handlePreferenceRequest(request, response, requestUrl, databasePath)) return;
  if (await handleBrowserHelperRequest(request, response, databasePath, {
    logApplication: async (userId, submission) => {
      const result = await recordBrowserHelperApplication(
        databasePath,
        userId,
        submission,
        () => Promise.resolve(grindJobBoardClient.getCachedSnapshot()),
      );
      invalidateDashboardActionCache();
      return result;
    },
  })) return;
  if (await handleResumeProfileRequest(request, response, databasePath)) return;
  /* Today feature and its application reminders are dormant for now.
  if (pathname === "/api/today" || pathname === "/api/today/visit" || pathname === "/api/applications/reminders") {
    await serveTodayRequest(request, response, databasePath, pathname);
    return;
  }
  */
  if (pathname === "/api/analytics" || pathname === "/api/analytics/account") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for analytics" }, { request });
      return;
    }
    if (pathname === "/api/analytics/account") serveAnalyticsAccount(request, response, databasePath);
    else await serveFastAnalytics(request, response, databasePath);
    return;
  }
  if (pathname === "/api/changes" || pathname === "/api/status") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for dashboard status" }, { request });
      return;
    }
    await serveFastChanges(request, response, databasePath);
    return;
  }
  if (pathname === "/api/runs") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for crawl run history" }, { request });
      return;
    }
    await serveFastRunHistory(request, response, databasePath, requestUrl);
    return;
  }
  if (pathname === "/api/roles") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for paginated roles" }, { request });
      return;
    }
    await serveFastRoles(request, response, databasePath, requestUrl);
    return;
  }
  if (pathname.startsWith("/api/application-drafts/")) {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to create an application draft" }, { request, cacheControl: "private, no-store" });
      return;
    }
    try {
      assertResumeSameOrigin(request);
      if (request.headers["content-type"] && !String(request.headers["content-type"]).toLowerCase().includes("application/json")) {
        throw new ResumeError(415, "Send the application draft request as JSON.");
      }
      const rawBody = await readResumeRequestBody(request, 8_192);
      let body: unknown;
      try { body = JSON.parse(rawBody) as unknown; } catch { throw new ResumeError(400, "Request body must be valid JSON."); }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ResumeError(400, "Request body must be a JSON object.");
      const kind = (body as Record<string, unknown>).kind;
      if (kind !== "resume" && kind !== "cover-letter") throw new ResumeError(400, "kind must be resume or cover-letter.");
      const segments = pathname.split("/").filter(Boolean);
      if (segments.length !== 4) throw new ResumeError(404, "Application draft route requires listing type and id.");
      let listingType: string;
      let listingId: string;
      try {
        listingType = decodeURIComponent(segments[2] ?? "");
        listingId = decodeURIComponent(segments[3] ?? "");
      } catch {
        throw new ResumeError(400, "Invalid application draft route.");
      }
      if (!isListingType(listingType)) throw new ResumeError(400, "Invalid listing type.");
      const base = await resolveResumeForRequest(request, response, databasePath);
      const detail = await readFastRoleDetail(databasePath, listingType, listingId);
      if (!detail) throw new ResumeError(404, "Role not found.");
      const abort = requestDraftAbortSignal(request, response);
      try {
        const draft = await createApplicationDraft(base, detail.role, kind, abort.signal);
        jsonResponse(response, 200, draft, { request, cacheControl: "private, no-store" });
      } finally {
        abort.cleanup();
      }
    } catch (error) {
      const normalized = resumeRouteError(error, "Application drafting is unavailable. Check your server configuration and try again.");
      jsonResponse(response, normalized.status, { error: normalized.message }, { request, cacheControl: "private, no-store" });
    }
    return;
  }
  if (pathname.startsWith("/api/resumes/")) {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to export a resume PDF" }, { request, cacheControl: "private, no-store" });
      return;
    }
    try {
      assertResumeSameOrigin(request);
      const rawBody = await readResumeRequestBody(request, 512_000);
      if (rawBody.trim() && request.headers["content-type"]
        && !String(request.headers["content-type"]).toLowerCase().includes("application/json")) {
        throw new ResumeError(415, "Send an edited resume export as JSON.");
      }
      const segments = pathname.split("/").filter(Boolean);
      if (segments.length !== 4) throw new ResumeError(404, "Resume route requires listing type and id.");
      let listingType: string;
      let listingId: string;
      try {
        listingType = decodeURIComponent(segments[2] ?? "");
        listingId = decodeURIComponent(segments[3] ?? "");
      } catch {
        throw new ResumeError(400, "Invalid resume route.");
      }
      if (!isListingType(listingType)) throw new ResumeError(400, "Invalid listing type.");
      const base = await resolveResumeForRequest(request, response, databasePath);
      const detail = await readFastRoleDetail(databasePath, listingType, listingId);
      if (!detail) throw new ResumeError(404, "Role not found.");
      let result: { pdf: Buffer; filename: string; matches: number };
      if (rawBody.trim()) {
        let body: unknown;
        try { body = JSON.parse(rawBody) as unknown; } catch { throw new ResumeError(400, "Request body must be valid JSON."); }
        if (!body || typeof body !== "object" || Array.isArray(body) || !("resume" in body)) {
          throw new ResumeError(400, "Edited PDF exports must include a resume object.");
        }
        const edited = resumeSchema.strict().safeParse(body.resume);
        if (!edited.success) throw new ResumeError(400, "The edited resume does not match the supported resume format.");
        const exported = await compileResumePdf(edited.data, detail.role);
        result = { ...exported, matches: 0 };
      } else {
        result = await generateResume(base, detail.role);
      }
      response.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Content-Length": result.pdf.length,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Resume-Matched-Skills": String(result.matches),
      });
      response.end(result.pdf);
    } catch (error) {
      const normalized = resumeRouteError(error, "Resume PDF export is unavailable. Check your server configuration and try again.");
      jsonResponse(response, normalized.status, { error: normalized.message }, { request, cacheControl: "private, no-store" });
    }
    return;
  }
  if (pathname.startsWith("/api/roles/")) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for role details" }, { request });
      return;
    }
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length !== 4) {
      jsonResponse(response, 404, { error: "Role detail route requires listing type and id" }, { request });
      return;
    }
    let listingType: string;
    let listingId: string;
    try {
      listingType = decodeURIComponent(segments[2] ?? "");
      listingId = decodeURIComponent(segments[3] ?? "");
    } catch {
      jsonResponse(response, 400, { error: "Invalid role route" }, { request });
      return;
    }
    await serveFastRoleDetail(request, response, databasePath, listingType, listingId);
    return;
  }
  if (pathname === "/api/applications") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      jsonResponse(response, 405, { error: "Only GET is supported for applications" }, { request });
      return;
    }
    await serveApplications(request, response, databasePath);
    return;
  }
  if (pathname === "/api/applications/status") {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to update an application status" }, { request });
      return;
    }
    await updateApplicationStage(request, response, databasePath);
    invalidateDashboardActionCache();
    return;
  }
  if (pathname === "/api/actions") {
    if (request.method === "DELETE") {
      undoListingAction(request, requestUrl, response, databasePath);
      invalidateDashboardActionCache();
      return;
    }
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to save or DELETE to undo a listing decision" }, { request });
      return;
    }
    await recordListingAction(request, response, databasePath);
    invalidateDashboardActionCache();
    return;
  }
  if (pathname === "/api/terminate") {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to terminate the current crawl" }, { request });
      return;
    }
    try {
      const reconciledRunIds = finalizeCancellationRequests(databasePath);
      recordFinalizedCancellations(reconciledRunIds);
      const termination = requestRunTermination(databasePath);
      const runId = termination.runId ?? reconciledRunIds[0] ?? null;
      if (termination.runId) recordFinalizedCancellations([termination.runId]);
      const finalized = termination.finalized || reconciledRunIds.length > 0;
      invalidateDashboardDataCache();
      jsonResponse(response, 200, {
        ok: true,
        runId,
        requested: termination.requested || reconciledRunIds.length > 0,
        finalized,
        message: runId ? "Run terminated." : "No crawl is currently running.",
      });
    } catch (error) {
      jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request });
    }
    return;
  }
  if (pathname === "/api/sources") {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to add a source" }, { request });
      return;
    }
    await addConfiguredSource(request, response, databasePath);
    return;
  }
  if (pathname === "/api/refresh" || pathname === "/api/scan") {
    if (request.method !== "POST") {
      jsonResponse(response, 405, { error: "Use POST to check every configured source" }, { request });
      return;
    }
    try {
      const started = startConfiguredSourceScan(databasePath, dashboardSettings, "refresh");
      // Refresh is write-side run control. Return immediately and let the
      // regular version poll observe completed crawl data; do not rebuild the
      // legacy full snapshot in this mutation response.
      jsonResponse(response, started ? 202 : 200, {
        started,
        scan: scanPayload(readRunningRun(databasePath), undefined, databasePath),
      }, { request, cacheControl: "no-store" });
    } catch (error) {
      // A locked/unavailable database is an operational failure, not a client
      // validation error. Keep the mutation response small and actionable;
      // the next refresh can retry once the owning scout releases the lock.
      jsonResponse(response, 503, { error: error instanceof Error ? error.message : String(error) }, { request, cacheControl: "no-store" });
    }
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    jsonResponse(response, 405, { error: "Only GET is supported" }, { request });
    return;
  }
  await serveStatic(request, response, pathname);
}

function cliValue(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value ?? fallback;
}

const port = Number.parseInt(cliValue("--port", process.env.DASHBOARD_PORT ?? "4173"), 10);
const host = cliValue("--host", process.env.DASHBOARD_HOST ?? "127.0.0.1");
const databasePath = resolve(cliValue("--database", process.env.SCOUT_DATABASE_PATH ?? DEFAULT_DATABASE));
const outputDirectory = resolve(cliValue("--output-dir", process.env.SCOUT_OUTPUT_DIR ?? dirname(databasePath)));
let dashboardSettings = resolveSettings({ databasePath, outputDirectory, edition: dashboardEdition });

if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("--port must be between 1 and 65535");

const isDashboardEntrypoint = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDashboardEntrypoint) {
  try {
    ensureListingActionsTable(databasePath);
  } catch (error) {
    // Do not let a transient migration lock turn into a silent loss of the
    // automatic dashboard startup path. The request server can still serve
    // reads against the already-created schema, while the error is visible
    // and manual/scheduled run control can retry through its normal path.
    console.error(`[DASHBOARD STARTUP MIGRATION FAILED] ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    ensurePreferenceSchema(databasePath);
  } catch (error) {
    console.error(`[PREFERENCE MIGRATION FAILED] ${error instanceof Error ? error.message : String(error)}`);
  }
  const server = createServer((request, response) => {
    requestHandler(request, response, databasePath).catch((error: unknown) => {
      jsonResponse(response, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });
  server.on("close", () => {
    stopDashboardRunWatcher();
    closeFastDatabaseRevisionTrackers();
  });

  const listen = (): void => {
    server.listen(port, host, () => {
      console.log(`Internship dashboard listening at http://${host}:${port}`);
      console.log(`Reading ${databasePath}`);
      startDashboardRunWatcher(databasePath);
      startDashboardStartupScan(databasePath, dashboardSettings);
    });
  };
  // Build the compact index from the exact runtime DB/output configuration
  // before accepting HTTP requests. The prewarm deliberately uses only the
  // durable board projection; crawler startup and live-board refresh remain
  // outside this boundary. Before listening, reconcile the successful
  // prewarm revision against a suppressed watcher baseline so a durable
  // external commit in that narrow handoff cannot be mistaken for covered
  // content. Any failure/timeout falls back to normal on-demand construction,
  // so startup remains available on legacy or damaged stores.
  void prewarmFastDashboardIndex(databasePath)
    .then((succeeded) => prepareDashboardRunWatcherAfterPrewarm(databasePath, succeeded))
    .catch((error: unknown) => {
      // Keep the startup continuation alive even if a future prewarm change
      // introduces an error outside its normal bounded fallback handling.
      console.error(`[DASHBOARD PREWARM FAILED] ${error instanceof Error ? error.message : String(error)}`);
      return prepareDashboardRunWatcherAfterPrewarm(databasePath, false);
    })
    .finally(listen);
}
