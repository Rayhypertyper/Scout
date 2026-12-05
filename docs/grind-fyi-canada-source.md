# Grind.fyi Canada live internships

The default crawl catalog includes
[Grind.fyi's Canadian software internship feed](https://grind.fyi/jobs/software/canada/internships).
Tracking parameters, trailing slashes and the `www` hostname normalize to this
recurring source. The live feed remains separate from Grind's daily GitHub list
and its USA feed.

The adapter retrieves the public HTML through the shared HTTP client, including
caching, revalidation, retries and cancellation. It decodes the
Next.js Flight script strings as JSON, joins split chunks, and selects only
`initialDocs` for `software-canada-internships`. It does not execute scripts or
follow links to other feeds or signup pages. Application destination headers
are resolved separately as described below. Missing or
malformed inventory is reported as a parsing failure; an explicit empty inventory
remains empty. Usable rows are retained when individual malformed rows are reported.

Grind's robots.txt contains `Disallow: /j`, which also matches `/jobs/...` because
robots rules match prefixes. The owner explicitly authorized an exception for
this Canada feed on October 15, 2026. Only its canonical listing request opts out
of robots checks; global enforcement remains enabled for other sources. Redirects
are restricted to the Grind origin. Application `/j` pages are not loaded;
only their redirect headers are resolved for identity.

Listings preserve employer, title, locations, workplace, stated sponsorship,
salary and the public `https://grind.fyi/j?t=…` application link. The redirect
token is hashed into the same listing ID used by the GitHub source, allowing
cross-source duplicates to merge. Detection and extraction timestamps are source
metadata, not employer posting dates. The public feed omits employer descriptions
and qualifications, so imported descriptions explicitly identify the available
listing metadata. New metadata-only listings have unknown employer availability.
When a matching stored posting already contains richer content, a Canada feed
refresh retains that content, qualifications, relevance, and authoritative
sponsorship facts. It also retains a previously open status and its original
verification timestamp; resolving a redirect does not verify the employer anew.

The public inventory contains at most the newest 100 jobs. Coverage remains
incomplete for lifecycle reconciliation, even after a successful retrieval;
listings that age out are retained. A fully parsed current feed reports
`success` (or `no_internships_found` for an explicit empty document), while
`coverageComplete` and `trustedInventory` remain false. Missing or malformed
records still produce a failure or `partial` result. Coverage notes record raw,
valid, rejected, duplicate, and unique counts before publication filters.

Run this source with:

```sh
npm run scout -- --source https://grind.fyi/jobs/software/canada/internships
```

Regression checks:

```sh
npx vitest run tests/grindFyiCanadaSource.test.ts tests/grindCanadaSource.test.ts
```

Application-link identity now follows the [posting deduplication policy](listing-deduplication.md):
public Grind redirects are resolved by their Location header and cached for
fourteen days. Different tokens merge only when they resolve to the same posting.
Employer content is not fetched by this lookup, and feed robots policy is unchanged.

## Live verification, October 16, 2026

The reported **96 roles · 1 page · 1.9s** row was run **877**, not a retrieval
failure: SQLite recorded HTTP 200, 100 inspected inventory rows, 96 discovered
jobs, `completed=1`, and zero failed pages. The old `partial` label reflected
the 100-row historical cap. That run linked all 96 jobs to this source and
exported 51 after its output policy.

The live runtime uses `dist/src/index.js` for scheduler children and
`dist/src/dashboardWorker.js` for dashboard children. Both use
`output/live/internships.db` and `output/live`; `output/internships.db` is not
the running dashboard's database. Rebuild with `npm run build` after changes.
The scheduler starts a fresh compiled child for each run, so it picks up the
rebuilt ingestion code without restarting its supervisor.

After the fix, normal compiled CLI run **884**, at **1:55 PM Toronto time**,
retrieved the live feed and persisted into that same live database:

| Stage | Count |
| --- | ---: |
| Retrieved and valid feed rows | 100 |
| Rejected during analysis | 0 |
| Duplicate rows merged | 4 |
| Current unique jobs persisted | 96 |
| Older source jobs retained outside the cap | 2 |
| Current jobs below export score 60 | 47 |
| Additional export keyword exclusions | 1 |
| Current jobs published in JSON/CSV | 48 |

The four duplicates are Solink's Apps and Agents roles and BMO requisitions
`R260026951` and `R260027622` repeated across its Campus and Privileged boards.
The database redirect cache plus posting identity rules prove these matches;
similar titles alone do not merge jobs.

Run 884 reported HTTP 200, `success`, 1 page, 1.3 seconds, zero failures, no
browser navigation, and incomplete historical coverage. It retained all seven
previously open postings without advancing their employer-verification times.
The other 89 current postings remain unknown until separately verified.

The running dashboard API returned the new successful source row. Searching
this source in the Canada tab returned **57** roles with all statuses, **3**
with open status, and **2** with open status plus the current Summer/Unknown
season filters. The dashboard applies saved actions and its visibility policy;
these counts are different from acquisition and from the CLI's score-filtered
export. The metadata-only feed cannot establish live employer availability.

Local audit artifacts are in
`output/grind-fyi-canada-verification-2026-10-16/`: `summary.json`,
`duplicate-evidence.json`, `dashboard-api-evidence.json`, and `crawl-fixed.log`.
An earlier sandboxed verification attempt, run 880, recorded a network error;
the authorized network-enabled run above is the successful verification.
