# Dashboard fast API

The dashboard read path has a compact, server-filtered contract. The legacy
`/api/data` snapshot is retired and returns `410 Gone` for all methods, without
reading SQLite, refreshing live sources, or building the full payload. The
current frontend uses the routes below.

Public feed entry links start their first 100-role request from a small async
module in the document head while the main application downloads. Bare `/jobs`
and `/jobs?view=all` entries prime Canada's default filters too. The application
consumes that request only when its resolved filters match. Static imports and
preloads share dependency-versioned URLs, so return visits reuse immutable assets.

Every role list always sorts by durable `firstSeenAt` descending, falling back to
`discoveredAt` only when first-seen is unavailable. Posting dates, last-seen
updates, relevance scores, saved preferences, and older sort links cannot
promote an older discovery. This also applies within Matches and saved roles.
The control reads **Newest found** on every tab. All cards and role details show
relative discovery age, including on mobile; unknown discovery stays explicit.

Canada receives the newest 100 roles first, then fetches the remainder in one
request, up to the existing 5,000-role cap. Other tabs use batches of 100. No
request waits for scrolling, and unopened tabs are fetched only when opened.
Additional cards are appended in groups of 40 with yields for input/paint. Cards
below the viewport use `content-visibility` so a loaded feed remains scrollable
without laying out every offscreen card on each frame.

Canada's open/new/updated views use a separate catalog. A covering SQLite
expression index selects primary locations before full payload hydration. The
index automatically tracks inserts and payload-only updates from every writer;
Canada uses the same location parser and legacy normalized-location fallback
as its cards. Closed/all-status views use the full catalog. Account decisions,
visibility, and duplicate rules still apply. Other tabs' counts remain unknown
until their full catalog has been requested, rather than showing partial counts.

The local server prewarms Canada instead of the full worldwide catalog. It
persists the completed Canada projection in a private `.dashboard-cache` directory
beside SQLite, using atomic writes and mode 0600. A restart can reuse it only
when the account, database identity, content/action/destination/verification
revisions, time windows, and runtime source fingerprint all match. Missing,
outdated, malformed, oversized, or unwritable caches fall back to the indexed
live read. This cache is an optimization, never an authority for stale data.

Background work yields between requests, pauses while the page is hidden, and
resumes when visible. Tab/filter changes and account-action invalidations cancel
obsolete requests; a changed catalog restarts from a fresh head so offset pages
from different revisions cannot be combined.
Failed background continuations retain the newest roles already on screen;
they cannot replace the usable feed with an unavailable state.

Return visits to the public all-internships view paint a local preview before
waiting for the network. The browser stores up to six exact filter views, with
500 public card records per view, for at most seven days. It excludes account
actions, matching evaluations, account counts, authentication data, descriptions,
and crawl diagnostics. Matches still require the verified account and are not
persisted in this preview cache. Applying, hiding, or undoing a role clears the
previews, and an empty live result removes its old preview.

A cold view shows a visible loading explanation alongside its skeleton. After
five seconds it explains that the listing service is taking longer than usual;
filters remain usable. A role-page request times out after 30 seconds and offers
Retry, while filter changes cancel superseded requests without showing an error.
Status polling keeps an empty failed view on Retry until the user retries or
changes a filter; saved-listing previews still revalidate in the background.

The UI labels previews `Updating listings…`, replaces them with the live head,
and resumes pagination only with the live revision. Failed revalidation retains
the preview with `Showing saved listings`; later visible polls retry the live head independently of pending status diagnostics. Polling
does not restart a pending head request. Hidden pages pause polling and check
immediately when visible again. The public `/jobs?view=all` HTML does not contact
the authentication provider, and dashboard fonts are served locally.

`tests/returnVisitBrowser.test.ts` checks a four-hour-old preview against a
ten-second live response, replacement by fresh cards, and failed revalidation.
Use the in-app browser for interactive verification when browser selection is
restricted to Codex.

