import "../src/config/env.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveSettings } from "../src/config/settings.js";
import { INTERN_LIST_SOURCE_URL } from "../src/config/internListSource.js";
import { InternListAdapter } from "../src/crawler/adapters/internList.js";
import { HttpClient } from "../src/crawler/http.js";
import { RobotsManager } from "../src/crawler/robots.js";
import type { RawJob } from "../src/domain/types.js";
import { extractJobs } from "../src/extractors/index.js";
import { Logger } from "../src/utils/logger.js";
import { isHttpUrl, safeCanonicalizeUrl } from "../src/utils/url.js";

/** Export observed Apply links independently of the scout's eligibility filters. */
export async function writeInternListLinks(outputDirectory: string, jobs: RawJob[]): Promise<number> {
  const byUrl = new Map<string, RawJob>();
  for (const job of jobs) {
    const url = job.applicationUrl && isHttpUrl(job.applicationUrl) ? safeCanonicalizeUrl(job.applicationUrl) : null;
    if (!url) continue;
    const prior = byUrl.get(url);
    if (!prior || job.sourceProvider === "intern-list-html") byUrl.set(url, job);
  }
  const links = [...byUrl].sort(([a], [b]) => a.localeCompare(b)).map(([applicationUrl, job]) => ({
    title: job.title ?? "", company: job.company ?? "", locations: job.locations ?? [],
    postingUrl: job.postingUrl, applicationUrl, jobId: job.jobId ?? "", sourceProvider: job.sourceProvider,
  }));
  const quote = (value: string): string => `"${value.replace(/"/gu, '""')}"`;
  const csv = [
    ["title", "company", "locations", "posting_url", "application_url", "job_id", "source_provider"],
    ...links.map((job) => [job.title, job.company, job.locations.join("; "), job.postingUrl, job.applicationUrl, job.jobId, job.sourceProvider]),
  ].map((row) => row.map(quote).join(",")).join("\r\n");
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(resolve(outputDirectory, "job-links.json"), JSON.stringify(links, null, 2));
  await writeFile(resolve(outputDirectory, "job-links.csv"), `${csv}\r\n`);
  await writeFile(resolve(outputDirectory, "application-links.txt"), links.map((job) => job.applicationUrl).join("\n") + (links.length ? "\n" : ""));
  return links.length;
}

export async function crawlInternList(): Promise<void> {
  const argument = (name: string): string | undefined => {
    const index = process.argv.indexOf(name);
    if (index < 0) return undefined;
    const value = process.argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${name} requires a value.`);
    return value;
  };
  const requestedMax = argument("--max-detail-pages");
  const maxDetailPages = requestedMax === undefined ? 10_000 : Number(requestedMax);
  if (!Number.isSafeInteger(maxDetailPages) || maxDetailPages < 0) throw new Error("--max-detail-pages must be a nonnegative integer.");
  const outputDirectory = resolve(argument("--output-dir") ?? "output/intern-list-public");
  // An explicit cache directory keeps standalone evidence separate from live data.
  const cacheDirectory = argument("--cache-dir");
  const settings = resolveSettings({ ...(cacheDirectory ? { outputDirectory: cacheDirectory } : {}),
    ...(process.argv.includes("--fresh") ? { cacheTtlMs: 0 } : {}), perHostDelayMs: 100, retryCount: 1 });
  const logger = new Logger("info");
  const http = new HttpClient(settings, logger);
  const robots = new RobotsManager(settings.userAgent, settings.readTimeoutMs, logger, http);
  http.attachRobotsPolicy((url) => robots.check(url));
  const result = await new InternListAdapter(http, logger, { maxDetailPages, useApi: false }).collect(INTERN_LIST_SOURCE_URL);
  const jobs = result.snapshots.flatMap(extractJobs);
  await mkdir(outputDirectory, { recursive: true });
  const { snapshots: _snapshots, incompleteJobs, ...inventory } = result;
  void _snapshots;
  await writeFile(resolve(outputDirectory, "inventory.json"), JSON.stringify({ checkedAt: new Date().toISOString(), sourceUrl: INTERN_LIST_SOURCE_URL, ...inventory }, null, 2));
  await writeFile(resolve(outputDirectory, "jobs.json"), JSON.stringify(jobs, null, 2));
  await writeFile(resolve(outputDirectory, "incomplete-jobs.json"), JSON.stringify(incompleteJobs ?? [], null, 2));
  const applicationLinks = await writeInternListLinks(outputDirectory, jobs);
  console.log(JSON.stringify({ outputDirectory, jobs: jobs.length, applicationLinks, incompleteJobs: incompleteJobs?.length ?? 0, detailPages: result.inventoryParts?.find((part) => part.id === "details"), tabs: result.inventoryParts?.filter((part) => part.kind === "tab").length, coverageComplete: result.inventoryComplete, failures: result.failures.length }, null, 2));
  if (result.snapshots.length === 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  crawlInternList().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
}
