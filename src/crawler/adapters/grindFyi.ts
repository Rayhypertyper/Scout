import { GRIND_FYI_MAX_LISTINGS, GRIND_FYI_SOURCE_URL, isGrindFyiSource } from "../../config/grindFyiSource.js";
import { CrawlCancelledError, CrawlDeadlineExceededError, SourceStalledError, currentSourceAbortSignal, throwIfAborted } from "../../domain/cancellation.js";
import { extractGrindFyiInventory } from "../../extractors/grindFyi.js";
import { HttpRequestError, type HttpClient } from "../http.js";
import { snapshotFromHttp } from "../staticAdapters.js";
import { adapterFailure, type SourceAdapter, type SourceAdapterResult } from "./types.js";

export class GrindFyiAdapter implements SourceAdapter {
  public readonly name = "Grind.fyi Canada";
  public readonly strategy = "direct_http" as const;
  public constructor(private readonly http: HttpClient) {}
  public canHandle(sourceUrl: string): boolean { return isGrindFyiSource(sourceUrl); }

  public async collect(sourceUrl: string): Promise<SourceAdapterResult> {
    const base = {
      strategy: this.strategy,
      retrievalMethod: "Grind.fyi server-rendered live feed HTTP",
      retrievalUrls: [GRIND_FYI_SOURCE_URL],
      inventoryComplete: false,
      maxRawListings: GRIND_FYI_MAX_LISTINGS,
      notes: ["Grind.fyi exposes only the 100 newest postings; jobs leaving this capped feed are retained. Application redirect headers are resolved separately for posting identity; employer pages are not fetched."],
    };
    let attempts = 0;
    let httpStatus: number | null = null;
    try {
      // Owner-authorized exception for this exact public listing only. Grind's
      // Disallow: /j also matches /jobs; redirects/applications are not crawled.
      const response = await this.http.get(GRIND_FYI_SOURCE_URL, {
        cache: true, revalidate: true, respectRobots: false,
        allowedRedirectOrigins: ["https://grind.fyi"],
      });
      attempts = response.attempts;
      httpStatus = response.status;
      const snapshot = snapshotFromHttp(response);
      const inventory = extractGrindFyiInventory(snapshot);
      if (!inventory.valid || (inventory.rowCount > 0 && inventory.jobs.length === 0)) {
        throw new HttpRequestError("Grind.fyi did not expose a valid Canadian internship initialDocs inventory.", httpStatus, Math.max(0, attempts - 1), "parse_error");
      }
      const failures = inventory.invalidRows > 0
        ? [adapterFailure(sourceUrl, GRIND_FYI_SOURCE_URL,
          new HttpRequestError(`${inventory.invalidRows} Grind.fyi feed row(s) lacked valid listing fields.`, httpStatus, 0, "parse_error"), httpStatus)]
        : [];
      return {
        ...base, snapshots: [{ ...snapshot, links: [] }], attempts, httpStatus, failures,
        retrievalComplete: inventory.invalidRows === 0,
        notes: [...base.notes, `Retrieved ${inventory.rowCount} current feed rows; ${inventory.jobs.length} valid and ${inventory.invalidRows} invalid. Retrieval of this capped feed is separate from historical coverage.`],
        inventoryCount: inventory.rowCount, detailPagesFetched: 0,
        inventoryParts: [{ id: "grind-fyi-canada-internships", kind: "listing_pages", url: GRIND_FYI_SOURCE_URL,
          country: "ca", inventoryCount: inventory.rowCount, retrievedCount: inventory.jobs.length, complete: false, notes: base.notes }],
      };
    } catch (error) {
      throwIfAborted(currentSourceAbortSignal());
      if (error instanceof CrawlCancelledError || error instanceof CrawlDeadlineExceededError || error instanceof SourceStalledError) throw error;
      const status = error instanceof HttpRequestError ? error.statusCode : httpStatus;
      return { ...base, snapshots: [], attempts: attempts || (error instanceof HttpRequestError ? error.attempts + 1 : 1),
        httpStatus: status, failures: [adapterFailure(sourceUrl, GRIND_FYI_SOURCE_URL, error, status)] };
    }
  }
}
