import { parsePostingDate } from "./parsing/postingDate.js";
import type { Internship } from "./domain/schemas.js";

/**
 * Canonical dashboard date parsing shared by every server-side sort.
 *
 * Stored postings contain a mixture of ISO timestamps, date-only values, and
 * human-readable relative values from live feeds. Keep this implementation in
 * one server module so all fast endpoint sorts use the same rules.
 */
export function parseDashboardSortDate(value: string | null | undefined, relativeBase = Date.now()): number | null {
  return parsePostingDate(value, relativeBase);
}

export const DASHBOARD_MAX_POSTING_AGE_MONTHS = 2;

function dashboardCalendarDay(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Return the local timestamp exactly two calendar months before the reference time. */
export function dashboardPostingAgeCutoff(relativeBase = Date.now()): number {
  const base = new Date(relativeBase);
  const target = new Date(
    base.getFullYear(),
    base.getMonth() - DASHBOARD_MAX_POSTING_AGE_MONTHS,
    1,
    base.getHours(),
    base.getMinutes(),
    base.getSeconds(),
    base.getMilliseconds(),
  );
  const lastTargetDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(base.getDate(), lastTargetDay));
  return target.valueOf();
}

/**
 * Old postings are hidden by calendar day. Unknown or unparsable dates stay
 * visible because their age cannot be established safely.
 */
export function isDashboardPostingTooOld(
  value: string | null | undefined,
  relativeBase = Date.now(),
): boolean {
  const timestamp = parseDashboardSortDate(value, relativeBase);
  if (timestamp === null) return false;
  return dashboardCalendarDay(timestamp) < dashboardCalendarDay(dashboardPostingAgeCutoff(relativeBase));
}

/** Cache-key component for the moving two-month visibility window. */
export function dashboardPostingAgeKey(relativeBase = Date.now()): string {
  return dashboardLocalDayKey(dashboardPostingAgeCutoff(relativeBase));
}

export const DASHBOARD_SEASONS = ["winter", "spring", "summer", "fall"] as const;
export type DashboardSeason = typeof DASHBOARD_SEASONS[number];
export const DASHBOARD_SEASON_FILTERS = [...DASHBOARD_SEASONS, "unknown"] as const;
export type DashboardSeasonFilter = typeof DASHBOARD_SEASON_FILTERS[number];

export type DashboardSeasonRole = Partial<Pick<Internship,
  | "title"
  | "description"
  | "responsibilities"
  | "requiredQualifications"
  | "preferredQualifications"
  | "technologies"
  | "educationRequirements"
  | "graduationRequirements"
  | "experienceRequirements"
  | "workAuthorizationRequirements"
  | "sponsorshipInformation"
  | "qualificationDetails"
  | "internshipTerm"
  | "internshipYear"
  | "duration"
  | "salary"
>>;

const DASHBOARD_SEASON_TEXT_FIELDS: Array<keyof DashboardSeasonRole> = [
  "title",
  "description",
  "responsibilities",
  "requiredQualifications",
  "preferredQualifications",
  "technologies",
  "educationRequirements",
  "graduationRequirements",
  "experienceRequirements",
  "workAuthorizationRequirements",
  "sponsorshipInformation",
  "qualificationDetails",
  "internshipTerm",
  "internshipYear",
  "duration",
  "salary",
];

function seasonTextValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(seasonTextValues);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(seasonTextValues);
  return [];
}

function dashboardRoleSeasonText(role: DashboardSeasonRole): string {
  return DASHBOARD_SEASON_TEXT_FIELDS
    .flatMap((field) => seasonTextValues(role[field]))
    .join("\n");
}

/** Return every season explicitly mentioned anywhere in the listing content. */
export function dashboardRoleSeasons(role: DashboardSeasonRole): DashboardSeason[] {
  const matches = new Set<DashboardSeason>();
  for (const match of dashboardRoleSeasonText(role).matchAll(/\b(winter|spring|summer|fall|autumn)\b/gi)) {
    const season = match[1]?.toLocaleLowerCase();
    if (season === "autumn") matches.add("fall");
    else if (season && DASHBOARD_SEASONS.includes(season as DashboardSeason)) matches.add(season as DashboardSeason);
  }
  return DASHBOARD_SEASONS.filter((season) => matches.has(season));
}

export function dashboardRoleHasSeason(role: DashboardSeasonRole, season: DashboardSeasonFilter): boolean {
  const seasons = dashboardRoleSeasons(role);
  return season === "unknown" ? seasons.length === 0 : seasons.includes(season);
}

const DASHBOARD_SEASON_RANK = new Map<DashboardSeason, number>(
  DASHBOARD_SEASONS.map((season, index) => [season, index]),
);

/** Normalize a term or title into the season vocabulary used by the dashboard. */
export function normalizeDashboardSeason(value: string | null | undefined): DashboardSeason | null {
  const match = /\b(winter|spring|summer|fall|autumn)\b/i.exec(String(value ?? ""));
  const season = match?.[1]?.toLocaleLowerCase();
  if (!season) return null;
  return season === "autumn" ? "fall" : season as DashboardSeason;
}

export function dashboardRoleSeason(role: DashboardSeasonRole): DashboardSeasonFilter {
  return dashboardRoleSeasons(role)[0] ?? "unknown";
}

function dashboardRoleSeasonYear(role: {
  internshipYear: string | null | undefined;
  title: string;
}): number | null {
  const explicitYear = /\b20\d{2}\b/.exec(String(role.internshipYear ?? ""))?.[0]
    ?? /\b20\d{2}\b/.exec(String(role.title ?? ""))?.[0];
  return explicitYear ? Number(explicitYear) : null;
}

export function compareByDashboardSeason(left: {
  company: string;
  title: string;
  relevanceScore: number;
  internshipTerm: string | null;
  internshipYear: string | null;
}, right: {
  company: string;
  title: string;
  relevanceScore: number;
  internshipTerm: string | null;
  internshipYear: string | null;
}): number {
  const leftSeason = dashboardRoleSeason(left);
  const rightSeason = dashboardRoleSeason(right);
  if (leftSeason === "unknown" && rightSeason !== "unknown") return 1;
  if (leftSeason !== "unknown" && rightSeason === "unknown") return -1;
  if (leftSeason !== "unknown" && rightSeason !== "unknown") {
    const seasonOrder = DASHBOARD_SEASON_RANK.get(leftSeason)!
      - DASHBOARD_SEASON_RANK.get(rightSeason)!;
    if (seasonOrder) return seasonOrder;
    const leftYear = dashboardRoleSeasonYear(left);
    const rightYear = dashboardRoleSeasonYear(right);
    if (leftYear === null && rightYear !== null) return 1;
    if (leftYear !== null && rightYear === null) return -1;
    if (leftYear !== null && rightYear !== null && leftYear !== rightYear) return leftYear - rightYear;
  }
  return Number(right.relevanceScore || 0) - Number(left.relevanceScore || 0)
    || left.company.localeCompare(right.company)
    || left.title.localeCompare(right.title);
}

export function dashboardPostingDay(value: string | null | undefined, relativeBase = Date.now()): number | null {
  const timestamp = parseDashboardSortDate(value, relativeBase);
  if (timestamp === null) return null;
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Local calendar day used by relative posting labels (for example
 * "yesterday").  The day is part of dashboard validators so a long-lived
 * client is revalidated when those labels change at local midnight.
 */
export function dashboardLocalDayKey(timestamp = Date.now()): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}
