# Surya 2027 Internship Tracker source

The default source catalog includes
[SuryaHarikrishnan/2027-internship-tracker](https://github.com/SuryaHarikrishnan/2027-internship-tracker)
once under its repository URL. Repository, README, JSON export, and previously
configured category URLs normalize to this identity for scheduled crawls and
source status, while historical database rows remain intact.

`GitHubSourceAdapter` retrieves the public `master/data/listings.json` export
over HTTP. This is a JSON array containing both active and historical listings.
The feed has a dedicated 24 MB response limit so growth beyond the generic
HTTP cache limit does not silently truncate the JSON.
`extractSuryaInventory` retains rows whose `active` and `is_visible` flags are
not false, validates active row identities, and preserves the original job ID,
employer application URL, title, all locations, Unix posting timestamp, category,
terms, degree labels, and explicit sponsorship statements. Unknown terms and
sponsorship values do not imply a cycle, year, or work authorization requirement.
The normal crawler classification and deduplication pipeline processes the rows.

If the feed fails or contains malformed active rows, acquisition falls back to
the six generated current category tables: software, data/AI/ML, hardware,
quantitative finance, product management, and other. The existing Markdown
parser recovers each employer posting from the linked company cell. The fallback
does not walk historical digests, application tracking files, Top 20 picks, or
the separately maintained domestic India list. Failed categories remain visible
as source failures while successful categories are retained.

Inventory coverage remains incomplete even on successful retrieval. The source
publisher skips upstream feeds that fail, so absence from a later snapshot is
not reliable evidence that an employer closed a posting. These crawls therefore
do not enable disappearance-based closure of stored jobs.

Verification: `npx vitest run tests/suryaSource.test.ts tests/githubAdapter.test.ts tests/sourceCatalog.test.ts`.

An isolated live crawl on October 15, 2026 retrieved 15,595 source rows, parsed
4,496 active/visible listings, and retained 4,059 jobs after the existing
classification and deduplication rules, with no fetch or parse failures. It
respected robots.txt and used a temporary output directory, leaving the
application database untouched.
