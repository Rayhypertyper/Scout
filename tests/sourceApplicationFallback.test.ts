import { describe, expect, it } from "vitest";
import type { PageSnapshot } from "../src/domain/types.js";
import { applicationLink } from "../public/app/link-url.js";
import { ZSHAH_JOBS_URL } from "../src/config/zshahSource.js";
import { SURYA_JOBS_URL } from "../src/config/suryaSource.js";
import { INTERN_ATLAS_JOBS_URL } from "../src/config/internAtlasSource.js";
import { APPLY_GUY_JOBS_URL } from "../src/config/applyGuySource.js";
import { DREAMWORK_JOBS_URL } from "../src/config/dreamworkSource.js";
import { extractZshahDashboardInventory } from "../src/extractors/zshah.js";
import { extractSuryaInventory } from "../src/extractors/surya.js";
import { extractInternAtlasInventory } from "../src/extractors/internAtlas.js";
import { extractApplyGuyInventory } from "../src/extractors/applyGuy.js";
import { extractDreamworkInventory } from "../src/extractors/dreamwork.js";

const identity = { id: "real-source-id", company: "Example", title: "Software Engineering Intern" };
const sources = [
  { name: "zshah", url: ZSHAH_JOBS_URL, extract: extractZshahDashboardInventory,
    payload: { count: 1, jobs: [{ ...identity, location: "Toronto, Canada", url: "" }] } },
  { name: "Surya", url: SURYA_JOBS_URL, extract: extractSuryaInventory,
    payload: [{ ...identity, company_name: identity.company, locations: ["Toronto, Canada"], url: "" }] },
  { name: "InternAtlas", url: INTERN_ATLAS_JOBS_URL, extract: extractInternAtlasInventory,
    payload: { count: 1, internships: [{ ...identity, company: { name: identity.company }, role: identity.title,
      apply_url: "", status: "open", season: "summer", year: 2027, work_mode: "hybrid",
      locations: [{ city: "Toronto", country: "Canada" }] }] } },
  { name: "Apply Guy", url: APPLY_GUY_JOBS_URL, extract: extractApplyGuyInventory,
    payload: { jobs: [{ ...identity, location: "Toronto, Canada", listingUrl: "", url: "" }] } },
  { name: "Apply Guy account flow", url: APPLY_GUY_JOBS_URL, extract: extractApplyGuyInventory,
    payload: { jobs: [{ ...identity, listingUrl: "javascript:alert(1)", url: "https://applyguy.ai/jobs?job=real-source-id" }] } },
  { name: "Dreamwork", url: DREAMWORK_JOBS_URL, extract: extractDreamworkInventory,
    payload: { count: 1, listings: [{ ...identity, location: "Toronto, Canada", url: "" }] } },
];

describe("known source records without employer destinations", () => {
  it.each(sources)("retains $name identity and facts for the Apply search", ({ url, extract, payload }) => {
    const text = JSON.stringify(payload);
    const snapshot: PageSnapshot = { requestedUrl: url, url, status: 200, contentType: "application/json",
      title: "", text, html: "", links: [], fetchedAt: new Date().toISOString() };
    const jobs = extract(snapshot).jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ company: identity.company, title: identity.title, jobId: identity.id });
    const destination = applicationLink(jobs[0]!);
    expect(destination.isSearch).toBe(true);
    expect(new URL(destination.url).searchParams.get("q")).toBe(`${identity.company} ${identity.title}`);
  });
});
