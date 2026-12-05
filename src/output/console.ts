import type { CrawlResult, PersistedRunResult } from "../domain/types.js";
import type { Internship } from "../domain/schemas.js";
import { truncate } from "../utils/text.js";
import { redactSensitiveUrl } from "../utils/url.js";
import { formatPerformanceReport } from "./performance.js";

function printList(label: string, values: string[]): void {
  if (values.length === 0) return;
  console.log(`${label}:`);
  for (const value of values) console.log(`- ${truncate(value, 180)}`);
}

function printInternship(internship: Internship, index: number): void {
  console.log(`\n${index + 1}. ${internship.company}`);
  console.log(internship.title);
  console.log(internship.location.join(" | ") || "Location not stated");
  console.log(`Relevance: ${internship.relevanceScore}/100 (${internship.categories.join(", ")})`);
  printList("Required", internship.requiredQualifications);
  printList("Preferred", internship.preferredQualifications);
  console.log(`Apply: ${internship.applicationUrl}`);
  console.log(`Found through: ${internship.sources.map(redactSensitiveUrl).join(" | ")}`);
}

function formatDurationMs(value: number | undefined): string {
  if (!Number.isFinite(value) || value === undefined) return "n/a";
  if (value < 1000) return `${Math.round(value)} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
  const totalSeconds = Math.round(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
}

export function printConsoleSummary(crawl: CrawlResult, persisted: PersistedRunResult, displayed: Internship[]): void {
  console.log("\n========================================");
  console.log("INTERNSHIP SCOUT");
  console.log("========================================\n");
  console.log(`Sources provided: ${crawl.sourcesRequested}`);
  console.log(`Sources successfully scanned: ${crawl.sourcesSuccessful}`);
  console.log(`Sources partially scanned: ${crawl.sourcesPartiallyCompleted}`);
  console.log(`Sources failed: ${crawl.sourcesFailed}`);
  console.log(`Pages visited: ${crawl.pagesVisited}`);
  console.log(`Potential postings inspected: ${crawl.potentialPostingsInspected}`);
  console.log(`Internships discovered: ${crawl.jobsDiscovered ?? crawl.jobs.length}`);
  console.log(`New internships: ${persisted.counts.NEW}`);
  console.log(`Updated internships: ${persisted.counts.UPDATED}`);
  console.log(`Unchanged internships: ${persisted.counts.UNCHANGED}`);
  console.log(`Closed internships: ${persisted.counts.REMOVED_OR_CLOSED}`);
  console.log(`Failed pages: ${crawl.failures.length}`);

  console.log("\nSOURCE HEALTH");
  console.log("SOURCE | DURATION | STATUS | METHOD | JOBS | DIRECT LINKS | ATTEMPTS");
  for (const result of crawl.sourceResults) {
    console.log([
      redactSensitiveUrl(result.sourceUrl),
      formatDurationMs(result.durationMs),
      result.status ?? (result.completed ? "success" : "source_unavailable"),
      result.retrievalMethod ?? "configured_url",
      result.jobsDiscovered ?? result.jobs.length,
      result.directApplicationLinks ?? 0,
      result.attempts ?? 0,
    ].join(" | "));
    for (const note of result.coverageNotes ?? []) console.log(`  note: ${truncate(note, 220)}`);
  }

  // Profiling is optional while the crawler workstreams are integrated. Keep
  // legacy output byte-for-byte equivalent when no metrics payload is present.
  const crawlRecord = crawl as unknown as Record<string, unknown>;
  const performanceReport = formatPerformanceReport(crawlRecord);
  if (performanceReport) console.log(`\n${performanceReport}`);

  const newJobs = displayed.filter(({ lifecycleStatus }) => lifecycleStatus === "NEW");
  const updatedJobs = displayed.filter(({ lifecycleStatus }) => lifecycleStatus === "UPDATED");
  if (newJobs.length > 0) {
    console.log("\nNEW INTERNSHIPS");
    newJobs.forEach(printInternship);
  }
  if (updatedJobs.length > 0) {
    console.log("\nUPDATED INTERNSHIPS");
    updatedJobs.forEach(printInternship);
  }
  if (displayed.length === 0) console.log("\nNo internships matched the active filters.");
}
