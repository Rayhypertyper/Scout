# Posting identity, source copies, and hiring cycles

Persistence identifies a specific posting from its normalized posting/application
URL or employer requisition. Discovery-service IDs (including CSJobs' frequently
reissued IDs) are not employer requisitions. Keep unresolved underlying records
until their URLs establish a posting match; a descriptive match must not destroy
the evidence needed when a source link resolves to a different requisition later.

The board and saved-decision matcher also group source copies when at least one
side has only discovery-service URLs and both have the same normalized employer,
role and city (or country-scoped remote location). Normalize Tower Research,
Tower Research Capital and Capital de Recherche Tower to the same employer.
Ignore the presentation of a hiring season/year in the title while checking
explicit season/year conflicts separately. Missing season/year is unknown, not
proof of a new cycle. Different direct requisitions, cities, teams/specialties,
student versus nonstudent roles, and known conflicting hiring cycles stay separate.

Historical matching uses a rolling 90-day window, with the exact
cutoff excluded. Stored listings use `last_seen_at`, not their original discovery
date or a failed check. Applied/Skip matching uses the action's `created_at`.
Application history, stages and ownership are retained after this window; only
its effect on board visibility expires. The dashboard invalidates decision
caches when actions expire, even without database writes or a restart.

An Applied decision also stops hiding a role if the employer republishes or
reopens it at least one calendar month after the application was marked. The
crawler gives each confirmed repost its own listing ID, so a new decision
preserves earlier application history. The board uses the repost time for
freshness and ordering. Ordinary recrawls and discovery-board dates do not
establish a repost. Skip decisions keep the 90-day window.

A URL rediscovered after no matching sighting for 90 days is a new
occurrence. A deterministic extractor ID collision receives a separate ID so it
cannot overwrite the old posting or inherit its application state. Crawler
unchanged checks, persistence consolidation, batch merging, and board merging
all respect the window. A known new term/year is a separate occurrence even
inside that window. Merge the visible board before counts and pagination.

Saved decisions include an action-time posting-context snapshot. It retains the
original cycle and any known employer destination after the source row is removed
or the redirect cache expires. Rebuild legacy contexts from the account's action
columns and joined listing when a snapshot does not exist. Use the same matcher
for list visibility, detail access and deadline notifications; unconditional URL
or listing-key suppression must not bypass the new-cycle check.

Grind's changing `/j?t=…` tokens cannot identify an employer posting. The crawler
resolves these public application links with a bounded HEAD request and reads
only the Location header; it does not follow the destination or submit anything.
Successful employer destinations are cached in `listing_destinations` for at
most fourteen days. Failed, generic, unsafe or unresolved destinations retain
the source link and are never treated as proof of a duplicate. Document crawling
retains the existing robots policy. Legacy board rows and saved decisions also
use recent destination mappings, including actions whose original row was removed.

Ashby employer slug/UUID casing and application suffixes normalize to the same
posting. Requisition extraction must never mistake `/apply` for a job ID.
Workday matches employer tenant plus requisition across careers sites, locales,
display titles and trailing presentation suffixes, including nested application
routes. Different Workday requisitions/employers remain separate.

iCIMS identifies postings by the employer hostname and numeric `/jobs/<id>`
segment. Display slugs, the trailing `/job`, and application routes do not
create another posting. These URLs are job pages, not careers landing pages.
Legacy iCIMS rows receive the same employer/requisition index on startup;
the board groups existing copies immediately and persistence consolidates them
when that posting is next observed. Different requisitions and employer hosts
remain separate.

SuccessFactors `career_job_req_id` and Microsoft Careers `pid` identify
query-based postings on their respective ATS hosts. A careers search URL without
a posting ID remains a shared landing page and cannot establish a duplicate.

Regression tests cover Steel's dated/undated copies, CIBC's rotating CSJobs IDs,
Tower's English/French names, decisions older than one month, explicit new
cycles (including reused URLs), deleted original rows, Solink-style rotating
redirects, ProCogia matching, exact expiry, preserved history, account scope,
pagination/counts, detail access, cache invalidation and distinct postings.
