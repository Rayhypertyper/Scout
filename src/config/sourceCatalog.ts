import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { SOURCES } from "./sources.js";
import { SURYA_REPOSITORY_URL, isSuryaSource } from "./suryaSource.js";
import { INTERN_ATLAS_REPOSITORY_URL, isInternAtlasSource } from "./internAtlasSource.js";
import { APPLY_GUY_REPOSITORY_URL, isApplyGuySource } from "./applyGuySource.js";
import { CANADA_CS_REPOSITORY_URL, isCanadaCsSource } from "./canadaCsSource.js";
import { CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL, isCanadianInternshipListSource } from "./canadianInternshipListSource.js";
import { CANADIAN_TECH_REPOSITORY_URL, isCanadianTechSource } from "./canadianTechSource.js";
import { isRetiredInternListSource } from "./retiredSources.js";
import { configuredSourceUrl } from "./zshahSource.js";
import { getZapplySource } from "./zapplySource.js";
import { internListSourceUrl } from "./internListSource.js";
import { isLevelsFyiSource, levelsFyiSourceUrl } from "./levelsFyiSource.js";
import { GRIND_CANADA_REPOSITORY_URL, isGrindCanadaSource } from "./grindCanadaSource.js";
import { GRIND_FYI_USA_INTERNSHIPS_URL, isGrindFyiUsaSource } from "./grindFyiUsaSource.js";
import { GRIND_FYI_SOURCE_URL, isGrindFyiSource } from "./grindFyiSource.js";
import { MICHELLE_CANADA_REPOSITORY_URL, isMichelleCanadaSource } from "./michelleCanadaSource.js";
import { isUsenoInternshipMasterlistUrl, USENO_INTERNSHIP_MASTERLIST_URL } from "../extractors/useno.js";

/** Canonical source identity shared by crawl selection and lifecycle reconciliation. */
export function normalizeCatalogSourceUrl(source: string): string {
  if (isLevelsFyiSource(source)) return levelsFyiSourceUrl(source);
  if (isGrindCanadaSource(source)) return GRIND_CANADA_REPOSITORY_URL;
  if (isGrindFyiUsaSource(source)) return GRIND_FYI_USA_INTERNSHIPS_URL;
  if (isGrindFyiSource(source)) return GRIND_FYI_SOURCE_URL;
  if (isSuryaSource(source)) return SURYA_REPOSITORY_URL;
  if (isInternAtlasSource(source)) return INTERN_ATLAS_REPOSITORY_URL;
  const zapply = getZapplySource(source);
  if (zapply) return zapply.repositoryUrl;
  if (isApplyGuySource(source)) return APPLY_GUY_REPOSITORY_URL;
  if (isCanadaCsSource(source)) return CANADA_CS_REPOSITORY_URL;
  if (isMichelleCanadaSource(source)) return MICHELLE_CANADA_REPOSITORY_URL;
  if (isCanadianInternshipListSource(source)) return CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL;
  if (isCanadianTechSource(source)) return CANADIAN_TECH_REPOSITORY_URL;
  return isUsenoInternshipMasterlistUrl(source) ? USENO_INTERNSHIP_MASTERLIST_URL : internListSourceUrl(configuredSourceUrl(source));
}

export const STATIC_CONFIGURED_SOURCES = [...new Set(SOURCES.map(normalizeCatalogSourceUrl))].filter((source) => !isRetiredInternListSource(source));

function hasDatabaseColumn(database: DatabaseSync, table: string, column: string): boolean {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  return columns.some((item) => item.name === column);
}

export function readConfiguredSources(database: DatabaseSync): string[] {
  const configured = new Set(STATIC_CONFIGURED_SOURCES);
  try {
    if (!hasDatabaseColumn(database, "sources", "is_configured")) return [...configured].toSorted();
    const rows = database.prepare("SELECT url FROM sources WHERE is_configured = 1 ORDER BY url").all() as unknown as Array<{ url: string }>;
    for (const row of rows) {
      if (row.url && !isRetiredInternListSource(row.url)) configured.add(normalizeCatalogSourceUrl(row.url));
    }
  } catch {
    // Keep the static catalog available while a legacy or unavailable store
    // is being migrated.
  }
  return [...configured].toSorted();
}

export function readConfiguredSourcesAtPath(databasePath: string): string[] {
  if (!existsSync(databasePath)) return [...STATIC_CONFIGURED_SOURCES].toSorted();
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    return readConfiguredSources(database);
  } catch {
    return [...STATIC_CONFIGURED_SOURCES].toSorted();
  } finally {
    database?.close();
  }
}