`/api/applications` is still used by the application tracker. Reads require a
server-verified, email-confirmed session. `/api/actions` (POST/DELETE) and
`/api/applications/status` (POST) also require that session, same-origin access,
and a CSRF token. Applications, action aliases, hidden roles, counts, validators,
and caches are scoped to the authenticated account. Public role/status reads
use an empty action scope for anonymous users.

SQLite account actions live in `user_listing_actions` and
`user_listing_action_identities`, with composite keys including `user_id`.
Startup copies previously owned rows into this store once. Unowned rows are
preserved in `legacy_listing_actions_quarantine`; they are never assigned to
the first user. The original local action store remains available to offline
tools, but HTTP routes cannot read it. Migration requires a server restart and
runs inside the existing startup write transaction.

Historical application recovery requires an explicit ownership statement kept
in private local storage. The storage and recovery rules are documented in
[Application ownership and recovery](application-ownership.md).

## Analytics

`GET /api/analytics` reads crawler inventory totals, recent runs, and source
health from a single SQLite read snapshot. It does not build role cards or
contact the authentication provider. Inventory totals cover all stored crawler
roles, independently of the current feed's filters or account decisions. A
covering index keeps the summary read small even when descriptions are large.
Public edition responses omit crawler run and source diagnostics.

`GET /api/analytics/account` separately verifies the session and counts the
account's full saved decisions. Closed or no-longer-visible roles still count.
An anonymous response has null counts, never an apparent zero history. The UI
identifies the connected account and offers sign-in or retry when these counts
cannot load; crawler analytics remain usable while account access is pending.

## `GET /api/roles`

Query parameters:

- `tab`: `main`, `canada`, `summer`, `internship`, `quant`, or `non-intern` (default `canada`, matching the initial dashboard view).
- `status`: `open`, `new`, `updated`, `all`, or `closed` (default `open`).
- `q` (or `search`): server-side case-insensitive search over the same card/search fields as the current dashboard.
- `category`: a category value, or `all` (default `all`).
- `season`: `winter`, `spring`, `summer`, `fall`, `unknown`, or `all` (default `all`). The `unknown` value selects roles without a detected internship season.
- `sort`: every role list uses `recent` (newest first-seen timestamp, with
  `discoveredAt` as a fallback). Older recognized sort values are accepted for
  bookmark compatibility and normalized to `recent`. Rechecks, posting dates,
  match scores, and saved preferences do not promote older discoveries.
- `limit`: page size, default 8 and bounded to `1..5000` for Canada or
  `1..100` for other tabs (zero, negative, and
  non-integer values are rejected with `400`).
- `offset`: stable offset into the sorted result, default 0.

The response is `dashboard.roles.v1`:

```json
{
  "contract": "dashboard.roles.v1",
  "version": "...",
  "contentVersion": "...",
  "filters": { "tab": "canada", "status": "open", "category": null, "season": null, "search": "", "sort": "recent" },
  "filterMeta": { "tabs": [], "tabCounts": {}, "categories": [], "seasons": [], "statuses": [], "sorts": [] },
  "stats": {},
  "counts": {},
  "appliedRoleCount": 0,
  "scan": {},
  "pagination": { "limit": 8, "offset": 0, "total": 0, "hasMore": false, "nextOffset": null },
  "items": []
}
```

Each item contains card fields only: identity, company/title, locations,
application/posting/source links, technologies/categories, lifecycle and
availability, timing, score/reason, and action context. Descriptions,
qualifications, normalized location structures, crawl diagnostics, and action
collections are intentionally omitted.

The crawler commits usable listings as soon as each listing's extraction and
application-link checks finish. Optional facts that cannot be found remain
unknown. Publication does not wait for sibling detail requests, source
settlement, or the full crawl. Missing-listing reconciliation still happens
only after complete source coverage has been established at the end of a run.

Both `/api/roles` and `/api/changes` include `contentVersion`, which identifies
the catalog and action content independently of crawl heartbeat/progress
updates. The browser checks every five seconds while visible and reloads the
head of the list when that content changes, including during an active crawl.
A temporary cached response retains its own content revision, and the browser
retries until its rows catch up. Offset pages from different content revisions
restart from the head instead of leaving newly inserted roles unseen.

