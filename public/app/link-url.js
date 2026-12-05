/* global URL */

// Includes every configured catalog host, legacy aliases, and intermediary
// boards used by their Apply links. Source provenance remains independently
// available; these URLs must not masquerade as employer applications.
const JOB_BOARD_HOSTS = [
  "earlycareerradar.com", "internship-radar-2027.yuxhuang.com",
  "intern-list.com", "csjobs.ca", "grind.fyi", "didtheboysgrindleetcodetoday.com",
  "applybolt.app", "levels.fyi", "useno.app", "zshah101.github.io",
  "github.com", "raw.githubusercontent.com", "api.github.com",
  "jobright.ai", "zapply.jobs", "zapply.com", "simplify.jobs",
  "dreamworkhq.com", "hiringcafe.com", "interninsider.me", "wellfound.com", "applyguy.ai",
];

export function isJobBoardUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return ["http:", "https:"].includes(url.protocol)
      && JOB_BOARD_HOSTS.some((board) => host === board || host.endsWith(`.${board}`));
  } catch { return false; }
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    // Old listing previews and watchlist snapshots may still hold wrappers.
    if (/(?:^|\.)zapply\.(?:jobs|com)$/i.test(url.hostname)) return "#";
    return ["http:", "https:"].includes(url.protocol) ? url.href : "#";
  } catch { return "#"; }
}

/** Resolve at render time so saved roles and old snapshots follow the same
 * policy as fresh feed rows. Keep source URLs out of the search query. */
export function applicationLink(role) {
  const candidates = [role.applicationUrl, role.qualificationDetails?.applicationUrl, role.postingUrl];
  for (const candidate of candidates) {
    const url = safeUrl(candidate);
    if (url !== "#" && !isJobBoardUrl(url)) return { url, isSearch: false };
  }
  const hasBoard = [...candidates, role.sourceUrl, ...(Array.isArray(role.sources) ? role.sources : [])].some(isJobBoardUrl);
  const company = typeof role.company === "string" ? role.company.trim() : "";
  const title = typeof role.title === "string" ? role.title.trim() : "";
  if (hasBoard && company && title) {
    const search = new URL("https://www.google.com/search");
    search.searchParams.set("q", `${company} ${title}`);
    return { url: search.href, isSearch: true };
  }
  return { url: "#", isSearch: false };
}
