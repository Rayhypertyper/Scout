# Canada CS internships and new-grad source

The default and recurring crawl catalogs include
[mazentalsam/Canada-CS-Internships-New-Grad](https://github.com/mazentalsam/Canada-CS-Internships-New-Grad).
Repository, main-branch README, and raw README aliases share one source identity;
tracking parameters are removed.

The GitHub adapter retrieves only the published README through the existing
REST/raw HTTP transport, including raw fallback when the API is unavailable.
It parses both internship/co-op and new-grad/junior tables, carries forward
grouped company names, removes decorative title prefixes, and retains posted
dates and csjobs.ca listing IDs. Company-profile links never become job links.
Existing internship admission and user eligibility filters still apply.

Apply and Pro cells retain their public csjobs.ca job-page destinations. These
are the destinations published by the repository; this import does not claim
to resolve them to employer application pages or bypass access requirements.

CSJobs displays “may no longer be active” once a posting is at least 21 days
old. The board and exported listings apply that same cutoff to CSJobs detail
destinations, including previously saved README imports. The CSJobs publication
date is retained internally for this check even when it is not displayed as an
employer posting date. Crawled detail pages with the warning, or the equivalent
date in their structured metadata, are treated as unavailable. Unknown dates
alone do not establish inactivity.

The README is a curated third-party inventory, so collection reports
`inventoryComplete: false`: absence from a later version alone cannot close a
stored employer listing. Retrieval failures remain visible against the original
configured source. An empty table produces no synthetic job.

Run a source-only import with:

```sh
npm run scout -- --source https://github.com/mazentalsam/Canada-CS-Internships-New-Grad
```

Regression coverage is in `tests/canadaCsSource.test.ts`.

Verified October 15, 2026 with an isolated live crawl: 424 README rows inspected,
346 jobs admitted by the existing pipeline, and no retrieval failures. Temporary
output was removed after verification; the main internship database was untouched.