Catalog builds use a coherent WAL read snapshot so continuous listing writes
can advance the visible catalog between polls. Action, identity, verification,
and database-file changes still invalidate unsafe snapshots. Date-only posting
dates display calendar precision (`Today`, `1d ago`) instead of inventing an
hour count from midnight.

Fixed title, relevance, location, eligibility, freshness, content, link, and
handled policies are applied before the list is constructed. Excluded and
handled roles are absent from active list results; SQLite retains the historical
record for lifecycle tracking.

## `GET /api/roles/:listingType/:listingId`

`listingType` is `internship` or `grind`. A role is looked up directly by
listing identity (it does not rebuild the list index). It is returned as
`dashboard.role.v1` with the full description, qualifications, provenance,
links, and metadata needed by the details view. Only a missing role returns
`404`.

The detail `version`/ETag is scoped to that role plus the minimal action,
verification, run, and board context needed by the details view; it need
not equal the list snapshot version.

## `GET /api/changes` (also `/api/status`)

Both role-list and changes responses include `failures24h`: every individual
`failed_pages` record from the rolling past 24 hours, newest first (then highest
ID for matching timestamps), across all crawl runs. Each record includes `id`,
`run_id`, `source_url`, the failed page `url`, `error_type`, `status_code`,
`message`, `retry_count`, and `occurred_at`. The list is neither grouped nor
limited; `errors24h` equals its length. Failure details renders these records.
The existing `failures` field still contains grouped latest-run diagnostics.
Response validators include the 24-hour failure IDs so expiration updates the
list even when no crawl or database write occurs.

Cold deadline-alert reads use the `internships_open_deadline_idx` partial index
to read only open rows with deadline evidence. The index is installed at normal
schema initialization (restart after upgrading); old read-only stores retain a
compatible query fallback. The alert cache still follows account decisions,
content revisions, and deadline-window changes.

Returns `dashboard.changes.v1` with the current opaque `version`, scan/run
status, and lightweight live-board status. Send the returned `ETag` as
`If-None-Match` on the next poll; an unchanged version returns `304` with no
body. Validators are weak semantic ETags so the same logical JSON can be
revalidated across gzip/Brotli and identity representations. `GET` and `HEAD`
are supported; responses include `Content-Length` and vary on
`Accept-Encoding` and `Cookie`. Brotli/gzip are selected using standard wildcard and
quality-value negotiation for bodies at least 1 KiB. A `304` has no payload
framing headers; `200`/`HEAD` representations carry `Content-Length`.
Live API and static responses share the bounded compression cache and Brotli
quality 5; HEAD does not perform compression. Responses are private
and revalidated (`private, no-cache, must-revalidate`). The version covers
role/action aggregates, every exposed latest-run progress/error/finish field,
scan state, live-board status/attempts, and the resolved link-verification
artifact revision. It also includes the server's local calendar day so clients
automatically revalidate at midnight when relative posting labels change.
The SQLite data revision is included as a final invalidation boundary for
legacy writers that change payload fields without refreshing `content_hash`.
The latest run is read after that revision boundary; if a progress, heartbeat,
error, status, or finish commit crosses the read, the post-read check retries
from a fresh snapshot (up to the same bounded limit used for list
construction). Detail and changes responses perform the same post-read
revision check, returning `503` rather than mixing run status with an older
validator during persistent write churn.

The `updated` status is intentionally narrower than a raw lifecycle check: it
contains only roles that are currently open, eligible for the selected tab, not
marked NEW in the 16-hour banner window, and whose lifecycle is
`UPDATED`.

The `new` status likewise excludes closed roles: it requires the listing to
still be inside that 16-hour NEW window and currently open, with the same tab
and eligibility rules as the other filters.

