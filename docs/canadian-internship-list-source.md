# Bobwillrule Canadian Internship List

The default dashboard and scheduled crawler catalog includes
[Bobwillrule/Canadian-Internship-List](https://github.com/Bobwillrule/Canadian-Internship-List).
Repository, main-branch README, and raw README aliases share one recurring source
identity. Tracking parameters are removed, and existing saved README configuration
is normalized without deleting historical source rows.

The GitHub adapter retrieves only the current README through the existing REST/raw
transport, with raw fallback when the API is unavailable. The table parser retains
grouped company names, employer application links, requisition IDs, locations, and
published dates. Decorative title prefixes are removed, semicolon/slash-separated
locations are split, and unknown dates stay unknown. Closed and unlinked rows do
not become synthetic jobs. The existing role and eligibility policies still apply.

Numeric `token` parameters on Greenhouse `/embed/job_app` links are public
requisition IDs and remain in application URLs; unrelated authentication tokens
continue to be removed.

This curated third-party README is not a complete employer inventory. Collection
reports `inventoryComplete: false`, so omission from later refreshes cannot close
a stored listing. Transport failures remain attributed to the requested source.

Run a source-only crawl with:

```sh
npm run scout -- --source https://github.com/Bobwillrule/Canadian-Internship-List
```

Regression coverage is in `tests/canadianInternshipListSource.test.ts` and
`tests/url.test.ts`.

Verified October 15, 2026 with an isolated live crawl: 252 README rows inspected,
247 jobs admitted by the pipeline, and 246 listings stored after persistence
deduplication, with no retrieval failures. The public Greenhouse embed retained
its requisition token. The temporary database and cache were removed afterward.
