import type { PageSnapshot, RawJob } from "../domain/types.js";
import { INTERN_ATLAS_JOBS_URL } from "../config/internAtlasSource.js";
import { isGrindCanadaSource } from "../config/grindCanadaSource.js";
import { isGrindFyiSource } from "../config/grindFyiSource.js";
import { extractGrindFyiInventory } from "./grindFyi.js";
import { GRIND_FYI_USA_README_URL, isGrindFyiUsaSource } from "../config/grindFyiUsaSource.js";
import { extractGrindFyiUsaInventory } from "./grindFyiUsa.js";
import { isCanadaCsSource } from "../config/canadaCsSource.js";
import { isMichelleCanadaSource } from "../config/michelleCanadaSource.js";
import { isCanadianInternshipListSource } from "../config/canadianInternshipListSource.js";
import { isCanadianTechSource } from "../config/canadianTechSource.js";
import { canonicalizeUrl } from "../utils/url.js";
import { extractInternAtlasInventory } from "./internAtlas.js";
import { isKnownNonProductionJobBoard } from "../config/nonProductionSources.js";
import { extractAshbyJob } from "./ashby.js";
import { extractByteDanceJob } from "./bytedance.js";
import { extractGenericJobs } from "./generic.js";
import { extractGreenhouseJob } from "./greenhouse.js";
import { extractJobrightJobs } from "./jobright.js";
import { extractInternListJobs } from "./internList.js";
import { extractLeverJob } from "./lever.js";
import { extractOracleHcmJob } from "./oracleHcm.js";
import { extractPublicBoardJobs } from "./publicBoards.js";
import { extractWorkdayJob } from "./workday.js";

const specializedExtractors = [
  extractGreenhouseJob,
  extractLeverJob,
  extractWorkdayJob,
  extractAshbyJob,
  extractByteDanceJob,
  extractOracleHcmJob,
];

export { isKnownNonProductionJobBoard } from "../config/nonProductionSources.js";
export { discoverPublicBoardLinks } from "./publicBoards.js";

export function extractJobs(snapshot: PageSnapshot): RawJob[] {
  if (isKnownNonProductionJobBoard(snapshot.url)) return [];
  if (isGrindFyiUsaSource(snapshot.url)) return extractGrindFyiUsaInventory(snapshot).jobs;
  if (snapshot.url === GRIND_FYI_USA_README_URL) return extractPublicBoardJobs(snapshot);
  if (isGrindFyiSource(snapshot.url)) return extractGrindFyiInventory(snapshot).jobs;
  // An empty structured inventory is authoritative; generic extraction must
  // not reinterpret closed rows or JSON fields as an active job posting.
  if (canonicalizeUrl(snapshot.url) === INTERN_ATLAS_JOBS_URL) return extractInternAtlasInventory(snapshot).jobs;
  if (isMichelleCanadaSource(snapshot.url)) return extractPublicBoardJobs(snapshot);
  if (isCanadaCsSource(snapshot.url) || isCanadianTechSource(snapshot.url) || isCanadianInternshipListSource(snapshot.url)) return extractPublicBoardJobs(snapshot);
  const internListJobs = extractInternListJobs(snapshot);
  if (internListJobs !== null) return internListJobs;
  const publicBoardJobs = extractPublicBoardJobs(snapshot);
  if (publicBoardJobs.length > 0 || isGrindCanadaSource(snapshot.url)) return publicBoardJobs;
  const jobrightJobs = extractJobrightJobs(snapshot);
  if (jobrightJobs.length > 0) return jobrightJobs;
  for (const extractor of specializedExtractors) {
    const result = extractor(snapshot);
    if (result) return [result];
  }
  return extractGenericJobs(snapshot);
}
