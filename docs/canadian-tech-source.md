# Canadian Tech Internships 2027 source

The default and recurring catalogs include
[negarprh/Canadian-Tech-Internships-2027](https://github.com/negarprh/Canadian-Tech-Internships-2027).
Repository, main-branch README, and raw README URLs share one source identity,
including existing saved README entries and URLs with tracking parameters.

The GitHub adapter retrieves only `main/README.md` through REST/raw HTTP,
with a raw fallback when API access fails. Repository-root requests do not
walk the older `README-2026.md` archive or contribution documents.

The table parser retains role titles, work terms, posting dates, and direct
employer/ATS application links wrapped in image badges. It splits the source's
slash-separated locations and carries company names into grouped `↳` rows,
including when their parent role is closed or lacks an application link.
Closed and unlinked rows produce no active job. Existing eligibility,
classification, and deduplication rules apply to imported roles.

This curated inventory reports `inventoryComplete: false`: omission alone
cannot close a previously stored employer listing. Transport failures are
reported against the configured source, and an empty README produces no
synthetic job.

Run a source-only import with:

```sh
npm run scout -- --source https://github.com/negarprh/Canadian-Tech-Internships-2027
```

Regression coverage is in `tests/canadianTechSource.test.ts`.

Verified October 15, 2026 with a source-only live crawl: 235 active README rows
inspected, 229 distinct jobs admitted and persisted by the existing pipeline,
and no retrieval failures. Verification used a temporary database that was
removed afterward; the main internship database was untouched.
