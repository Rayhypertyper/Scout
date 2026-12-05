import { GRIND_FYI_USA_INTERNSHIPS_PAGE, GRIND_FYI_USA_README_URL, GRIND_FYI_USA_MAX_LISTINGS, isGrindFyiUsaSource } from "../../config/grindFyiUsaSource.js";
import { currentSourceAbortSignal, throwIfAborted } from "../../domain/cancellation.js";
import { extractGrindFyiUsaReadme } from "../../extractors/publicBoards.js";
import { HttpRequestError, type HttpClient, type HttpResponseSnapshot } from "../http.js";
import { snapshotFromHttp } from "../staticAdapters.js";
import { adapterFailure, type SourceAdapter, type SourceAdapterResult } from "./types.js";

const COVERAGE_NOTE = "Grind publishes up to 100 recent USA software internships in this daily feed. Jobs leaving this window are retained. Published application links may redirect through Grind.";

export class GrindFyiUsaAdapter implements SourceAdapter {
  public readonly name = "Grind.fyi USA";
  public readonly strategy = "direct_http" as const;
  public constructor(private readonly http: HttpClient) {}
  public canHandle(sourceUrl: string): boolean { return isGrindFyiUsaSource(sourceUrl); }

  public async collect(sourceUrl: string): Promise<SourceAdapterResult> {
    const base = {
      strategy: this.strategy,
      retrievalMethod: "Grind.fyi USA official daily GitHub README",
      retrievalUrls: [GRIND_FYI_USA_README_URL],
      inventoryComplete: false,
      maxRawListings: GRIND_FYI_USA_MAX_LISTINGS,
      notes: [COVERAGE_NOTE],
    };
    let response: HttpResponseSnapshot | undefined;
    try {
      response = await this.http.get(GRIND_FYI_USA_README_URL, {
        cache: true, revalidate: true, allowedRedirectOrigins: [],
      });
      const snapshot = { ...snapshotFromHttp(response), requestedUrl: sourceUrl, text: response.body, links: [] };
      const inventory = extractGrindFyiUsaReadme(snapshot.text);
      const skippedRows = inventory.rowCount - inventory.jobs.length;
      return {
        ...base, snapshots: [snapshot], retrievalUrls: [response.url],
        attempts: response.attempts, httpStatus: response.status,
        retrievalComplete: true,
        notes: [COVERAGE_NOTE, `Source feed generated: ${inventory.generatedAt}.`,
          ...(skippedRows ? [`${skippedRows} listing rows lacked usable employer, location, or application details.`] : [])], failures: [],
        inventoryCount: inventory.rowCount, detailPagesFetched: 0,
        inventoryParts: [{
          id: GRIND_FYI_USA_INTERNSHIPS_PAGE, kind: "listing_pages", url: GRIND_FYI_USA_README_URL,
          country: "us", category: "software", inventoryCount: inventory.rowCount,
          retrievedCount: inventory.rowCount, complete: true, notes: [COVERAGE_NOTE],
        }],
      };
    } catch (error) {
      throwIfAborted(currentSourceAbortSignal());
      const status = response?.status ?? (error instanceof HttpRequestError ? error.statusCode : null);
      const failure = adapterFailure(sourceUrl, GRIND_FYI_USA_README_URL, error, status);
      if (response) failure.errorType = "parse_error";
      return {
        ...base, snapshots: [], attempts: response?.attempts ?? (error instanceof HttpRequestError ? error.attempts + 1 : 1),
        httpStatus: status, notes: [COVERAGE_NOTE, failure.message], failures: [failure],
      };
    }
  }
}
