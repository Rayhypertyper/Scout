# Dreamwork tech internship source

The existing scheduled source, `https://github.com/dreamworkhq/Tech-Internships-2027`,
now uses the repository's `data/listings.json` export through raw GitHub HTTP.
No GitHub API quota or browser rendering is needed on the primary path.

Each row retains its published ID, company, title, location, work arrangement,
salary amounts and pay period, posting date, and job URL. Tracking parameters
are removed. The export links to Dreamwork job pages, so those links remain
aggregator destinations; they are not presented as verified employer links.
Currency, employer descriptions, qualifications, and missing internship years
are not inferred. Existing classification, deduplication, and user matching
continue to apply.

Coverage is complete only when the published count matches the inventory and
every row has a unique ID, company, title, and safe absolute HTTP job URL.
The parser accepts at most 5,000 rows. Valid rows from an incomplete inventory
are retained, while stale or partial inventories cannot close unseen listings.
A valid zero-count inventory is complete.

If the feed is unavailable or has no valid rows, collection falls back only to
`README.md`, through the existing GitHub API/raw transport. This fallback is
always incomplete for lifecycle reconciliation. Business, crypto, and the
separate international inventories are outside the main tech README source.

Regression coverage: `tests/dreamworkSource.test.ts`.