Tab membership follows the fixed dashboard tabs: **All** contains active roles
that pass the crawler's hard policies, **Canada** selects roles in the target
Canadian geography, and **Summer** selects internship/co-op roles with the
configured Summer placement signal. These tabs may overlap.

List construction rechecks the SQLite revision after reading role rows. A
concurrent commit causes the in-progress snapshot to be discarded and retried
up to a bounded limit, so returned cards and `version` cannot describe
different database revisions.

The server prewarms this compact index from the resolved `--database` and
`--output-dir` configuration before it starts accepting HTTP requests. The
prewarm is read-only and uses the durable board projection; it never starts a
crawler or performs a live board request. A configured local personal workspace
prewarms its owner's isolated account projection; other deployments prewarm
the anonymous catalog. It has a bounded 15-second startup
wait and falls back to normal on-demand construction if the database is
missing, busy, or otherwise cannot be prewarmed. Set
`DASHBOARD_SKIP_FAST_PREWARM=1` only when deliberately trading first-request
latency for immediate listen startup. A recent durable board cache is reused
while its configured cache TTL is valid; revalidation resumes after the TTL.
Verification-artifact reads use nonblocking handles and bounded deadlines.
Startup verification work is not coalesced into request reads, so a stalled
FIFO or damaged artifact can only fail prewarm; it cannot strand later list,
detail, or changes requests. Requests fall back to the existing null
verification projection after their bounded read deadline until the artifact
becomes readable again.

Before listener readiness, the dashboard records the successful prewarm's
SQLite data revision, file generation, content key, and latest-run projection.
It initializes the run watcher in baseline-only mode, reconciles that revision,
and performs at most two bounded startup reconciliation attempts if a durable
role/run commit crossed the prewarm-to-watcher handoff. The watcher is armed
only after this reconciliation, so an unchanged startup does not incur a
second build and a commit in the handoff cannot be silently treated as
prewarmed. The listener-start path is idempotent for the prepared database
generation; it reuses the existing watcher handle/cursor/timer rather than
re-baselining it, then performs one immediate bounded poll so a terminal
commit in the handoff is scheduled before the first request. A deliberate
shutdown, database-path change, or detected file-generation replacement still
creates a fresh watcher.

When the dashboard-owned crawler durably commits a completed run, it starts a
deduped background rebuild for the new role revision before finishing the
legacy export projection. This observer is read-only, uses the same bounded
verification path, never refreshes the live board, and is not awaited by run
control. If it fails or times out, the next request performs the normal
coherent on-demand rebuild; it cannot change the committed run status or serve
cards with a mismatched version.

Because launchd may run the scout in a separate process, the resident dashboard
also polls only the durable `crawl_runs` terminal state every two seconds. It
records the current terminal run as a startup baseline (so startup prewarm is
not immediately repeated), ignores RUNNING heartbeat/progress writes, and
queues one coalesced prewarm when an external run reaches `COMPLETED` or
`FAILED`. The prewarm begins only after the terminal row is visible, and its
SQLite revision/snapshot checks still discard a read that races a final write.
Rapid terminal runs collapse to the newest durable revision; an atomic DB file
replacement or recovery from a missing path is treated as a new generation.
The watcher is read-only, performs no crawler or network work, uses an unref'd
timer, and closes its read handle when the dashboard server closes.

After the listener is ready, the dashboard starts one configured source scan
unless a fresh durable run already owns the database. Startup scan scheduling
is deliberately independent of index prewarm: success, timeout, a missing
verification artifact, and other prewarm failures all continue to the same
run-control path. `DASHBOARD_SKIP_STARTUP_SCAN=1` is an explicit local/test
switch; the dashboard launch agent sets it because the separately supervised
scout scheduler owns automatic catch-up. The scheduler checks freshness every
minute, around the clock, and starts a full crawl when the last successful
full crawl started at least 90 minutes ago. It retries failures after five
minutes and catches up after login or wake. The dashboard owns explicit
`/api/refresh` or `/api/scan` requests. Both paths use the same heartbeat lease and refuse a
second fresh run; expired RUNNING rows are recoverable.

