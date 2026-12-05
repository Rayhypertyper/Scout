import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import { levelsFyiSourceUrl } from "../config/levelsFyiSource.js";
import type { RawJob } from "../domain/types.js";
import { sha256 } from "../utils/hash.js";
import { canonicalizeUrl } from "../utils/url.js";
import { levelsFyiPostingUrl, type LevelsFyiInventory, type LevelsFyiListing } from "./levelsFyi.js";
import { levelsFyiPostingDay } from "./levelsFyiBrowser.js";

export const LEVELS_FYI_CAPTURE_FILENAME = "levels-fyi-browser-capture.json";

const CaptureSchema = z.object({
  sourceUrl: z.url(), capturedAt: z.iso.datetime(), expectedCount: z.number().int().min(0).max(5_000),
  complete: z.literal(true), failures: z.array(z.unknown()).length(0),
  jobs: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/i), company: z.string().trim().min(1), title: z.string().trim().min(1),
    location: z.string().trim().min(1), age: z.string().min(1), postingUrl: z.url(),
    applicationUrl: z.url(), description: z.string().trim().min(80), capturedAt: z.iso.datetime(),
  })).max(5_000),
});

/** Recent, complete public-browser evidence is a cache, never an indefinite substitute for a refresh. */
export class LevelsFyiCaptureClient {
  public readonly pages = 0;
  public readonly attempts = 0;
  public readonly httpStatus = null;
  public readonly rootSucceeded = true;
  public readonly retrievalUrls: string[];
  public readonly capturedAt: string;
  private readonly listings: LevelsFyiListing[];
  private readonly details = new Map<string, RawJob>();
  private readonly detailDates = new Map<string, string>();

  public constructor(capture: z.infer<typeof CaptureSchema>) {
    this.capturedAt = capture.capturedAt;
    this.retrievalUrls = [capture.sourceUrl];
    this.listings = capture.jobs.map((job) => {
      const location = job.location.split("·")[0]!.trim();
      const applicationUrl = canonicalizeUrl(job.applicationUrl);
      const postingDate = levelsFyiPostingDay(job.age, new Date(job.capturedAt));
      this.details.set(job.id, { company: job.company, title: job.title, locations: [location],
        description: job.description, applicationUrl, postingDate, postingUrl: levelsFyiPostingUrl(job.id),
        jobId: job.id, sourceProvider: "levels-fyi" });
      this.detailDates.set(job.id, job.capturedAt);
      return { id: job.id, company: job.company, companySlug: "", title: job.title, locations: [location], applicationUrl,
        postingDate, expiryDate: null, fingerprint: sha256(JSON.stringify({ id: job.id, company: job.company, title: job.title, location, applicationUrl, descriptionHash: sha256(job.description) })) };
    }).toSorted((a, b) => b.postingDate.localeCompare(a.postingDate) || a.id.localeCompare(b.id));
  }

  public async inventory(): Promise<LevelsFyiInventory> {
    return { listings: this.listings, totalMatchingJobs: this.listings.length, complete: true };
  }

  public async detail(item: LevelsFyiListing): Promise<RawJob> {
    const detail = this.details.get(item.id);
    if (!detail) throw new Error("Levels.fyi capture omitted the requested detail.");
    return detail;
  }

  public detailVerifiedAt(id: string): string {
    const verifiedAt = this.detailDates.get(id);
    if (!verifiedAt) throw new Error("Levels.fyi capture omitted the requested detail timestamp.");
    return verifiedAt;
  }
}

export function parseLevelsFyiCapture(value: unknown, sourceUrl: string, ttlMs: number, now = Date.now()): LevelsFyiCaptureClient | null {
  const parsed = CaptureSchema.safeParse(value);
  if (!parsed.success) return null;
  const capture = parsed.data;
  const fresh = (date: string): boolean => now >= Date.parse(date) && now - Date.parse(date) < ttlMs;
  if (levelsFyiSourceUrl(capture.sourceUrl) !== levelsFyiSourceUrl(sourceUrl) || !fresh(capture.capturedAt)
    || capture.jobs.length !== capture.expectedCount || new Set(capture.jobs.map(({ id }) => id)).size !== capture.expectedCount) return null;
  for (const job of capture.jobs) {
    const application = new URL(job.applicationUrl);
    if (!fresh(job.capturedAt) || Date.parse(job.capturedAt) > Date.parse(capture.capturedAt)
      || !/^https?:$/.test(application.protocol) || /(?:^|\.)levels\.fyi$/i.test(application.hostname)
      || canonicalizeUrl(job.postingUrl) !== canonicalizeUrl(levelsFyiPostingUrl(job.id))) return null;
  }
  try { return new LevelsFyiCaptureClient(capture); } catch { return null; }
}

export async function loadLevelsFyiCapture(outputDirectory: string, sourceUrl: string, ttlMs: number): Promise<LevelsFyiCaptureClient | null> {
  try {
    const content = await readFile(join(outputDirectory, LEVELS_FYI_CAPTURE_FILENAME), "utf8");
    return parseLevelsFyiCapture(JSON.parse(content) as unknown, sourceUrl, ttlMs);
  } catch { return null; }
}
