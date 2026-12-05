# Apply Guy 2027 internships

The default and recurring source catalogs include
https://github.com/ApplyGuy/2027-Internships. Repository, main-branch README,
and JSON export aliases normalize to that repository URL; tracking parameters
are removed by the existing URL canonicalizer.

`GitHubSourceAdapter` reads the published
[JSON feed](https://raw.githubusercontent.com/ApplyGuy/2027-Internships/main/data/internships.json)
through the existing cached HTTP client. Each row retains its source ID,
company, title, location, posting date, category, and season evidence. Unknown
seasons remain unknown. The employer's `listingUrl` supplies both posting and
application URLs; the feed's `url` is accepted only when it also links outside
Apply Guy. Existing relevance and eligibility filters still apply.

An unavailable or malformed feed falls back to the main-branch README through
the existing GitHub REST/raw transport. Both Software Engineering and Product
Management tables are parsed. Their Actions cells can contain two badge links:
the extractor excludes the Apply Guy action and selects the original employer
listing. Rows without an employer destination are skipped. Feed failures remain
visible even when the README succeeds.

The repository advertises a rolling window of listings posted in the last 30
days. Both retrieval paths therefore set `inventoryComplete: false`. A listing
aging out of this source does not authorize marking it closed in the database.

Verified October 15, 2026 with an isolated live crawl: 592 feed rows inspected,
583 jobs admitted by the existing pipeline, all 583 with direct application
links, and no retrieval failures. The verification used a temporary output
directory and did not change the main internship database.

Run a source-only import with the normal crawler command:

```sh
npm run scout -- --source https://github.com/ApplyGuy/2027-Internships
```

Regression coverage is in `tests/applyGuySource.test.ts`, including feed
extraction, aliases, invalid records, original-link selection, README fallback,
transport failure, and lifecycle coverage through `InternshipCrawler`.