The in-process index cache separates role-card content revisions from dynamic
scan and board status metadata. Changes to status, heartbeat, attempts, or
errors still update the public version/ETag, but can refresh metadata without
reparsing unchanged role cards. Role/action/membership, completed-run
boundary, verification, and board-job changes invalidate the content
projection. A local-day change invalidates the public representation so
relative-date sorting and ETags remain correct; run-only SQLite writes still
change the public revision without forcing a card rebuild.

Parsed candidates and their immutable duplicate/action identities are retained
separately from account projections in a bounded catalog cache. Applied,
Can't-fit, application-stage updates, and undo invalidate account visibility and
filtered pages while reusing that catalog. Handled candidates remain available
for undo. Shared catalog prewarming can therefore serve signed-in accounts
without reparsing role payloads; account counts, aliases, hidden roles, and
validators are still rebuilt from the current account revision. Catalog, board,
verification, edition, and database-generation changes replace the candidates.

Cold catalog builds classify each role's internship status once and reuse its
card's location and season facts for tab membership. Requests waiting on the
same build can consume its completed coherent crawl snapshot even if more
listings arrived while they waited. The snapshot retains its own content
revision and must still pass the current account-action, file, board, and
verification safety checks; a crawl-only update does not force another full
build before the waiting request can return. This also applies when a role or
heartbeat commit lands during final hydration or the response safety check.
Account-action/identity counters, destination mappings, verification artifacts,
and file generation are rechecked independently so ordinary crawler writes do
not reject a safe response. Rows outside the NEW-banner window skip the
historical membership lookup during cold catalog scans.

Catalog refreshes also reuse individual unchanged rows, including policy
rejections. A bounded cache retains at most 75,000 row projections in each of
two dependency contexts. Revisions hash the actual payload bytes and lifecycle
metadata, so payload-only writes still invalidate cached rows. Link-resolution,
edition, and database-file changes invalidate their context. LinkedIn link
verification is rechecked separately on each catalog build, including newly
verified and revoked links, without reparsing unchanged payloads.
SQLite no longer reparses every payload just to extract its relevance score;
the validated payload supplies that value during projection.

`scan.active` is lease-aware: a `RUNNING` database row is active only while
its heartbeat (or start time on legacy databases) is within the configured
run-lock window. Stale rows are reported as inactive so a crashed worker does
not disable Refresh indefinitely; a crawler that continues heartbeating may
run for longer than that window.
`scan.terminationRequested` is true only for an active run whose durable
`cancel_requested_at` marker is non-null; uncancelled and legacy rows project
that field as null consistently across `/api/changes`, `/api/refresh`, and
`/api/scan`.

## `POST /api/sources`

Adds a canonical HTTP(S) URL to the durable source catalog and starts a crawl
of that source. Future full crawls include it alongside the existing catalog.
If another dashboard-owned crawl is already active, the source crawl is queued
behind it. The crawler uses deterministic ATS/API,
HTML/JSON-LD, Markdown, and bounded browser extraction; no LLM is involved.

Request body:

```json
{ "url": "https://company.example/careers" }
```

The response is `202` when the crawl starts or is queued, and `200` when the
source is saved while an external run prevents immediate scheduling. Invalid
or credential-bearing URLs return `400`.

Mutations (`/api/actions`, `/api/terminate`, `/api/refresh`, and `/api/scan`)
remain write endpoints and return minimal acknowledgements. Refresh/scan do
not rebuild or embed the legacy full snapshot.

When `DASHBOARD_SKIP_LIVE_BOARD=1` is set, dashboard display and action paths
reuse the cached board projection and make no live-board request. Refresh/scan
does not issue an additional dashboard board request; the configured scout
source scan remains crawler-owned. Startup schema/action-identity migration
uses a busy timeout and one immediate transaction; the scout database
constructor uses the same serialized migration/backfill boundary so concurrent
dashboard/scout starters cannot observe a partial schema or identity
backfill.
