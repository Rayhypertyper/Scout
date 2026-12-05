# InternAtlas

The default and recurring source catalog includes
[sonak11/internatlas](https://github.com/sonak11/internatlas). Repository, main
README, and main JSON export URLs normalize to the repository identity, including
URLs with tracking parameters. Explicit other branches keep their existing
generic GitHub behavior.

`GitHubSourceAdapter` reads the publisher's
[complete JSON export](https://github.com/sonak11/internatlas/blob/main/generated/exports/internships.json)
through raw HTTP. This avoids the README's presentation tables, capped RSS feed,
and GitHub's truncated directory listings. The existing HTTP retries, robots
policy, cache, and cancellation handling apply. The request opts into the bounded
48 MB response reader so a growing export is rejected explicitly rather than
silently truncated at the ordinary 12 MB page limit.

`extractInternAtlasInventory` checks the advertised `count`, unique row IDs,
required listing fields, application URLs, status, cycle, work mode, and locations.
Closed and not-yet-open rows count toward validation but are excluded from active
extraction. Open and unverified rows enter the existing classification and
deduplication pipeline. Separate requisitions retain their source IDs and direct
application URLs.

The mapper retains country and multiple locations, work mode, source-listed
cycle, duration, pay, skills, eligibility, posting date, and deadline. Missing
posting dates do not inherit discovery/verification dates. Unknown sponsorship
and false citizenship/clearance flags do not create eligibility claims. Remote
rows without locations remain country-unknown. Cycles are source-listed values;
the publisher may infer them during ingestion.

Malformed rows or a count mismatch retain usable listings with incomplete
coverage. Stale exports also have incomplete coverage. Unavailable or wholly
invalid exports produce a source failure; they do not fall back to a smaller
README inventory or authorize closing unseen jobs.

Validation on October 15, 2026: the published 9,128,084-byte export advertised and
contained 6,206 rows (3,369 open and 2,837 closed). Regression coverage is in
`tests/internAtlasSource.test.ts`, with transport limit checks in
`tests/http.test.ts`. A dry run using this downloaded export inspected all 3,369
active rows and admitted 3,112 jobs through the existing pipeline, with complete
source coverage and no source failures. It did not write to the production
database.

To crawl this source alone:

```sh
npm run scout -- --source https://github.com/sonak11/internatlas
```
