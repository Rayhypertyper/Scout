# Levels.fyi internships

The recurring catalog includes Software Engineer internships in the United States and Canada posted within the past 14 days. A selected `jobId`, pagination state, tracking parameters, and relevance sorting normalize to one source identity. Additional search filters remain part of the source identity.

## Retrieval

The adapter first checks `settings.outputDirectory/levels-fyi-browser-capture.json` for a recent, complete public browser capture. The capture must match the exact source filters, contain every advertised unique job with its full description and employer destination, and have no unresolved failures. The capture and every detail must be younger than `cacheTtlMs` (six hours by default); future timestamps, mismatched identities, unsafe destinations, partial counts, and invalid descriptions are rejected. Capture reads are reported as cache hits with their original capture time, not as live page fetches.

Without a valid capture, the HTTP adapter uses `https://api.levels.fyi/v1/job/search` and `/v1/job/{id}`. HTTP 402 means direct API access requires payment; it is not retried as a transient transport error. The API origin's robots policy and redirect checks remain enforced.

After an API payment error, the crawler tries the normal public website through a source-owned browser context. The user explicitly requested this public website route on October 15, 2026 despite the website's robots exclusion. This exception is scoped to this adapter; shared robots settings and employer-link policies remain unchanged. A persisted `levelsFyiPublicWebsite` strategy flag selects the website directly on later runs, avoiding repeated requests to the paid API.

The current website layout exposes filtered company previews through numbered public page links. The adapter follows these links and verifies that every page retains the original search filters. The public `View all open roles` control opens a company view with the same filters, and `Back To All Companies` returns to the prior results page. The adapter compares each expanded company's distinct job IDs with its advertised count and includes jobs hidden from the previews.

Selecting a preview opens a detail panel inside the filtered page. The adapter reads the panel after the selected job ID and visible description agree. It attempts up to 24 panels per crawl across the results and company pages. Previews whose panel is deferred or unavailable retain unknown employer availability. Upstream access errors and incomplete coverage remain visible in source health.

For the older layout, the website adapter follows the public `View all open roles` controls and waits for the website's own matching filtered request before reading the DOM. A denial from the website remains a typed failure.

The browser manager uses the bundled full Chromium engine (`channel: "chromium"`) in modern headless mode, retaining the configured crawler user agent. The separate headless-shell executable receives an empty HTTP 403 from this source before page hydration. Install the full engine with the existing `npx playwright install chromium` command; a shell-only install is insufficient. Document errors preserve their HTTP status in source health; 429, server errors, and missing pages remain distinct from access denials.

Source-owned pages allow images to load normally. Aborting Levels.fyi's logos causes its image-error handler to request the same fallback logo indefinitely, overwhelming the browser request lane. Other resources retain the shared browser policy. A missing or unfinished filtered response gets at most one ordinary page reload; HTTP 402 is not retried. Response-body completion has a deadline as well as response-header and DOM readiness. A readable first page does not count as a completed acquisition when company pagination fails. Unverified previews are reported in coverage notes and never imported as a complete inventory.

Both layouts preserve date and location filters and newest-first sorting. The adapter checks company and job totals against unique job IDs. The current layout keeps verified previews if totals change or later pages become unavailable, and reports the result as partial. Website DOM dates are relative labels, so parsed dates have day precision and stay out of website checkpoint fingerprints.

## Persistence

The flattened inventory is processed newest first. Company grouping can put an older role on page one before a new role on a later page, so discovery never stops at the first known ID or a date watermark. Job details can be reused when the summary fingerprint matches, the saved job is open without a retrieval failure, and its detail checkpoint remains within `cacheTtlMs` (six hours by default). Reused summaries preserve the previous detail verification timestamp. Deterministic rejections reuse their checkpoints; failed retrievals and destination resolution remain retryable.

