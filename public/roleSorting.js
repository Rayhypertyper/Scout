/* global URL */
function compareByRelevance(left, right) {
  return right.relevanceScore - left.relevanceScore
    || left.company.localeCompare(right.company)
    || left.title.localeCompare(right.title);
}

const DAY_MS = 86_400_000;
const RELATIVE_DATE = /^(today|tomorrow|yesterday|(\d+)\s*(minutes?|mins?|hours?|days?|weeks?|months?|years?)\s+ago|(\d+)\s*(mo|min|m|h|d|w|y|yr))$/i;

function dateText(value) {
  return String(value ?? "").trim().replace(/^(?:posting\s+date|date\s+posted|posted(?:\s+on)?)\s*:?\s*/i, "").trim();
}

/** Parse source dates against the time they were observed, never the next page load. */
export function parseSortDate(value, observedAt = Date.now()) {
  const text = dateText(value);
  if (!text || /^(?:n\/?a|unknown|null|none|not available|not provided|[—–-])$/i.test(text)) return null;
  const relative = RELATIVE_DATE.exec(text);
  if (relative) {
    const keyword = relative[1]?.toLowerCase();
    if (keyword === "today") return observedAt;
    if (keyword === "tomorrow") return observedAt + DAY_MS;
    if (keyword === "yesterday") return observedAt - DAY_MS;
    const amount = Number(relative[2] ?? relative[4]);
    const unit = (relative[3] ?? relative[5] ?? "d").toLowerCase();
    const unitMs = /^(min|m$)/.test(unit) ? 60_000 : /^h/.test(unit) ? 3_600_000
      : /^d/.test(unit) ? DAY_MS : /^w/.test(unit) ? 7 * DAY_MS
        : /^mo/.test(unit) ? 30 * DAY_MS : 365 * DAY_MS;
    return observedAt - amount * unitMs;
  }
  // JavaScript otherwise interprets "Oct 23" as 2001. Use the most recent
  // occurrence at observation time, including the December/January boundary.
  if (/^[A-Za-z]{3,9}\s+\d{1,2}$/.test(text)) {
    const base = new Date(observedAt);
    const date = new Date(`${text}, ${base.getFullYear()}`);
    if (!Number.isFinite(date.valueOf())) return null;
    if (date.valueOf() > observedAt) date.setFullYear(date.getFullYear() - 1);
    return date.valueOf();
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    return date.getFullYear() === Number(year) && date.getMonth() === Number(month) - 1
      && date.getDate() === Number(day) ? date.valueOf() : null;
  }
  // Require a year before accepting other native date formats. Bare numbers
  // and malformed age labels must not silently become dates in 2001.
  if (!/\b\d{4}\b/.test(text)) return null;
  const timestamp = new Date(text.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T")).valueOf();
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** Freeze relative/yearless dates while retaining the source's day precision. */
export function normalizePostingDate(value, observedAt) {
  const base = typeof observedAt === "number" ? observedAt : Date.parse(observedAt);
  if (!Number.isFinite(base)) return null;
  const timestamp = parseSortDate(value, base);
  if (timestamp === null) return null;
  const text = dateText(value);
  const relative = RELATIVE_DATE.exec(text);
  const dayPrecision = relative
    ? !/^(?:\d+\s*(?:minutes?|mins?|hours?)\s+ago|\d+\s*(?:min|m|h))$/i.test(text)
    : !/\d:\d/.test(text);
  const date = new Date(timestamp);
  return dayPrecision
    ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
    : date.toISOString();
}


export function rolePostingDate(role) {
  const urls = [role?.applicationUrl, role?.postingUrl].filter(Boolean);
  if (urls.length > 0 && urls.every((value) => {
    try { return /^(?:www\.)?csjobs\.ca$/i.test(new URL(value).hostname); } catch { return false; }
  })) return null;
  return normalizePostingDate(role?.postingDate, role?.discoveredAt || role?.firstSeenAt || Date.now());
}

const MAX_POSTING_AGE_MONTHS = 2;

function calendarDay(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function postingAgeCutoff(relativeBase) {
  const base = new Date(relativeBase);
  const target = new Date(
    base.getFullYear(),
    base.getMonth() - MAX_POSTING_AGE_MONTHS,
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

export function isDashboardPostingTooOld(value, relativeBase = Date.now()) {
  const timestamp = parseSortDate(value, relativeBase);
  if (timestamp === null) return false;
  return calendarDay(timestamp) < calendarDay(postingAgeCutoff(relativeBase));
}

export const ROLE_SEASONS = Object.freeze(["winter", "spring", "summer", "fall"]);
export const ROLE_SEASON_FILTERS = Object.freeze([...ROLE_SEASONS, "unknown"]);
const ROLE_SEASON_RANK = new Map(ROLE_SEASONS.map((season, index) => [season, index]));

const ROLE_SEASON_TEXT_FIELDS = [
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

function seasonTextValues(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(seasonTextValues);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(seasonTextValues);
  return [];
}

function roleSeasonText(role) {
  return ROLE_SEASON_TEXT_FIELDS.flatMap((field) => seasonTextValues(role?.[field])).join("\n");
}

export function normalizeRoleSeason(value) {
  const match = /\b(winter|spring|summer|fall|autumn)\b/i.exec(String(value ?? ""));
  if (!match) return null;
  return match[1].toLocaleLowerCase() === "autumn" ? "fall" : match[1].toLocaleLowerCase();
}

export function roleSeasons(role) {
  if (Array.isArray(role?.seasons)) {
    const known = new Set(role.seasons.map(normalizeRoleSeason));
    return ROLE_SEASONS.filter((season) => known.has(season));
  }
  const text = roleSeasonText(role);
  return ROLE_SEASONS.filter((season) => new RegExp(`\\b${season}\\b`, "i").test(text)
    || (season === "fall" && /\bautumn\b/i.test(text)));
}

export function roleHasSeason(role, season) {
  const seasons = roleSeasons(role);
  return season === "unknown" ? seasons.length === 0 : seasons.includes(season);
}

export function roleSeason(role) {
  return roleSeasons(role)[0] || "unknown";
}

function roleSeasonYear(role) {
  const explicitYear = /\b20\d{2}\b/.exec(String(role?.internshipYear ?? ""))?.[0]
    || /\b20\d{2}\b/.exec(String(role?.title ?? ""))?.[0];
  return explicitYear ? Number(explicitYear) : null;
}

export function compareBySeason(left, right) {
  const leftSeason = roleSeason(left);
  const rightSeason = roleSeason(right);
  if (leftSeason === "unknown" && rightSeason !== "unknown") return 1;
  if (leftSeason !== "unknown" && rightSeason === "unknown") return -1;
  if (leftSeason !== "unknown" && rightSeason !== "unknown") {
    const seasonOrder = ROLE_SEASON_RANK.get(leftSeason) - ROLE_SEASON_RANK.get(rightSeason);
    if (seasonOrder) return seasonOrder;
    const leftYear = roleSeasonYear(left);
    const rightYear = roleSeasonYear(right);
    if (leftYear === null && rightYear !== null) return 1;
    if (leftYear !== null && rightYear === null) return -1;
    if (leftYear !== null && rightYear !== null && leftYear !== rightYear) return leftYear - rightYear;
  }
  return Number(right?.relevanceScore || 0) - Number(left?.relevanceScore || 0)
    || String(left?.company || "").localeCompare(String(right?.company || ""))
    || String(left?.title || "").localeCompare(String(right?.title || ""));
}

function firstParseableSortValue(values, relativeBase) {
  for (const value of values) {
    if (parseSortDate(value, relativeBase) !== null) return value;
  }
  return null;
}

function postingSortValue(role, relativeBase = Date.now()) {
  return firstParseableSortValue([rolePostingDate(role)], relativeBase);
}

function postingTimestampForSort(role, relativeBase = Date.now()) {
  const value = postingSortValue(role, relativeBase);
  return value === null ? null : parseSortDate(value, relativeBase);
}

function postingDayForSort(role, relativeBase = Date.now()) {
  const postedAt = postingTimestampForSort(role, relativeBase);
  if (postedAt === null) return null;
  const date = new Date(postedAt);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function seenTimestampForSort(role, relativeBase) {
  const value = firstParseableSortValue([role.firstSeenAt, role.discoveredAt], relativeBase);
  return value === null ? null : parseSortDate(value, relativeBase);
}

export function compareByFoundDate(left, right) {
  const now = Date.now();
  const leftFound = seenTimestampForSort(left, now);
  const rightFound = seenTimestampForSort(right, now);
  if (leftFound === null && rightFound !== null) return 1;
  if (leftFound !== null && rightFound === null) return -1;
  if (leftFound !== null && rightFound !== null && leftFound !== rightFound) return rightFound - leftFound;
  return Number(right.relevanceScore || 0) - Number(left.relevanceScore || 0)
    || String(left.company || "").localeCompare(String(right.company || ""))
    || String(left.title || "").localeCompare(String(right.title || ""));
}

export function compareByPostedDate(left, right) {
  const relativeBase = Date.now();
  const leftPostingDay = postingDayForSort(left, relativeBase);
  const rightPostingDay = postingDayForSort(right, relativeBase);
  if (leftPostingDay === null && rightPostingDay !== null) return 1;
  if (leftPostingDay !== null && rightPostingDay === null) return -1;
  if (leftPostingDay !== null && rightPostingDay !== null && rightPostingDay !== leftPostingDay) {
    return rightPostingDay - leftPostingDay;
  }
  const leftTimestamp = postingTimestampForSort(left, relativeBase);
  const rightTimestamp = postingTimestampForSort(right, relativeBase);
  if (leftTimestamp !== null && rightTimestamp !== null && rightTimestamp !== leftTimestamp) {
    return rightTimestamp - leftTimestamp;
  }
  // Date-only postings share midnight. Use discovery time as a stable
  // recency tie-break so a newly found role reaches the head of that day's
  // queue immediately.
  const leftSeen = seenTimestampForSort(left, relativeBase);
  const rightSeen = seenTimestampForSort(right, relativeBase);
  if (leftSeen === null && rightSeen !== null) return 1;
  if (leftSeen !== null && rightSeen === null) return -1;
  if (leftSeen !== null && rightSeen !== null && rightSeen !== leftSeen) return rightSeen - leftSeen;
  return compareByRelevance(left, right);
}
