export const GRIND_FYI_USA_INTERNSHIPS_URL = "https://grind.fyi/jobs/software/usa/internships";
export const GRIND_FYI_USA_README_URL = "https://raw.githubusercontent.com/grind-fyi/Software-Internships-USA/master/README.md";
export const GRIND_FYI_USA_INTERNSHIPS_PAGE = "software-usa-internships";
export const GRIND_FYI_USA_MAX_LISTINGS = 100;

/** The USA live feed has a separate recurring identity from Grind's Canada feeds. */
export function isGrindFyiUsaSource(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port
      && ["grind.fyi", "www.grind.fyi"].includes(url.hostname)
      && url.pathname.replace(/\/+$/, "") === "/jobs/software/usa/internships";
  } catch {
    return false;
  }
}
