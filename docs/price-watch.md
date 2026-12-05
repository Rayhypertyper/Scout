# DRMERS CLUB hoodie price watch

The personal localhost Scout dashboard has a collapsible top-bar price watch for
the supplied [hoodie collection](https://drmersclub.com/collections/hoodies?filter.v.price.gte=0.00&filter.v.price.lte=130.00).
It reports prices **strictly below CA$130**, labels sold-out items, links directly
to each product, and opens once when a new matching price or availability appears.
It displays the last successful check, next due time, and delayed/error states.
CA$130 itself does not qualify. The compact control starts collapsed; expand it
to inspect results and timestamps. Collapse, Escape, or a click outside closes
the nonmodal panel. A failed cache read leaves a discoverable “Check unavailable”
control with automatic-retry copy. Status changes also update its accessible name.

The widget inherits Scout's existing fonts, theme colors, hairlines, control
corners, and focus treatment. Lime indicates a current successful match. Controls
and links have 44px targets, the panel fits the viewport, and opening it does not
move keyboard focus. Browser storage remembers matching results already seen.
The labeled DRMERS CLUB control sits beside the account controls on desktop.
At narrower widths it has a dedicated row beneath the search controls. Its panel
opens downward, keeping the tracker near the top of the workspace.

`com.internshipmatic.price-watch` is a separate low-priority macOS launch agent.
It runs at login and on five-minute calendar ticks, which macOS coalesces into
one catch-up run after sleep. Ticks only read the small cache unless a store check
is due: successful checks stay three hours apart, and failed requests retry after
15 minutes. Store checks use only bounded HTTP requests to collection pages.
It never imports the crawler, launches a browser,
reads `.env`, opens the job database, takes crawl leases, or initiates job scans.
The worker has a 45-second request budget, ten-page/500-product limits, and a
4 MiB limit per page. Malformed responses, non-CAD prices, unexpected pagination,
and store errors retain the previous successful result with an error marker.

State and logs live separately in ignored `output/price-watch/`. Atomic file
replacement keeps reads consistent. `/api/price-watch` only reads this cache
asynchronously and cannot trigger remote work. The route is available only in
the personal edition on same-origin loopback connections, without forwarded
headers. The widget is an independent module loaded after DOM readiness, a three
second delay, and a bounded idle callback. Slow images do not delay it. Failed
module loads retry after 30 seconds with a fresh import URL. It polls the small
local cache every five minutes while visible, without touching role requests or
crawler scheduling.

A generic HTTP 404 or network failure keeps the button visible with a retry
status and preserves any saved results. Only an explicit `enabled: false`
response hides the personal widget (for example, in the public edition).
Polling remains active so it can return when enabled, without reloading the tab.
The 2026-11-10 recovery fix passed 31 targeted tests, build, typecheck, and lint.
An isolated in-app-browser test verified a generic 404 followed by recovery on
the same page, and the live control was checked at desktop and mobile widths.

Install or update the independent launch agent:

```sh
npm run build
python3 scripts/install-price-watch.py
```

The installer renders the portable plist, creates the separate output directory,
copies the rendered plist into `~/Library/LaunchAgents/`, and bootstraps only the
price watcher in the current GUI launchd domain. It backs up an existing watcher
plist before replacing it.
Inspect with `launchctl print gui/$(id -u)/com.internshipmatic.price-watch`.
Run `node dist/src/priceWatch/worker.js --force` for an immediate diagnostic check.
The normal worker suppresses duplicate attempts within the three-hour window
(15 minutes after an error), with a one-minute timer-jitter allowance. Missed
calendar ticks catch up after wake; the next tick also catches a check that becomes
due while the computer remains awake. This local schedule runs while the user is
logged in; sleep, shutdown, or lost connectivity can delay checks. It adds no wake lock.

At implementation verification, the local agent was installed with a 10,800-second
interval and last exit 0. The saved live result contained 13 hoodies at CA$130 and
zero qualifying matches. Only the dashboard was restarted; the existing crawler
continued and completed. These observations are a verification snapshot, not a
promise that store prices or check times remain unchanged.

Build, typecheck, targeted lint, and 143 targeted tests across eight files passed.
Browser checks covered desktop, mobile, collapsed state, keyboard order, and an
initial unavailable response. Independent finish review returned **ship** for the
two scored fixes: disclosure-before-panel keyboard order and discoverable initial
failure with a synchronized accessible name; it reported no regressions from that
batch. Review captures live in `.impeccable/review/price-watch/` and are development
screenshots. No new shipping raster assets or visual-system changes were needed.

No publishing was requested. The publishing privacy check remains blocked only
by pre-existing personal paths in `docs/internship-loading-handoff.md`.
