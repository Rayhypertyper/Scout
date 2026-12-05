/**
 * Add or remove starting URLs here. The crawler itself does not need to change.
 * URLs may point at company career pages, individual jobs, or GitHub repositories.
 */

import { ZSHAH_DASHBOARD_URL } from "./zshahSource.js";
import { DREAMWORK_REPOSITORY_URL } from "./dreamworkSource.js";
import { SURYA_REPOSITORY_URL } from "./suryaSource.js";
import { INTERN_ATLAS_REPOSITORY_URL } from "./internAtlasSource.js";
import { ZAPPLY_CANADA_REPOSITORY_URL, ZAPPLY_REPOSITORY_URL } from "./zapplySource.js";
import { APPLY_GUY_REPOSITORY_URL } from "./applyGuySource.js";
import { CANADA_CS_REPOSITORY_URL } from "./canadaCsSource.js";
import { LEVELS_FYI_SOURCE_URL } from "./levelsFyiSource.js";
import { GRIND_CANADA_REPOSITORY_URL } from "./grindCanadaSource.js";
import { GRIND_FYI_USA_INTERNSHIPS_URL } from "./grindFyiUsaSource.js";
import { GRIND_FYI_SOURCE_URL } from "./grindFyiSource.js";
import { MICHELLE_CANADA_REPOSITORY_URL } from "./michelleCanadaSource.js";
import { CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL } from "./canadianInternshipListSource.js";
import { CANADIAN_TECH_REPOSITORY_URL } from "./canadianTechSource.js";

export const SOURCES: string[] = [
  LEVELS_FYI_SOURCE_URL,
  "https://www.intern-list.com/",
  "https://csjobs.ca/internships/toronto",
  "https://didtheboysgrindleetcodetoday.com/jobs",
  "https://earlycareerradar.com/summer-internships?locations=all",
  "https://github.com/DereC4/internships-and-newgrad",
  "https://github.com/SimplifyJobs/Summer2027-Internships",
  INTERN_ATLAS_REPOSITORY_URL,
  GRIND_CANADA_REPOSITORY_URL,
  GRIND_FYI_USA_INTERNSHIPS_URL,
  GRIND_FYI_SOURCE_URL,
  ZAPPLY_REPOSITORY_URL,
  ZAPPLY_CANADA_REPOSITORY_URL,
  APPLY_GUY_REPOSITORY_URL,
  SURYA_REPOSITORY_URL,
  // Use the full public tech JSON inventory, with a bounded README fallback.
  DREAMWORK_REPOSITORY_URL,
  "https://github.com/jobbie-bot/Summer-2027-Tech-Internships",
  "https://github.com/hanzili/canada_sde_intern_position",
  CANADA_CS_REPOSITORY_URL,
  MICHELLE_CANADA_REPOSITORY_URL,
  CANADIAN_TECH_REPOSITORY_URL,
  "https://github.com/speedyapply/2027-SWE-College-Jobs",
  "https://github.com/speedyapply/2027-SWE-College-Jobs/blob/main/INTERN_INTL.md",
  // Supplemental public inventories with direct employer/ATS application links.
  "https://github.com/speedyapply/2027-AI-College-Jobs/blob/main/README.md",
  "https://github.com/speedyapply/2027-AI-College-Jobs/blob/main/INTERN_INTL.md",
  CANADIAN_INTERNSHIP_LIST_REPOSITORY_URL,
  "https://github.com/vanshb03/Summer2027-Internships",
  // The dashboard has the full inventory; its README is a bounded fallback.
  ZSHAH_DASHBOARD_URL,
  "https://interninsider.me/internships/new",
  "https://www.applybolt.app/jobs/2027-all-internships",
  // Useno's public masterlist is parsed from its structured payload. The
  // dedicated adapter checks the Software Engineering & Technology and Data,
  // AI & Analytics tabs and keeps only Canada/U.S. locations.
  "https://www.useno.app/resources/internship-masterlist",
];
