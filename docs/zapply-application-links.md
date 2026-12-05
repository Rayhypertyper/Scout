# Zapply application links

Zapply repository Apply buttons point to `zapply.jobs/l/d/<listing>` (also
recognized on `zapply.com`). These are discovery redirects. The crawler reads
their public HEAD redirect headers and stores the exact employer/ATS URL in
the application, posting and qualification links. It follows at most five
wrapper hops, including the relative trailing-slash redirect, without loading
the employer page. Successful destinations use the shared fourteen-day cache.
The `s` referral parameter does not identify a different requisition.

A redirect to Zapply's general jobs page, another aggregator, an unsafe URL,
or an unresolved link is not a usable employer destination. Known role metadata
is retained with unknown employer availability. When no employer destination
can be recovered, Apply opens a Google search for the company name and job
title. This also applies to legacy dashboard results, browser previews,
watchlist snapshots and saved applications. Resolution failures do not close
or delete the historical posting. A recovered employer URL takes priority over
the search fallback; the search URL is never stored as a requisition identity.

Repair previously saved links with:

```sh
npm run resolve:zapply -- --database output/live/internships.db
```

The command backs up the database before resolving links, writes a JSON report,
and promotes verified mappings into stored listing and application links.
Listing IDs, observation dates, availability, application stages and account
ownership stay intact. Existing decision aliases are retained alongside their
employer URL aliases. Requests use bounded concurrency (default four, maximum
eight), manual redirects and an eight-second timeout per link.
