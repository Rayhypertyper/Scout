# Retrieving Intern List job links

The public Jobright mini-sites API was reachable again on October 15, 2026. A live crawl retrieved **61,222 distinct job IDs and job links** from all **30 country/category tabs** linked by https://www.intern-list.com/. Each feed's distinct-ID count matched the total in its returned API response. The feeds contained 69,081 rows before deduplication across categories: 66,907 U.S. rows and 2,174 Canada rows.

Run the complete feed collector from the project directory:

```sh
npm run crawl:intern-list:api -- --output-dir output/intern-list-api
```

The collector discovers the site's `data-job-path` tabs, then makes public JSON POST requests to:

```text
https://swan-api.jobright.ai/swan/mini-sites/list?position=0&count=<advertised-total>
{"category":"intern:us:swe"}
```

It probes each category's total first and requests a full snapshot. If the API caps the response, it advances through offsets using the number of rows actually returned. Requests have a 60-second timeout, a 48 MB response limit, two retries, at least 200 ms between requests, and robots.txt checks. Every feed is bounded to 94,000 rows and 128 additional offset requests. The current crawl needed exactly 60 API requests: a probe and a bulk response for each tab. No account or API key was used.

The output directory contains:

- `application-links.txt`: one canonical, deduplicated job URL per line.
- `job-links.csv` and `job-links.json`: titles, companies, locations, posting URLs, application URLs, IDs, and source providers.
- `jobs.json`: extracted records, including qualifications and other source content.
- `feeds/*.json`: the returned records and inventory counts for each category.
- `inventory.json`: discovery counts, per-feed coverage, errors, and timestamps. Progress is saved after each feed; the command exits nonzero if any feed is incomplete.

These links lead to **Jobright job detail pages**, matching the site's Apply links. They are not resolved employer/ATS destinations. Matching inventory counts establish coverage of the API responses at retrieval time; they do not certify that every underlying employer opening remains active. Categories can change while a crawl runs, and overlapping categories repeat some jobs.

The verified run is saved under `output/intern-list-api-2026-10-15/`. Its `validation.json` confirms 61,222 unique URLs, no malformed links, and no missing titles or companies. A sampled link opened the expected “Avionics Embedded Software Engineer - Summer Internship 2027” role at Inversion in the in-app browser.

All three sampled U.S./Canada detail pages returned HTTP 200 with headings matching their feed titles; results are in `sample-link-checks.json`. CSV parsing independently confirmed all 61,222 rows. Twelve focused tests, scoped ESLint, and a strict TypeScript check of the collector and scripts passed. A project-wide typecheck encountered unrelated in-progress source configuration imports for `GRIND_FYI_USA_INTERNSHIPS_URL`.

## Public HTML fallback

The existing HTML/sitemap collector remains available if the API becomes unavailable:

```sh
npm run crawl:intern-list -- --fresh --cache-dir output/intern-list-html --output-dir output/intern-list-html
```

The October 15 HTML run fetched all 1,516 discovered CMS detail pages and the SSR records for all 30 tabs, yielding 2,546 usable job records and links. Another 255 data-science pages exposed content but had placeholder titles and broken Apply links, so they were saved separately. SSR tabs expose only their first page, so this fallback does not establish full category coverage.

## Main crawler integration — October 16

The normal `InternListAdapter` now uses the same complete category inventories by default. The shared HTTP transport permits the recovered endpoint while retaining robots, rate, cancellation, retry, response-size, and redirect policies. API URLs remain unsupported as standalone configured sources because they require a category POST body; configure the Intern List root URL instead.

When every tab is exhausted, the adapter returns the deduplicated inventory directly and skips the sitemap/CMS fan-out. If a category fails, the public HTML path remains available and coverage stays incomplete. Progress is reported during large-record classification so a complete feed cannot exhaust the source inactivity lease while being analyzed.

The scheduled worker writes analyzed roles in batches of 64. Each batch
commits while the source is running, reducing SQLite transactions on large
feeds while preserving incremental publication and the same listing filters.

Run the actual database/history path with:

```sh
npm run scout -- --source https://www.intern-list.com/ --database output/live/internships.db --output-dir output/live --max-depth 0
```

The standalone `crawl:intern-list:api` command exports source records; it does not write crawl history. The normal scout command persists history and imports roles that satisfy admission checks, including known role metadata whose Jobright employer destination remains unresolved. Those records retain unknown employer availability; Apply opens a Google search for the company name and job title until an employer URL is recovered. A complete feed can still report partial destination coverage. The raw inventory count and per-category completeness are retained independently from imported role counts.

The crawler can also recover a direct application link from a current employer
posting the board already verified. It requires the same employer, title, and
city, plus either a corroborating requisition ID or matching description text
and a nearby publication date. Ambiguous matches retain the search fallback.
InternInsider uses the same corroboration when its own application link requires sign-in.

Regression tests cover full API retrieval through the production crawler, physical page counts, durable history with nonzero imported roles, unresolved-link partial coverage, and public HTML fallback. The focused 77-test suite, project-wide typecheck, scoped lint, and production build passed.

The live production refresh is **run 882**: **13 imported roles, 63 pages, 48.490 seconds**, and **61,034 distinct source records** across **30 complete categories**, with zero transport failures. The dashboard's Source Health entry was verified in the in-app browser as `13 roles · 63 pages · 48s`. Persistence recorded eight updated and five unchanged roles, with no new or closed roles. The source remains `partial` because 60,544 otherwise qualifying listings lack a verified employer destination; no Jobright wrapper URLs were passed off as resolved employer links. Evidence is saved in `output/intern-list-integration-2026-10-16/live-validation.json` and `live-refresh.json`.
