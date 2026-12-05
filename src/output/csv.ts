import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Internship } from "../domain/schemas.js";
import { sanitizeInternshipForExport } from "./sanitize.js";

function csvCell(value: unknown): string {
  const text = value === null || value === undefined
    ? ""
    : Array.isArray(value)
      ? value.join(" | ")
      : typeof value === "object"
        ? JSON.stringify(value)
        : typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "boolean" || typeof value === "bigint"
            ? `${value}`
            : "";
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const HEADERS = [
  "id", "jobId", "company", "title", "location", "normalizedLocations", "remoteStatus",
  "applicationUrl", "postingUrl", "sourceUrl", "sources", "description", "responsibilities",
  "requiredQualifications", "preferredQualifications", "technologies", "educationRequirements",
  "graduationRequirements", "experienceRequirements", "workAuthorizationRequirements",
  "sponsorshipInformation", "internshipTerm", "internshipYear", "duration", "salary", "postingDate",
  "deadline", "categories", "relevanceScore", "relevanceReason", "lifecycleStatus", "availabilityStatus",
  "discoveredAt", "lastVerifiedAt",
] as const satisfies ReadonlyArray<keyof Internship>;

export function renderCsvOutput(internships: Internship[]): string {
  const rows = [
    HEADERS.join(","),
    ...internships.map(sanitizeInternshipForExport).map((internship) => HEADERS.map((header) => csvCell(internship[header])).join(",")),
  ];
  return `${rows.join("\n")}\n`;
}

export async function writeCsvOutput(directory: string, internships: Internship[]): Promise<string> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, "internships.csv");
  await writeFile(path, renderCsvOutput(internships), "utf8");
  return path;
}
