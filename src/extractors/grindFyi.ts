import { load } from "cheerio";
import { z } from "zod";

import { GRIND_FYI_MAX_LISTINGS, GRIND_FYI_METADATA_ONLY_NOTE, GRIND_FYI_PAGE_ID, GRIND_FYI_SOURCE_URL, isGrindFyiSource } from "../config/grindFyiSource.js";
import type { PageSnapshot, RawJob } from "../domain/types.js";
import { sha256 } from "../utils/hash.js";

const documentSchema = z.object({ page: z.string(), items: z.array(z.unknown()) });
const rowSchema = z.looseObject({
  t: z.string().regex(/^[A-Za-z0-9_-]{1,2048}$/),
  company: z.string().trim().min(1),
  title: z.string().trim().min(1),
  location: z.string().trim().min(1),
  level: z.literal("intern"),
});

export interface GrindFyiInventory {
  jobs: RawJob[];
  valid: boolean;
  rowCount: number;
  invalidRows: number;
}

/** Read a JSON array from the Flight text without executing page JavaScript. */
function initialDocuments(payload: string): unknown {
  const marker = /"initialDocs"\s*:\s*(\[)/.exec(payload);
  if (!marker) return null;
  const start = marker.index + marker[0].length - 1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < payload.length; index += 1) {
    const character = payload[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(payload.slice(start, index + 1)) as unknown; } catch { return null; }
      }
    }
  }
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function timestamp(value: unknown): string {
  const valueText = text(value);
  return /^\d{4}-\d{2}-\d{2}T/.test(valueText) && Number.isFinite(Date.parse(valueText)) ? valueText : "";
}

function salary(row: Record<string, unknown>): string {
  const amount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const minimum = amount(row.salary_min);
  const maximum = amount(row.salary_max);
  const currency = text(row.salary_currency);
  const period = text(row.salary_period);
  if ((minimum === null && maximum === null) || !/^[A-Z]{3}$/.test(currency)) return "";
  const range = minimum !== null && maximum !== null
    ? minimum === maximum ? String(minimum) : `${minimum}–${maximum}`
    : minimum !== null ? `from ${minimum}` : `up to ${maximum!}`;
  return `${currency} ${range}${period ? ` / ${period}` : ""}`;
}

export function extractGrindFyiInventory(snapshot: PageSnapshot): GrindFyiInventory {
  const invalid: GrindFyiInventory = { jobs: [], valid: false, rowCount: 0, invalidRows: 0 };
  if (!isGrindFyiSource(snapshot.url)) return invalid;
  const $ = load(snapshot.html);
  const chunks: string[] = [];
  $("script").each((_index, element) => {
    const call = /^\s*self\.__next_f\.push\((\[[\s\S]*\])\)\s*;?\s*$/.exec($(element).text());
    if (!call) return;
    try {
      const chunk: unknown = JSON.parse(call[1]!);
      if (Array.isArray(chunk) && chunk[0] === 1 && typeof chunk[1] === "string") chunks.push(chunk[1]);
    } catch { /* A malformed script never becomes executable input. */ }
  });
  // Next can split a record in the middle of a JSON string across scripts.
  const documents = z.array(documentSchema).safeParse(initialDocuments(chunks.join("")));
  if (!documents.success) return invalid;
  const selected = documents.data.filter(({ page }) => page === GRIND_FYI_PAGE_ID);
  if (selected.length !== 1) return invalid;
  const rows = selected[0]!.items;
  if (rows.length > GRIND_FYI_MAX_LISTINGS) return { ...invalid, rowCount: rows.length };

  const jobs: RawJob[] = [];
  let invalidRows = 0;
  for (const value of rows) {
    const parsed = rowSchema.safeParse(value);
    if (!parsed.success) { invalidRows += 1; continue; }
    const row = parsed.data;
    const applicationUrl = new URL("https://grind.fyi/j");
    applicationUrl.searchParams.set("t", row.t);
    const compensation = salary(row);
    const workplace = text(row.workplace);
    const sponsorship = text(row.sponsorship);
    const firstSeen = timestamp(row.first_seen_utc);
    const extracted = timestamp(row.extracted_at_utc);
    const description = [
      `Role: ${row.title}.`, `Company: ${row.company}.`, `Location: ${row.location}.`,
      "Source-listed level: intern.",
      workplace === "mixed" ? "Workplace: hybrid." : ["remote", "hybrid", "onsite"].includes(workplace) ? `Workplace: ${workplace}.` : "",
      sponsorship === "no" ? "Visa sponsorship is not available."
        : sponsorship === "yes" ? "Visa sponsorship is available."
          : sponsorship === "case-by-case" ? "Visa sponsorship is considered case by case." : "",
      compensation ? `Salary: ${compensation}.` : "",
      firstSeen ? `First detected by Grind: ${firstSeen}.` : "",
      extracted ? `Source extracted: ${extracted}.` : "",
      `Listing data source: grind.fyi (${GRIND_FYI_SOURCE_URL}).`,
      GRIND_FYI_METADATA_ONLY_NOTE,
    ].filter(Boolean).join("\n");
    jobs.push({
      company: row.company, title: row.title,
      locations: row.location.split(/\s*;\s*/).filter(Boolean),
      description,
      // Shared with the Grind GitHub list so the same redirect merges across sources.
      jobId: `grind:${sha256(row.t).slice(0, 24)}`,
      applicationUrl: applicationUrl.toString(), postingUrl: applicationUrl.toString(),
      ...(compensation ? { salary: compensation } : {}),
      sourceProvider: "grind-canada",
    });
  }
  return { jobs, valid: true, rowCount: rows.length, invalidRows };
}
