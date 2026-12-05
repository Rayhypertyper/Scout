# Canada feed loading — October 25, 2026

Canada now uses first discovery time descending, including older bookmarks and
saved sort settings. Cards show **Found …** so the displayed date matches the
ordering. Publication dates remain available in role details.

## Loading path

- Select open Canadian candidates from a covering SQLite location index before
  reading and parsing full payloads. SQLite maintains the index for all writers.
- Prewarm Canada independently of the worldwide catalog. After the visible feed
  finishes painting, prefetch Summer and then the remaining role tabs.
- Reuse a private, exact-revision disk snapshot across server restarts; reject it
  after role/action/link/verification/runtime/time-window changes.
- Paint a saved public preview immediately on return visits, then fetch the
  newest 100 roles and the rest in one continuation request (5,000-role cap).
- Append the continuation in groups of 40, yielding to input between groups.
  Offscreen cards skip layout/paint; scrolling never triggers a network request.

## Verification

- Baseline cold prewarm: 14.1 seconds over 45,167 stored roles.
- Indexed live cold prewarm: 2.6–4.5 seconds during an active crawl.
- Fresh process with an unchanged copied database and validated disk snapshot:
  0.72 seconds; the trace confirmed a disk-cache hit.
- Final live read: all 737 matching API roles fetched in two requests, first
  response 438 ms, complete feed 933 ms. All discovery timestamps were
  non-increasing, with no missing or duplicate records.
- In-app browser: newest-found control and labels, automatic completion,
  scrolling through already loaded cards, mobile layout, no console errors.
- 277 targeted tests across 16 files, plus build, typecheck, targeted ESLint,
  and whitespace checks. See the fast API documentation for cache boundaries.

Timings are local observations, not latency guarantees. A changed database or
invalid cache still requires a fresh indexed build. The browser's existing
visibility filters can display fewer cards than the server's total.

## Follow-up: discovery order on every tab

The discovery rule now applies to every tab, Matches, and saved roles. Older
sort links and saved preferences normalize to `recent`; cards and details show
relative discovery ages, including ages beyond 28 days. Mobile discovery labels
remain visible. The Canada index, cache validation, request sizes, and loading
worker are unchanged.

Verification: 293 tests across 16 files passed, plus build, typecheck, targeted
ESLint, and whitespace checks. A live read checked all 1,968 Summer records
across every page with non-increasing discovery timestamps and no missing or
duplicate records. Canada first-page requests during Summer's catalog build
completed in 1,030, 818, and 865 ms, compared with a 1,660 ms pre-change sample.
Desktop/mobile browser checks confirmed the Summer labels and fixed newest-found
control with no console errors. These are local observations during a live crawl.

## Follow-up: Canada first, Summer in the background — October 27

The browser completes the current Canada request and its card rendering before
starting a single low-priority background stream. Summer is fetched to completion
first, followed by All, Fall, Winter, Internship, Quant, and Non-intern, each with
the existing 5,000-role cap. Seasonal tabs use their own season; other tabs retain
their saved season selection and the current search/category/location filters.

Prefetched pages live in the bounded memory cache. They do not render hidden
cards, write browser storage, or evict Canada's persistent return-visit preview.
Switching tabs paints the cached first screen synchronously, then appends the
remaining cards in batches of 40. Foreground requests, filter changes, account
actions, and hidden-page transitions cancel background requests. Partial feeds
resume from their cached offset; revision changes restart the head without mixing
old and new pages. Failed requests and repeated revision changes have bounded
retries. The background cold-catalog request has a 60-second deadline.

The Canada startup index, disk snapshot validation, early module request, and
first/continuation page sizes are unchanged. A fresh-process read-only handler
measurement against the live database with persistence disabled measured Canada
at 2,633 ms from an empty server cache, 48 ms warm, and 58 ms for the remaining
645 roles. Three Canada reads while Summer built returned in 55, 51, and 46 ms;
the worldwide Summer build took 24.9 seconds. These are local samples, not
guarantees of instantaneous cold-cache rebuilds.

In-app browser verification loaded all 745 Canada API results before background
tab counts appeared, then opened Summer with all 1,987 API results cached.
Existing visibility rules displayed 715 Canada and 1,978 Summer roles. Regression
coverage includes saved-preview startup, paint ordering, full Summer pagination,
foreground cancellation, hidden-page resume, timeouts, bounded failures,
revision changes, filter keys, and immediate cached-tab rendering.

After the requested pause, the final live confirmation completed 766 Canada API
results (736 visible), prefetched Summer while Canada stayed selected, then
opened Summer with all 1,735 API results already cached (1,725 visible). Returning
to Canada restored its complete feed immediately. No console errors or warnings
appeared; no further implementation changes were needed.
