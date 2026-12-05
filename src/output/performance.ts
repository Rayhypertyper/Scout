import type { LatencyAggregate, ProfilerSnapshot } from "../observability/profiler.js";

type UnknownRecord = Record<string, unknown>;

/** Values accepted by the formatter, including a CrawlResult with an optional
 * `performance`, `profiling`, `metrics`, or `observability` property attached
 * by the integration layer. */
export type PerformanceReportInput = ProfilerSnapshot | Partial<ProfilerSnapshot> | UnknownRecord | null | undefined;

const COUNTER_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["urlsDiscovered", "URLs discovered"],
  ["urlsFetched", "URLs fetched"],
  ["httpRequests", "HTTP requests"],
  ["browserNavigations", "Browser navigations"],
  ["cacheHits", "Cache hits"],
  ["unchangedSkips", "Unchanged skipped"],
  ["duplicates", "Duplicates skipped"],
  ["duplicateListingsSkipped", "Duplicates skipped"],
  ["irrelevant", "Irrelevant skipped"],
  ["irrelevantListingsSkipped", "Irrelevant skipped"],
  ["detailPages", "Detail pages fetched"],
  ["detailPagesFetched", "Detail pages fetched"],
  ["successfulJobs", "Successful jobs"],
  ["failedSources", "Failed sources"],
  ["retries", "Retries"],
];

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function metricValue(record: UnknownRecord, key: string): number | null {
  const direct = numberValue(record[key]);
  if (direct !== null) return direct;
  const counters = asRecord(record.counters) ?? asRecord(record.metrics);
  return counters ? numberValue(counters[key]) : null;
}

function unwrapInput(input: PerformanceReportInput): UnknownRecord | null {
  const record = asRecord(input);
  if (!record) return null;
  for (const key of ["performance", "profiling", "profile", "observability", "metrics"]) {
    const nested = asRecord(record[key]);
    if (nested) return { ...record, ...nested };
  }
  return record;
}

function duration(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)} s`;
  const seconds = Math.round(value / 1_000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function fixed(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "n/a" : value.toFixed(value >= 100 ? 0 : 1);
}

function aggregateRecord(value: unknown): LatencyAggregate | null {
  const record = asRecord(value);
  if (!record) return null;
  const count = numberValue(record.count);
  if (count === null) return null;
  return {
    count,
    totalMs: numberValue(record.totalMs) ?? numberValue(record.sumMs) ?? 0,
    sumMs: numberValue(record.sumMs) ?? numberValue(record.totalMs) ?? 0,
    minMs: numberValue(record.minMs) ?? 0,
    maxMs: numberValue(record.maxMs) ?? 0,
    meanMs: numberValue(record.meanMs) ?? numberValue(record.averageMs) ?? 0,
    averageMs: numberValue(record.averageMs) ?? numberValue(record.meanMs) ?? 0,
    p50Ms: numberValue(record.p50Ms),
    p95Ms: numberValue(record.p95Ms),
    samplesRetained: numberValue(record.samplesRetained) ?? 0,
    sampled: record.sampled === true,
    ...(Array.isArray(record.samples) ? { samples: record.samples.filter((item): item is number => typeof item === "number" && Number.isFinite(item)) } : {}),
  };
}

function aggregateMap(value: unknown): Array<[string, LatencyAggregate]> {
  const record = asRecord(value);
  if (!record) return [];
  return Object.entries(record)
    .map(([key, item]) => [key, aggregateRecord(item)] as const)
    .filter((entry): entry is [string, LatencyAggregate] => entry[1] !== null)
    .sort(([left], [right]) => left.localeCompare(right));
}

/**
 * Render a compact report. Empty/legacy CrawlResults produce an empty string,
 * allowing callers to add this to existing output without changing it.
 */
export function formatPerformanceReport(input: PerformanceReportInput): string {
  const record = unwrapInput(input);
  if (!record) return "";
  const runtime = metricValue(record, "totalRuntimeMs") ?? metricValue(record, "durationMs") ?? metricValue(record, "runtimeMs");
  const counters = asRecord(record.counters) ?? asRecord(record.metrics);
  const operationMap = record.operations ?? record.perOperation;
  const domainMap = record.domains ?? record.perDomain;
  const operations = aggregateMap(operationMap);
  const domains = aggregateMap(domainMap);
  const hasCounter = counters ? Object.values(counters).some((value) => numberValue(value) !== null && Number(value) !== 0) : false;
  if (runtime === null && operations.length === 0 && domains.length === 0 && !hasCounter) return "";

  const lines: string[] = ["PERFORMANCE"];
  if (runtime !== null) lines.push(`Total runtime: ${duration(runtime)}`);
  const emittedLabels = new Set<string>();
  for (const [key, label] of COUNTER_LABELS) {
    if (emittedLabels.has(label)) continue;
    const value = metricValue(record, key);
    if (value === null) continue;
    emittedLabels.add(label);
    lines.push(`${label}: ${Math.round(value)}`);
  }
  if (operations.length > 0) {
    lines.push("Operation latency (count | p50 | p95):");
    for (const [name, aggregate] of operations) {
      lines.push(`  ${name}: ${aggregate.count} | ${fixed(aggregate.p50Ms)} ms | ${fixed(aggregate.p95Ms)} ms`);
    }
  }
  if (domains.length > 0) {
    lines.push("Domain latency (count | p50 | p95):");
    for (const [name, aggregate] of domains) {
      lines.push(`  ${name}: ${aggregate.count} | ${fixed(aggregate.p50Ms)} ms | ${fixed(aggregate.p95Ms)} ms`);
    }
  }
  const dropped = ["droppedSpans", "droppedDomains", "droppedSources", "droppedOperations"]
    .map((key) => [key, metricValue(record, key)] as const)
    .filter((entry): entry is [string, number] => entry[1] !== null && entry[1] > 0);
  if (dropped.length > 0) lines.push(`Bounded samples: ${dropped.map(([key, value]) => `${key}=${Math.round(value)}`).join(", ")}`);
  return lines.join("\n");
}

export function printPerformanceReport(input: PerformanceReportInput, print: (line?: string) => void = console.log): void {
  const report = formatPerformanceReport(input);
  if (report) print(`\n${report}`);
}

/** Extract the optional metrics payload from a CrawlResult-like object. */
export function readPerformanceSnapshot(input: PerformanceReportInput): PerformanceReportInput {
  return unwrapInput(input);
}
