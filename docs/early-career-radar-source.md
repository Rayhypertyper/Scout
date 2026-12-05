# Early Career Radar

The recurring catalog includes `https://earlycareerradar.com/summer-internships?locations=all`.
The public listing embeds the full job inventory in Next.js Flight scripts;
the initial 40 grouped table rows and the Load More control expose only a
small part of that inventory. The source adapter reads the embedded feed,
including records split across streamed script tags. Malformed or duplicate
identities fail validation rather than certifying a silently reduced inventory.

If the public listing markup cannot be parsed, the crawler can render the
same public page once and read its embedded feed. Both paths respect the
publisher's public access rules. HTTP access restrictions and rate limits end
retrieval for that run and retain previously captured listings. The public
listing and advertised sitemap both returned HTTP 403 to the scheduled
crawler's network on December 2, 2026.

## October 25, 2026 repair

Recent runs fetched every active first-party detail page after reading the
feed. The last settled source pass, run 1012, visited 6,028 pages for 6,027
feed records. Subsequent full runs repeatedly exceeded their 45-minute limit
while Radar detail requests were still running, leaving this source unsettled.

Every run now analyzes the complete feed and publishes accepted records in
batches of 64 before requesting optional detail enrichment. Detail enrichment
has a separate maximum of 40 requests per run, with 10-second request deadlines
and no immediate detail retries. Reservations stored in source strategy metadata
rotate these requests across runs and process newly discovered or changed rows
before periodic rechecks. The normal detail recheck TTL controls repeat work.
Reservations are saved before enqueueing, so restarts and failed details do not
continually repeat the first batch. Removed and explicitly closed rows are
pruned from that checkpoint.

Previously acquired descriptions remain attached to matching identities.
Records whose descriptions are still missing say so explicitly. Listing
inventory coverage is independent of optional detail coverage, and outbound
employer destinations retain unknown availability until separately verified.
Stale outage recovery retains prior jobs, reports incomplete inventory, and
does not advance optional detail reservations.

## Verification

The in-app browser exposed 6,068 unique feed identities and 6,068 application
links. An isolated live crawl inspected all 6,068 records, retained 5,871 jobs
after existing analysis and deduplication, and completed source processing in
26,738 ms with 41 pages visited, 40 optional details, no failed pages, and
trusted complete inventory. A subsequent live run through the compiled
scheduled-worker entrypoint completed in 15,297 ms with the same complete
inventory and a different set of 40 details. The persisted checkpoint contains
80 distinct reservations in two batches of 40. Two intervening checks with
sandbox DNS failures retained all jobs, reported incomplete inventory, and
left the checkpoint unchanged. Verification data and `verification.json`
are kept under the ignored `output/early-career-radar-verification/` directory.

Regression tests cover full inventory accounting beyond 5,000 records, feed
publication before details, bounded rotating batches across restarts/failures,
changed records and TTLs, streamed scripts, malformed identities, stale
coverage, first-party 404s, and preservation of prior descriptions and links.
The targeted crawler suite has 79 passing tests. Type checking, the production
build, and lint for the changed files pass.

The installed launch agent starts `dist/src/scheduler.js`, which launches a
fresh `dist/src/index.js` process for each scheduled crawl. Rebuilding updates
future worker processes without changing the launch agent or restarting an
already-running crawl.