Checkpoints use existing SQLite source-strategy metadata and listing identity indexes. Accepted jobs are published as they become ready, with checkpoint writes every 25 inspected records and at settlement. Captured details keep their individual original verification timestamps in both job records and checkpoints; replaying a capture never extends their verification age to the time of import or capture completion. Country evidence is checked independently because the upstream filtered results can include overseas jobs, and role relevance is checked because its internship filter can include permanent and graduate roles.

This is a rolling discovery window. Jobs missing from it are retained rather than closed due to absence; explicit source expiry dates still apply. Browser concurrency, host pacing, source cancellation, and source context cleanup use the shared browser manager.

## Live verification, October 15, 2026

The in-app browser successfully traversed **all 20 outer company pages**, expanded every full three-row preview, and exhausted nested company pagination. Five outer pages initially displayed `Something went wrong`; a later ordinary browser navigation succeeded on all five. The resulting **256 unique listing IDs across 97 companies exactly matched the displayed totals**. All **256 full descriptions and original application destinations** were then collected from public job details, with no unresolved detail failures. The description corpus contains 1,423,863 characters.

Evidence and exports are saved under `output/levels-fyi-public-2026-10-15/`:

- `browser-inventory.json`: complete listing inventory, outer page URLs, and company counts.
- `browser-details.json` and `jobs.json`: full public job details, employer destinations, capture timestamps, and completeness metadata.
- `inventory.json` and `listings.csv`: combined listing/detail exports for review.
- `crawl-verification.json`: the subsequent normal crawler/database run and its actual filtering/persistence outcome.

The verified complete capture is installed at `output/live/levels-fyi-browser-capture.json` for normal crawler processing. Raw exports retain source classification and displayed posting ages/compensation; they are not employer salary verification. The source includes overseas, permanent, and graduate roles that normal admission can reject.

Live crawl **866** completed successfully using that capture: **256 postings inspected, 236 internships after filtering/deduplication, 236 direct application links, and zero failed pages**. SQLite's persisted `source_run_results` row independently confirms `status=success`, `completed=1`, `jobs_discovered=236`, and `failure_count=0`. The normal run persisted 198 new records, 35 updates, and 10 unchanged records after database identity reconciliation. The compiled capture loader also validated all 256 records. Build, type checking, focused lint, and all 44 focused tests passed.

The separate automated browser runtime retrieved the first filtered page and Zipline's expanded group, then the website's own Skydio request returned HTTP 402. A browser-native user-agent check and slower navigation produced the same denial; the experiment was reverted. **Fresh unattended website acquisition remains unverified in that runtime.** The completed in-app browser capture recovers the current source; its finite TTL prevents silently treating it as a permanent live feed. After expiry, the normal API/website path is attempted and any remaining denial is reported.

Validation: `npx vitest run tests/levelsFyiCapture.test.ts tests/levelsFyiBrowser.test.ts tests/levelsFyiSource.test.ts tests/browser.test.ts` covers capture completeness/identity/freshness, changed descriptions/destinations, capture-to-database processing without Levels.fyi requests, rendered parsing, full descriptions/application links, stable fingerprints, outer/nested pagination, lost filters, repetition/truncation, website denials, API-payment fallback, durable strategy selection, checkpoint reuse, and existing browser lifecycle behavior. API transport tests continue to enforce robots policy independently of the website route.

## Recurring-runtime verification, October 16, 2026

The latest full-catalog scheduled run at investigation time was **877**, started at **12:55:26 p.m. America/Toronto**. Its persisted Levels.fyi result had zero pages/roles, `completed=0`, and a 15,448 ms timeout waiting for the website's matching filtered request. Runs 871–876 recorded the same initial-request timeout. The installed `com.internshipmatic.scout` launch agent uses this checkout's `dist/src/scheduler.js`, which starts `dist/src/index.js`; both the scheduler and dashboard point to `output/live/internships.db` and `output/live/`. The separate `.runtime/main` checkout is not this service's worker path.

