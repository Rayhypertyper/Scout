# Weekly RedFlagDeals

The dashboard's **RedFlagDeals** navigation entry opens `/jobs#deals`. It lists
Hot Deals threads posted during the rolling past seven days with a displayed
community score of at least 10, including exactly 10. Most liked is the default;
Newest and product/retailer search operate on the entire returned list. The
original thread opens in a new tab. Expired threads remain listed and labeled
when the source identifies them, since the requested scope includes all deals.

`src/deals/source.ts` reads the Hot Deals listing over HTTP and follows pagination
to completion. It uses original thread dates, rather than latest reply dates,
and interprets textual forum dates in America/Toronto. Only same-origin forum
links are accepted. Missing dates, unknown vote markup, challenge pages, failed
pages, repeating pagination, and scan limits fail the whole update rather than
presenting an incomplete scan as the complete week. Bounds are 100 pages, 4 MiB
per page, 15 seconds per request, 120 seconds overall and 300 ms between pages.
There is no browser automation or challenge bypass in the application.

`/api/deals` returns an immediate in-memory snapshot and starts a single shared
background update when its 30-minute successful-result cache is due. Failed
attempts can retry automatically after one minute. The client polls briefly
while a scan is running and checks once a minute while the section is visible.
Failures retain the last complete result with a visible warning; date filtering
runs on every snapshot and render so old deals age out during an outage. With
no successful result, the page shows an unavailable state instead of invented
deals or a misleading empty result. Restarting the dashboard clears this
optional cache. The feature does not read the internship database, run the job
crawler or change its schedule. HEAD and cross-origin requests cannot start a
scan. Opening other dashboard sections never requests the deals source.

The Refresh/Retry control uses same-origin `POST /api/deals/refresh` to request
a new scan instead of merely rereading the cache. Manual requests share pending
work and have a 30-second cooldown. The warning shows the specific retrieval
error, any remaining manual cooldown, and the next automatic retry time.
Network failures distinguish address lookup, timeouts and secure-connection
failures; HTTP redirects are reported without following them.

`GET /api/deals/status` returns diagnostic metadata and a result count only.
It never starts a remote request or includes deal content, so an existing
failure can be inspected without initiating another scan.

Live integration status: **unverified**. The in-app browser safety policy blocked
RedFlagDeals during implementation, and the user had no existing RSS/API feed.
No alternate tool or indirect request was used to retrieve that blocked source.
The parser's markup support and pagination require confirmation against a live
source before coverage of the full week can be asserted. Tests use explicitly
synthetic forum HTML. Browser UI verification uses a local fixture endpoint
without any remote RedFlagDeals request. No fixture deals ship in the app.

The deals view shares the dashboard's theme and responsive navigation. Its
search field also stays in sync with the dashboard's global search while this
section is open. Search covers titles and retailers; changing sort or receiving
a background update keeps the query. Keyboard focus on a discussion survives a
background rerender when that URL remains in the results. When it drops out of
the seven-day window, focus moves to the nearest remaining discussion, or the
search field if the list is empty. Loading, unavailable, saved-result warnings,
empty-week and empty-search messages use distinct visible states.

Verification: build, typecheck, targeted lint and 222 feature/related dashboard
tests passed. The focus correction additionally passed a real 60-second fixture
poll with the same link focused before and after, and eleven deals tests passed
again. Independent review scored that correction resolved (`ship` at that
scope). The existing broader accessibility markup suite has five failures
outside this change. The local `/api/deals` endpoint returned HTTP 200 to HEAD;
HEAD does not trigger a source request. These checks do not verify live source
coverage.

November 11 follow-up: the user reported an empty unavailable feed, confirming
the original feature was not verified end to end. The retry/cache and opaque
error bugs above were corrected; 18 targeted tests, build, typecheck and targeted
lint passed. These fixes do not establish live retrieval or current markup
compatibility. A new source request was not made by the agent; the exact error
from the user's own use is needed to diagnose the remaining source failure.
