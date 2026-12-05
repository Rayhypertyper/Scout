const DAY_MS = 86_400_000;
const RELATIVE_DATE = /^(today|tomorrow|yesterday|(\d+)\s*(minutes?|mins?|hours?|days?|weeks?|months?|years?)\s+ago|(\d+)\s*(mo|min|m|h|d|w|y|yr))$/i;

/** Rotating CSJobs copies expose a board date, without an employer publication date. */
export function hasMirrorOnlyPostingDate(role: { applicationUrl?: string; postingUrl?: string }): boolean {
  const urls = [role.applicationUrl, role.postingUrl].filter((value): value is string => Boolean(value));
  return urls.length > 0 && urls.every((value) => {
    try { return /^(?:www\.)?csjobs\.ca$/i.test(new URL(value).hostname); } catch { return false; }
  });
}

function dateText(value: string | null | undefined): string {
  return String(value ?? "").trim().replace(/^(?:posting\s+date|date\s+posted|posted(?:\s+on)?)\s*:?\s*/i, "").trim();
}

/** Parse source dates against the time they were observed, never the next page load. */
export function parsePostingDate(value: string | null | undefined, observedAt = Date.now()): number | null {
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
export function normalizePostingDate(value: string | null | undefined, observedAt: string | number): string | null {
  const base = typeof observedAt === "number" ? observedAt : Date.parse(observedAt);
  if (!Number.isFinite(base)) return null;
  const timestamp = parsePostingDate(value, base);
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

/** A mirror or later recrawl cannot advance the original publication date. */
export function earliestPostingDate(roles: Array<{ postingDate: string | null; discoveredAt: string; lastVerifiedAt?: string }>): string | null {
  return roles.map((role) => normalizePostingDate(role.postingDate, /^[A-Za-z]{3,9}\s+\d{1,2}$/.test(role.postingDate ?? "")
    ? role.lastVerifiedAt ?? role.discoveredAt : role.discoveredAt))
    .filter((value): value is string => value !== null)
    .toSorted((left, right) => parsePostingDate(left)! - parsePostingDate(right)!)[0] ?? null;
}
