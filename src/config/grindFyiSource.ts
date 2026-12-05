export const GRIND_FYI_SOURCE_URL = "https://grind.fyi/jobs/software/canada/internships";
export const GRIND_FYI_PAGE_ID = "software-canada-internships";
export const GRIND_FYI_MAX_LISTINGS = 100;
export const GRIND_FYI_METADATA_ONLY_NOTE = "The public feed supplies listing metadata; an employer job description is not included.";

/** Only the requested Canadian internship feed belongs to this source. */
export function isGrindFyiSource(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port
      && ["grind.fyi", "www.grind.fyi"].includes(url.hostname)
      && url.pathname.replace(/\/+$/, "") === "/jobs/software/canada/internships";
  } catch {
    return false;
  }
}
