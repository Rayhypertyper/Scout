# Michelle Okolie's Canada tech internships

The default dashboard and recurring crawl catalog include
[michelleokolie/canada-tech-internships-summer-2027](https://github.com/michelleokolie/canada-tech-internships-summer-2027).
Repository, summer README, off-season README, and their raw URLs share one source
identity. Tracking parameters are removed; other branches and contribution files
are not aliases of the configured source.

The GitHub adapter fetches only `README.md` and `OFFSEASON_README.md` on the
published `add-internship-bot` branch through the existing REST/raw transport.
It falls back to the same raw files if the API is unavailable or rate limited.
It does not traverse contribution files, issues, or employer application pages.
An unavailable seasonal file remains visible as a source retrieval failure while
successfully retrieved listings from the other file are retained.

The parser handles HTML and Markdown application badges, grouped `↳` employers,
and HTML line breaks between locations. It retains source posting dates and
published application destinations, including requisition query parameters.
Rows marked closed with text or `🔒`, orphan grouped rows, and rows without an
application destination produce no job. Empty seasonal tables remain empty.
Existing internship admission, classification, and user matching rules apply.

This is a curated third-party list, so collection always reports
`inventoryComplete: false`. Disappearing from a later README does not establish
that an employer closed a stored listing.

Run only this source with:

```sh
npm run scout -- --source https://github.com/michelleokolie/canada-tech-internships-summer-2027
```

Regression coverage is in `tests/michelleCanadaSource.test.ts` and includes
transport fallback, URL aliases, parsing, cancellation, partial retrieval, and
repeat-crawl lifecycle persistence.

Verified October 15, 2026 with an isolated live crawl: both seasonal files
retrieved, 18 rows inspected, 17 internships admitted, and no retrieval failures.
The off-season table was empty. Temporary output was removed after verification;
the main internship database was untouched.
