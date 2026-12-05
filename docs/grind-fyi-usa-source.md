# Grind.fyi USA software internships

The default dashboard and scheduled crawler catalog include
[Grind's USA software internship feed](https://grind.fyi/jobs/software/usa/internships).
Trailing slashes, tracking parameters and the `www` host normalize to that source.
The Canada GitHub README and `didtheboysgrindleetcodetoday.com` board remain separate sources.

The HTTP adapter reads the [publisher's daily GitHub README](https://github.com/grind-fyi/Software-Internships-USA)
and records the publisher's feed timestamp. The README identifies the same USA
software internship feed and contains up to 100 recent postings. Reads use the
publisher's published Markdown, conditional HTTP requests, and the GitHub host's
robots policy. Invalid inventories report a parser failure. An explicit empty
table is valid and imports no listings.

Grind's `Disallow: /j` robots prefix covers both the live `/jobs/...` route and
the `/j?t=...` link shortener. The USA crawler fetches the README and uses
already cached employer destinations when they exist. Unresolved rows retain
the publisher's application link and unknown employer availability.

Each published row supplies a company, title, locations, extraction date, and
application link. The publisher's extraction date is source metadata. Richer
employer details and previously verified availability are retained when an
existing listing matches the publisher's identifier or cached destination.

Extraction retains the exact public `https://grind.fyi/j?t=...` redirect.
Its token hashes to the same `grind:` listing identity used by the Canada README.
Distinct tokens stay separate unless a cached destination links them to the
same employer posting. Repeated links merge.

The README refreshes daily. The job board retains historical jobs that leave
its rolling window. Source health records the inventory count, skipped rows,
and publisher timestamp.

On December 2, 2026, the live job board crawl (1635) read 100 published rows
and retained 98 usable roles. All 98 had employer destinations already in the
live cache. Two consecutive clean-database checks also retained 98 roles
through the publisher's original links.

Run this source alone with:

```sh
npm run scout -- --source https://grind.fyi/jobs/software/usa/internships
```

## Historical live-page verification, October 16, 2026

The latest full-catalog run, **877**, started at 12:55 EDT and saved
`robots_disallowed`, 0 pages, 0 inspected/discovered roles, and 66 ms for this
source. The matching `failed_pages` row said `Disallowed by robots.txt`. The
source had no linked jobs. Both live services were verified to use compiled
`dist/src` modules and `output/live/internships.db`, rather than the older
`output/internships.db` file.

After rebuilding, the normal compiled CLI ran against the same live database
and output directory, with the scheduler's default personal settings and global
robots enforcement enabled. Network-enabled run **879** started at **13:47:37
EDT**, committed at **13:47:53**, and produced:

| Stage | Result |
| --- | --- |
| Feed inventory / inspected / discovered | 100 / 100 / 100 |
| Retrieval | HTTP 200, 1 page, 1 attempt, 14,922 ms |
| Source failures / browser navigations / detail pages | 0 / 0 / 0 |
| Duplicates skipped inside this inventory | 0 |
| Persisted, linked to the USA source | 100: 81 new, 19 existing records updated |
| Exported with the configured score threshold of 60 | 59 |
| Filtered from export | 26 by keyword policy, then 15 more below score 60 |
| Closures | 0 |

All 100 were retained in canonical storage; export filtering does not discard
them. The live dashboard Sources view independently showed **100 roles · 1
page · 15s · partial** for run 879. `partial` records the 100-newest inventory
cap, with `completed=true`, `coverageComplete=false`, and no source error.
There were 22 resolved employer application destinations; unresolved public
redirects remain usable links, with availability unverified.

The launchd scheduler starts a fresh `dist/src/index.js` worker each run; the
dashboard similarly launches `dist/src/dashboardWorker.js`. Both use the rebuilt
crawler and adapter on their next crawl without requiring a service restart.
The verification was a source-only production run through normal ingestion,
incremental persistence and exports; it was not a replacement full-catalog run.
An initial sandboxed attempt (878) failed because outbound networking was
restricted; 879 is the network-enabled verification.

Evidence is saved under `output/grind-fyi-usa-repair-2026-10-16/`: `before.json`,
`after.json`, and `crawl-network-enabled.log`. Focused regression tests cover
default-policy ingestion via `runScout`, blocked unrelated routes and
redirects, parsing, exact tokens, deduplication, and capped-feed retention.
