import "../src/config/env.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { INTERN_LIST_SOURCE_URL } from "../src/config/internListSource.js";
import { resolveSettings } from "../src/config/settings.js";
import { discoverInternListTabs, internListEndpoint } from "../src/crawler/adapters/internList.js";
import { collectInternListFeed } from "../src/crawler/internListFeed.js";
import { RobotsManager } from "../src/crawler/robots.js";
import type { RawJob } from "../src/domain/types.js";
import { extractJobrightJobRecords } from "../src/extractors/jobright.js";
import { Logger } from "../src/utils/logger.js";
import { writeInternListLinks } from "./crawl-intern-list.js";

/** Explicit recovery command for the formerly unavailable public mini-sites API. */
export async function crawlInternListApi(): Promise<void> {
  const outputIndex = process.argv.indexOf("--output-dir");
  const outputArgument = outputIndex < 0 ? "output/intern-list-api" : process.argv[outputIndex + 1];
  if (!outputArgument || outputArgument.startsWith("--")) throw new Error("--output-dir requires a value.");
  const outputDirectory = resolve(outputArgument);
  await mkdir(resolve(outputDirectory, "feeds"), { recursive: true });
  const settings = resolveSettings();
  const robots = new RobotsManager(settings.userAgent, 20_000, new Logger("error"));
  let nextRequestAt = 0;
  const request = async (url: string, body?: unknown): Promise<string> => {
    const policy = await robots.check(url);
    if (!policy.allowed) throw new Error(`Disallowed by robots.txt: ${url}`);
    for (let attempt = 0; ; attempt += 1) {
      const pause = Math.max(0, nextRequestAt - Date.now());
      if (pause) await new Promise((done) => setTimeout(done, pause));
      nextRequestAt = Date.now() + Math.max(200, policy.crawlDelayMs ?? 0);
      try {
        const response = await fetch(url, {
          method: body === undefined ? "GET" : "POST", redirect: "error",
          headers: { "user-agent": settings.userAgent, accept: body === undefined ? "text/html" : "application/json",
            ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (attempt < 2 && (response.status === 429 || response.status >= 500)) {
            const retry = response.headers.get("retry-after");
            const retryMs = retry && Number.isFinite(Number(retry)) ? Number(retry) * 1_000 : retry ? Date.parse(retry) - Date.now() : 1_000 * (attempt + 1);
            nextRequestAt = Date.now() + Math.max(1_000, Number.isFinite(retryMs) ? retryMs : 1_000);
            continue;
          }
          throw new Error(`HTTP ${response.status} for ${url}`);
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error(`Empty response body for ${url}`);
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 48_000_000) { await reader.cancel(); throw new Error(`Response exceeds 48 MB: ${url}`); }
          chunks.push(chunk.value);
        }
        return Buffer.concat(chunks).toString("utf8");
      } catch (error) {
        if (attempt >= 2) throw error;
        nextRequestAt = Math.max(nextRequestAt, Date.now() + 1_000 * (attempt + 1));
      }
    }
  };
  const root = await request(INTERN_LIST_SOURCE_URL);
  await writeFile(resolve(outputDirectory, "root.html"), root);
  const tabs = discoverInternListTabs(root);
  if (!tabs.some((tab) => tab.country === "us") || !tabs.some((tab) => tab.country === "ca")) throw new Error("Could not discover both U.S. and Canada tabs.");
  const jobs = new Map<string, RawJob>();
  const feeds = [];
  const startedAt = new Date().toISOString();
  for (const tab of tabs) {
    try {
      const inventory = await collectInternListFeed(async (position, count) =>
        JSON.parse(await request(internListEndpoint(position, count), { category: tab.category })) as unknown);
      const extracted = extractJobrightJobRecords({ result: { jobList: inventory.jobs } });
      for (const job of extracted) jobs.set(job.jobId ?? job.postingUrl, job);
      const { jobs: records, ...counts } = inventory;
      await writeFile(resolve(outputDirectory, "feeds", `${tab.category.replaceAll(":", "-")}.json`), JSON.stringify({ category: tab.category, ...counts, jobList: records }));
      feeds.push({ category: tab.category, country: tab.country, embeddedUrl: tab.embeddedUrl, ...counts,
        uniqueIds: records.length, extractedJobs: extracted.length, complete: counts.complete && extracted.length === records.length });
      console.log(`${tab.category}: ${records.length}/${inventory.total} unique IDs; ${inventory.complete ? "complete" : "INCOMPLETE"}`);
    } catch (error) {
      feeds.push({ category: tab.category, country: tab.country, embeddedUrl: tab.embeddedUrl, complete: false, error: String(error) });
      console.error(`${tab.category}: ${String(error)}`);
    }
    // Persist progress after every feed so an interrupted run retains usable links.
    await writeFile(resolve(outputDirectory, "jobs.json"), JSON.stringify([...jobs.values()], null, 2));
    await writeFile(resolve(outputDirectory, "inventory.json"), JSON.stringify({ startedAt, checkedAt: new Date().toISOString(),
      sourceUrl: INTERN_LIST_SOURCE_URL, complete: feeds.length === tabs.length && feeds.every((feed) => feed.complete),
      discoveredTabs: tabs.length, processedTabs: feeds.length, uniqueJobs: jobs.size, feeds }, null, 2));
  }
  const applicationLinks = await writeInternListLinks(outputDirectory, [...jobs.values()]);
  const complete = feeds.length === tabs.length && feeds.every((feed) => feed.complete);
  console.log(JSON.stringify({ outputDirectory, uniqueJobs: jobs.size, applicationLinks, tabs: tabs.length, complete }, null, 2));
  if (!complete) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  crawlInternListApi().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
}
