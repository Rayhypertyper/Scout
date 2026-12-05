---
version: 1
slug: "public-app-deals-js"
primary_target: "public/app/deals.js"
related_targets: ["public/app/deals.css", "public/index.html", "public/app.js", "src/deals/source.ts", "src/deals/service.ts", "src/deals/http.ts", "docs/redflagdeals.md"]
---

# Weekly RedFlagDeals

Operate. Extend the existing Scout workspace with a sidebar entry and a list of
Hot Deals threads posted within the rolling past seven days with a displayed
score of at least 10. The user has no existing RSS/API feed. No redesign or new
visual identity is requested.

THESIS: Scan the week's popular deals, then inspect the original discussion.
OWN-WORLD: Inherit Geist, paper surfaces, forest text, hairlines, app-green links,
lime selection, compact controls, and the existing responsive sidebar.
STORY: Open RedFlagDeals; scan descending likes; search a product or retailer;
optionally sort newest; open a thread. Dates and expired status stay visible.
FIRST VIEWPORT: One title/subtitle, source link, search and two sort controls,
result count, and simple divided rows with likes and title. No nested cards.
FORM: A code-led local extension. No new raster assets or concept/comp applies.

The source loader runs independently of the job crawler. It publishes only
complete paginated scans, keeps the previous complete result during failures,
and filters the date window on every read. Loading, unavailable, empty, stale,
search, sorting and source links are supported. Theme tokens and 44px targets
are inherited. The endpoint does not access the internship database.

Live RedFlagDeals verification is blocked by this session's browser safety
policy. No workaround was used. The source parser is unverified against current
live markup, so full live coverage cannot yet be claimed. Tests use synthetic
HTML. Screenshots in `.impeccable/review/deals/` are from a temporary local
fixture server and explicitly labeled preview data. Fixture records do not
ship. The normal dashboard has no fixture endpoint or records.

Detector: zero primary findings. Advisories flag inherited title sizing and
compact 12px metadata plus 15px row titles and 20px mobile scores. Preserve the
incumbent world; no DESIGN.md or design.json change is requested. Existing
DESIGN.md forest-ink discrepancy remains outside this extension's scope.

## Finished implementation evidence

- The extension consumes the existing `public/redesign.css` theme variables;
  it adds no palette, font, shadow or radius primitives. Geist, paper/forest
  fields, green links and scores, lime selected sort controls, hairlines, and
  4px control corners remain consistent with the incumbent workspace. Dark mode
  follows the existing theme overrides.
- The content is a single divided list rather than nested cards. Desktop rows
  place a score beside a title, retailer, original posted time and optional
  expired label; the whole row opens the original discussion. At 760px and below,
  controls stack and the decorative outbound arrow disappears. All added
  interactive controls have a minimum 44px height and a visible focus outline.
- Search and sorting preserve the local query while polling. A focused result
  survives rerendering by its source URL; if it disappears, focus moves to the
  nearest remaining result, then to search if no results remain. This behavior is
  implemented in `public/app/deals.js`; independent browser regression evidence
  is tracked by the main review pass.
- Visually inspected `desktop.jpg`, `mobile.jpg`, `dark.jpg`, `empty.jpg`, and
  `unavailable.jpg` in `.impeccable/review/deals/`. All five are local preview
  captures with explicit preview-data labeling. They establish UI appearance and
  state treatment only, not current RedFlagDeals markup or live results.
- The existing `DESIGN.md` remains the authority for the world. Its pre-existing
  forest-ink discrepancy and the detector's compact-type advisories are recorded
  above, not promoted into new global rules. No DESIGN.md change or design.json
  sidecar was produced for this ordinary extension.

## Finish and verification

Independent finish review returned `fix` for one P2: polling removed the focused
deal link. The correction preserves the focused URL with nearest-row/search
fallbacks and prevents scroll jumps. The normal 60-second browser poll changed
the fixture posting timestamp while preserving the same focused URL; evidence
is in `focus-before.json`, `focus-after.json` and the recaptured desktop/mobile
images. The reviewer scored this fix resolved and returned **ship** at the scope
of that fix, with no fix-induced regressions observed. Live-source verification
remains outside that verdict.

Build, typecheck, targeted lint, and 222 tests across ten feature/dashboard test
files passed. After the focus correction, targeted lint and all eleven deals
tests passed again. The broader accessibilityMarkup suite reports five existing
markup-contract failures outside this addition; it is not a full-suite pass.
The local dashboard was restarted with its existing startup-crawl skip setting;
HEAD on `/api/deals` returned 200 without initiating a remote scan. Documentation
review confirmed incumbent-system consistency and preserved the design files.
