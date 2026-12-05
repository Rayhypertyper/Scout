import { sha256 } from "../utils/hash.js";
import { earlyCareerRadarDetailUrl, type EarlyCareerRadarJob } from "./adapters/earlyCareerRadar.js";

/** Detail enrichment must never turn a complete inventory into a 6,000-page crawl. */
export const EARLY_CAREER_RADAR_DETAIL_BUDGET = 40;
export const EARLY_CAREER_RADAR_DETAIL_TIMEOUT_MS = 10_000;
export const EARLY_CAREER_RADAR_DETAIL_STATE_KEY = "earlyCareerRadarDetails";

interface DetailReservation {
  fingerprint: string;
  scheduledAt: number;
}

interface DetailState {
  version: 1;
  reservations: Record<string, DetailReservation>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Ignore personal UI flags and sweep timestamps when checking source changes. */
function fingerprint(job: EarlyCareerRadarJob): string {
  return sha256(JSON.stringify([
    job.company, job.title, job.location, job.hub, job.applyUrl, job.description,
    job.postedAt, job.deadlineAt, job.studentYears, job.rawRecord.descriptionHtml,
    job.rawRecord.track, job.rawRecord.mode, job.rawRecord.workAuthorization,
    job.rawRecord.placeStates, job.rawRecord.placeCountries,
  ]));
}

/**
 * Reserve a bounded, rotating set of first-party details. Persist before
 * enqueueing so failures/restarts cannot keep selecting the same first page.
 * New/changed rows lead, then the least recently scheduled rows. Feed analysis
 * and inventory completeness are independent of this optional detail budget.
 */
export function planEarlyCareerRadarDetails(
  jobs: readonly EarlyCareerRadarJob[],
  saved: unknown,
  ttlMs: number,
  limit = EARLY_CAREER_RADAR_DETAIL_BUDGET,
  now = Date.now(),
): { urls: Set<string>; state: DetailState; deferred: number } {
  const previous = isRecord(saved) && saved.version === 1 && isRecord(saved.reservations)
    ? saved.reservations : {};
  const reservations: Record<string, DetailReservation> = Object.create(null) as Record<string, DetailReservation>;
  const due: Array<{ job: EarlyCareerRadarJob; hash: string; scheduledAt: number; priority: number }> = [];
  for (const job of jobs) {
    if (job.closed === true) continue;
    const hash = fingerprint(job);
    const value = Object.hasOwn(previous, job.id) ? previous[job.id] : undefined;
    const prior = isRecord(value) && typeof value.fingerprint === "string"
      && typeof value.scheduledAt === "number" && Number.isFinite(value.scheduledAt)
      && value.scheduledAt >= 0 && value.scheduledAt <= now
      ? { fingerprint: value.fingerprint, scheduledAt: value.scheduledAt } : null;
    if (prior) reservations[job.id] = prior;
    if (!prior || prior.fingerprint !== hash || now - prior.scheduledAt >= ttlMs) {
      due.push({ job, hash, scheduledAt: prior?.scheduledAt ?? -1, priority: !prior ? 0 : prior.fingerprint !== hash ? 1 : 2 });
    }
  }
  due.sort((left, right) => left.priority - right.priority || left.scheduledAt - right.scheduledAt);
  const selected = due.slice(0, Math.max(0, Math.min(limit, EARLY_CAREER_RADAR_DETAIL_BUDGET)));
  for (const { job, hash } of selected) reservations[job.id] = { fingerprint: hash, scheduledAt: now };
  return {
    urls: new Set(selected.map(({ job }) => earlyCareerRadarDetailUrl(job.id))),
    state: { version: 1, reservations },
    deferred: due.length - selected.length,
  };
}
