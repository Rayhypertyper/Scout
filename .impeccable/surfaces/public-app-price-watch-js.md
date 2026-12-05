---
version: 1
slug: "public-app-price-watch-js"
primary_target: "public/app/price-watch.js"
related_targets: ["public/app/price-watch.css","public/app/price-watch-loader.js","public/index.html","src/priceWatch/http.ts","src/priceWatch/collection.ts","src/priceWatch/store.ts","src/priceWatch/worker.ts","scripts/com.internshipmatic.price-watch.plist","scripts/install-price-watch.py","docs/price-watch.md"]
---

# Scout hoodie price watch

## Scope and mode

Operate. A narrow addition to the personal localhost Scout dashboard. The user
wants a small popup tracking the supplied DRMERS CLUB hoodie collection below
$130 every few hours without affecting job loading or crawling. The live store
confirms CAD; the implementation uses a strict below-CA$130 threshold and three
hours. Preserve Scout's existing layout and visual system.

## Direction contract

THESIS: An optional price signal that stays compact while the student searches jobs.

OWN-WORLD: Inherit Scout's Geist, theme-aware paper surfaces, hairlines, 4px
control and 8px panel corners, and semantic app-blue links/focus. Lime signals a
matching price only while the saved check is current and successful.

STORY: See whether a hoodie is below the target; expand for prices and timestamps;
follow the original collection or product link. Delayed checks retain honest state.

FIRST VIEWPORT: A labeled 44px-high control in the top bar beside the account
controls, collapsed by default, with a 320px nonmodal panel below it. At narrower
widths the tracker occupies its own full-width header row, without crowding
search or account controls. New results expand once without stealing focus.

FORM: Local extension; no concept seed or comp applies. Code-led with no new
raster assets. Preserve PRODUCT.md, DESIGN.md, and the existing visual authority.

FINISH: Documentation complete. Independent finish disposition: ship. The final
review scored the keyboard-order and unavailable-state/accessibility fixes as
resolved and reported no regressions from that batch; approval covers those two
fixes. This is a local installation, with no publishing requested.

## Constraints and verification

- Separate low-priority launch agent, HTTP-only bounded checks, separate atomic
  file cache. No job database access, browser, crawl queue, or crawler imports.
- Dashboard asynchronously reads cached state; independent delayed/idle frontend
  module. Existing role request scheduling and scheduler stay untouched.
- Last successful check and due time, empty, sale, sold-out, and delayed states.
- Keyboard controls, visible focus, 44px targets, theme tokens, no entrance motion.
  DOM order puts the disclosure before its panel actions; opening then pressing
  Tab reaches Collapse. Escape and Collapse return focus when appropriate.
- A failed first cache read still exposes “Check unavailable” and automatic-retry
  copy. The disclosure's accessible name tracks the visible status.
- Visibility recovery (2026-11-10): startup follows DOM readiness rather than
  full window load; failed module imports retry with a fresh URL. A generic 404
  retains the button and polling. Only explicit `enabled: false` hides the
  personal control, and later successful polls reveal it again. Layout and
  visual tokens are unchanged. Eight client regressions cover these paths.
- Placement update (2026-11-11): the labeled control lives in the top bar,
  beside account controls at desktop width and in a dedicated header row at
  1100px and below. The popup opens downward. Browser checks covered desktop,
  900px tablet, and 390px mobile; 34 targeted tests and lint passed. Captures
  are in `.impeccable/review/price-watch-header/`. No polling, crawler, or cache
  behavior changed, and DESIGN.md is preserved for this local refinement.
- Live cache: 13 hoodies at CA$130; zero strictly below it. Synthetic tests cover
  discounted prices, pagination, malformed data, failures, and cache independence.
- Installed launch agent: interval 10,800 seconds, last exit 0. Only the dashboard
  restarted; the existing crawler continued and completed.
- Build, typecheck, and targeted lint passed. All 143 targeted tests across eight
  files passed, covering the watcher, dashboard delivery/loading, scheduler, and
  module delivery. This does not claim a full-suite run.
- Browser verification covered desktop (1280 × 720), mobile (390 × 844),
  collapsed state, keyboard entry, and an initial HTTP 503. Captures are in
  `.impeccable/review/price-watch/`: `desktop.jpg`, `mobile.jpg`,
  `desktop-collapsed.jpg`, and `unavailable.jpg`. The first two use real cached
  prices; the unavailable capture uses an induced failure. All are development
  screenshots, with no generated shipping assets.
- Detector ran once; its only advisories were the inherited 12px type ramp,
  accepted for incumbent consistency. No visual-system change is intended.
- Publishing privacy check remains blocked by pre-existing personal paths in
  `docs/internship-loading-handoff.md`; publishing is outside this task.

## Existing design-document discrepancy

DESIGN.md names `forest-ink` as `#17201b` while describing light text on forest;
the incumbent CSS uses `--sidebar-ink: #f4f4ed` for that role. This predates the
watcher and is outside its scope. DESIGN.md is preserved; no sidecar was created.
