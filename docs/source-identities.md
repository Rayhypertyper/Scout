# GitHub zshah and Useno masterlist

Verified on October 13, 2026. Both sources are in `src/config/sources.ts` and
therefore included in every default dashboard and scheduled catalog crawl.
Explicit `--source` runs remain scoped to the requested sources.

## zshah internships

Requested repository:
https://github.com/zshah101/Automated-List-Of-Summer-2027-and-Fall-2026-Tech-Internships

The README links a public JSON API:
https://zshah101.github.io/Automated-List-Of-Summer-2027-and-Fall-2026-Tech-Internships/api/jobs.json

`GitHubSourceAdapter.collectZshahSource` fetches that export. The extractor
validates the advertised `count` against the `jobs` array and rejects malformed
rows as incomplete. Each requisition retains its ID, employer, title, location,
application URL, posting date, skills, salary, and explicit sponsorship/cycle
evidence. Inferred cycles are not presented as employer-stated cycles.

The README is a limited fallback when the JSON feed fails. Its smaller inventory
does not authorize closing jobs absent from that fallback.

Repository, README, and dashboard URLs share the dashboard's canonical source
identity. The latest completed live run inspected 1,199 feed rows and admitted
1,190 jobs (run 844).

## Useno internship masterlist

Requested URL: https://www.useno.app/internship-masterlist

It redirects to https://www.useno.app/resources/internship-masterlist. The page
contains `script#ml-data` and browser code that loads the first-party public feed:
https://www.useno.app/data/internship-index.json

`collectUsenoInternshipMasterlist` retrieves the live feed and every advertised
page using `?page=N`. It validates page numbers, page size, totals, row IDs, and
pagination consistency. It filters the `software` and `data` categories to
Canada/U.S. locations, with the default exclusion of new-grad/entry-level rows.

The positional row fields are title, company, location, work model, apply URL,
posting date, type, country, region, category, summer-2027 flag, early-career
flag, and source job ID. A missing application URL can retain the public Useno
detail link derived from the source ID. `UsenoApplicationResolver` recovers a
direct employer URL through an exact saved requisition match or a public ATS
response; unresolved links remain explicit.

`previewCapped` is retained in the artifact and makes corpus coverage incomplete.
Missing historical jobs are retained when the anonymous inventory is capped.
Run 844 retrieved three feed pages containing 6,800 rows, extracted 1,065 eligible
listings, and recovered 899 direct employer links; 166 retained Useno detail links.

## Source status repair

Historical configured repository/Useno URLs coexisted with results stored under
the dashboard/redirect URLs. The dashboard joined these by literal URL and
showed the historical aliases as unchecked, even after successful scraping.

`normalizeCatalogSourceUrl` now applies to new durable configuration, `runScout`
requests, scheduler freshness comparison, dashboard source rows, and run outcomes.
The dashboard collapses aliases, uses the newest crawl metadata, and displays
the actual outcome for the selected run. Original SQLite history is preserved.
Regression tests cover recurring configuration, scheduling, and both dashboard
API endpoints with current and historical source URLs.
