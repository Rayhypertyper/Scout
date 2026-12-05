import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Internship } from "../domain/schemas.js";
import { sanitizeInternshipForExport } from "./sanitize.js";

export function renderJsonOutput(internships: Internship[]): string {
  return `${JSON.stringify(internships.map(sanitizeInternshipForExport), null, 2)}\n`;
}

export async function writeJsonOutput(directory: string, internships: Internship[]): Promise<string> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, "internships.json");
  await writeFile(path, renderJsonOutput(internships), "utf8");
  return path;
}