The capture at `output/live/levels-fyi-browser-capture.json` was captured on October 15 at `20:44:25.884Z`; it is expired and was neither refreshed nor relabeled as fresh. Runtime diagnostics reproduced the fallback-logo request loop. After allowing normal source image loading, the compiled worker reached the filtered first page promptly, then the website's own Zipline expansion request returned **HTTP 402** with a payment requirement. An ordinary Chromium runtime with native user-agent settings produced the same denial. A direct public company-page load did not yield a verifiable filtered inventory. The in-app browser could still display the filtered public page and the four Zipline roles; that does not establish an unattended runtime acquisition path.

**Crawl 883** ran the normal compiled CLI worker restricted to Levels.fyi, against the live database and output directory. It settled in **1,782 ms**, with **one verified page**, **two browser navigations**, **228 advertised jobs**, and **seven unique preview jobs observed** before the denied expansion. It persisted `status=access_denied`, `http_status=402`, `completed=0`, `trusted_inventory=0`, and `inventory_status=incomplete`. Complete discovered/inspected jobs, filtered jobs, duplicates, persisted new/updated/unchanged jobs, and jobs published by this run were **all zero**. No historical records were closed. The database retained 256 historical source associations; retained associations are not fresh acquisitions or new publications.

The running dashboard's `/api/analytics` endpoint independently returned crawl **883**, `status=access_denied`, `completed=0`, one page, zero jobs, and one failure. Evidence is saved in `output/levels-fyi-recurring-2026-10-16/compiled-crawl.log`, `crawl-verification.json`, and `dashboard-verification.json`.

Build, type checking, focused lint, and **50 focused tests** passed. The new checks cover normal image loading, one bounded reload, unfinished response bodies, explicit non-retried payment denials, expired-capture fallback, incomplete inventory rejection, and preserved individual detail timestamps. The focused CLI run's empty exports are saved as `source-run-export.json`/`.csv`; the shared `output/live/internships.json`/`.csv` projections were restored from the latest full catalog run (877, 6,651 eligible records) without altering crawl/source records. `shared-export-restoration.json` records that output-only restoration.

**Fresh recurring acquisition remains externally blocked.** The source is still configured so future ordinary refreshes can detect a recovery, and failures remain visible. A supported unattended access route from Levels.fyi is needed to complete this repair. A refreshed finite in-app capture alone would not resolve it. No scheduler restart is needed for the compiled adapter changes: each subsequent worker imports the rebuilt files. No unrelated source routing, catalog entries, or dashboard code was changed for this source repair.

## Runtime repair and verification, October 25, 2026

All 20 errors displayed in the supplied dashboard excerpt have the same source, message, and HTTP 403. A read-only database check also found only that failure group in the current preceding 24 hours (27 records at verification time; the earlier pasted snapshot showed 28).

Both the configured and native user agents reproduce the empty initial-document 403 in headless shell. Full bundled Chromium loads the same exact filtered page and Skydio expansion with either identity. The production launcher now selects that engine while preserving the configured user agent. This repairs the observed 403 transport issue without changing filters, robots exceptions, capture freshness, or completeness checks.

The rebuilt normal `runScout` pipeline was exercised with an isolated database and the same persisted website strategy used by the scheduler. It read **three verified pages**, observed **14 unique preview jobs** out of **657 advertised jobs**, then the website's own Waymo expansion request returned **HTTP 402**. The source row correctly persisted `status=access_denied`, `http_status=402`, `completed=0`, `trusted_inventory=0`, and `inventory_status=incomplete`. No incomplete inventory was imported and no live database or shared catalog exports were changed by this verification. The old October 15 capture remains expired.

Evidence is under `output/crawl-remediation-2026-10-25/`, including engine comparison reports and `compiled-run/verification.json`. All **57 focused tests**, full type checking, the production build, and focused lint passed. The compiled files are ready for subsequent scheduled workers. **Complete unattended acquisition still requires supported upstream access; the runtime repair does not bypass the explicit payment denial.**

The catalog's separate 45-minute failures are not caused by this fast Levels.fyi denial. Recent run 1051 settled 30 of 31 sources before the global deadline; Early Career Radar remained unsettled. That broader source throughput issue is outside this Levels.fyi runtime repair.
