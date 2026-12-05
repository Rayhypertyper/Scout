# Modern Web Guidance audit

Date: November 16, 2026

Scope: the current working copy, including its existing uncommitted and untracked changes. Application source was left unchanged. This report is the only repository file added by the audit.

## Results

I found **12 actionable issues: 2 high priority (P1) and 10 medium priority (P2)**. The strongest findings concern private form submission defaults, broken document delivery, startup recovery, accessibility, and lost resume edits.

| Check | Result |
| --- | --- |
| TypeScript | Passed: `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` |
| ESLint | Passed: `node node_modules/eslint/bin/eslint.js .` |
| Vitest | **47 failed, 2,468 passed, 73 skipped**; 11 failed files, 195 passed files, 11 skipped files |
| Publication privacy check | **Failed** on existing personal identifiers/home paths in `docs/internship-loading-handoff.md:114–116` |
| Local browser checks | Used the Codex in-app browser on the running dashboard and preferences page; confirmed details-overlay focus escape and custom-select accessibility problems |
| Structural HTML audit | Checked all 12 first-party HTML documents for duplicate IDs, control names, form defaults, and ARIA references; traced dynamic references before classifying them |

Installed validation tools: Node 26.8.1, TypeScript 6.0.3, ESLint 10.8.1, and Vitest 4.1.10.

## Prioritized findings

### F01 — P1: Private profile forms fall back to GET submissions

**Locations:** `public/browser-helper.html:85`, `public/browser-helper.html:256`.

Both profile and saved-answer forms omit `method` and `action`. Their submit buttons are enabled in the initial HTML. If the helper module fails to load or initialize, entering valid profile details and pressing Save performs the browser's default GET submission to the current page. Names, contact details, address fields, and other named answers can consequently enter URL history and server request logs.

**Evidence:** The structural audit confirmed the missing attributes and enabled submit controls. The normal submission path depends on the `submit` listener in `public/browser-helper.js:726`. This failure path was assessed from source; no real personal information was submitted during the audit. The authentication forms also omit explicit methods, but their initially disabled buttons provide an additional startup safeguard, so I have not claimed the same immediate credential leak there.

**Suggested fix:** Give sensitive forms an explicit POST action with a server response that safely handles or rejects native submissions. Keep save controls unavailable until initialization succeeds, and provide a visible failure/retry state. Test the script-load-failure path with synthetic data.

**Guidance:** `forms`, `security`, `privacy`.

### F02 — P1: The second static-file handler bypasses document routing and security policy

**Locations:** `src/dashboard.ts:1733–1790`; compare `src/dashboard/static.ts:15–24` and `src/dashboard/static.ts:495–570`.

The dashboard delegates `/jobs` and selected asset extensions to the guarded static-delivery module, then uses a separate raw-file handler for other documents. That bypasses the public route mappings, routed-template restrictions, metadata substitution, correct document MIME types, and shared security headers already implemented in the dedicated module.

**Evidence:** Direct, in-process calls to the production request handler in public edition produced:

| Request | Observed result |
| --- | --- |
| `/privacy`, `/terms`, `/pro` | 404 |
| `/` | 200 HTML, with no Content-Security-Policy |
| `/jobs` | 200 HTML with the shared CSP |
| `/privacy.html` | 200 raw template with an unresolved canonical placeholder and no CSP |
| `/index.html`, `/admin/operations.html` | 200 raw documents, bypassing the dedicated module's routed-template block |
| `/robots.txt`, `/sitemap.xml` | `application/octet-stream`, with unresolved sitemap/origin placeholders |

These results reproduce the legal-page failures in the suite. Public access to a static operations shell alone does not establish access to private operations data.

**Suggested fix:** Use one static-delivery boundary for public documents and assets. Preserve the owning authenticated routers for private pages, and reject direct access to their raw templates. Verify document routes, headers, MIME types, and placeholder substitution together.

**Guidance:** `html`, `security`, `privacy`.

### F03 — P2: Storage denial prevents the dashboard from starting

**Locations:** `public/app.js:6959–6962`, `public/app.js:6976–6993`.

`restoreTheme()` reads localStorage directly before calling the guarded settings reader. `initialLoad()` calls it before entering its error-handling block. A browser storage exception therefore rejects startup before authentication initialization and the live role request, leaving the initial UI without a usable recovery state.

**Evidence:** Executing the actual `restoreTheme` function with a storage object whose `getItem()` throws reproduced an uncaught `Storage denied` error. `readDashboardSettings()` already handles this condition, but these earlier reads bypass that protection.

**Suggested fix:** Put every optional storage access behind the existing safe reader, including legacy theme migration. Ensure startup falls back to in-memory defaults and still requests roles when storage is unavailable.

**Guidance:** `performance`, `privacy`; resilience of the existing optional-storage design.

### F04 — P2: Onboarding comboboxes reference an invalid active option ID

**Locations:** `public/onboarding/multi-select.js:23–30`, `public/onboarding/multi-select.js:210–222`.

`activeDescendantOptionId()` expects a map of keys to ID strings. `syncActiveDescendant()` passes a map of keys to DOM elements. The helper converts the element to a string, so `aria-activedescendant` becomes `[object HTMLDivElement]` instead of the option's ID. The visual active state can move while assistive technology receives an unresolved reference.

**Evidence:** A focused probe using a DOM-like option with ID `city-option-1` returned `[object HTMLDivElement]`. The production caller constructs exactly this element-valued map. The static accessibility test checks the presence of ARIA-related source text and does not validate the resulting relationship.

**Suggested fix:** Pass a separate key-to-ID map or obtain the active element's `.id` directly. Assert that each nonempty active-descendant value resolves to an existing option in the controlled listbox.

**Guidance:** `accessibility`, `forms`.

### F05 — P2: The narrow-screen details overlay leaves obscured roles keyboard-accessible

**Locations:** `public/index.html:497`, `public/app.js:4550–4585`, `public/redesign.css:3418–3424`, `public/redesign.css:3779–3781`.

The detail inspector is an `<aside>` on desktop and becomes an absolutely positioned overlay covering the job-list area on narrow screens. Opening it moves focus to its Close button, but the covered listing controls remain in the focus order and accessibility tree. The overlay has no dialog semantics or matching focus boundary.

**Evidence:** In the in-app browser at a 679px viewport, opening a role and pressing Shift+Tab from its first Apply link moved focus to a listing button outside the panel. The panel remained open. The focused element's rectangle was approximately 51,160px below the viewport, and hit testing at the viewport edge still identified the overlay.

**Suggested fix:** Preserve the nonmodal inspector behavior where the list remains visible. At the overlay breakpoint, use an appropriately named native modal dialog or provide equivalent inertness and focus behavior. Verify Tab, Shift+Tab, Escape, and focus restoration at both layouts.

**Guidance:** `accessibility`, `dialog`, `responsive-design`.

### F06 — P2: Closing the resume-profile editor silently discards unsaved work

**Locations:** `public/app.js:3128–3137`, `public/app.js:6429–6435`.

Escape, backdrop clicks, and Close all call `closeResumeProfileDialog()`, which aborts the request and clears the active session. Edits and newly imported candidates live in that session until explicitly saved. There is no dirty-state guard or recovery copy before dismissal.

**Evidence:** The close paths unconditionally remove the session. The input listener immediately below them updates `session.editedResume`; reopening creates a new session and fetches the persisted profile. Unsaved edits consequently disappear. This was verified from code without modifying the user's stored resume.

**Suggested fix:** Track changes relative to the loaded profile. For a dirty session, keep the dialog open and offer Keep editing and Discard actions with an accessible explanation. Keep the guard in the `cancel` handler so it also works where `closedby` is unavailable.

**Guidance:** `dialog`, `forms`.

### F07 — P2: The custom select hides its focused control and obscures its current value

**Locations:** `public/themed-select.js:59–64`, `public/themed-select.js:118–126`, `public/themed-select.js:170–185`, `public/themed-select.js:230–255`.

The multiselect creates label-based options containing checkboxes marked `aria-hidden="true"`. The focus routine calls `.focus()` on the label; the browser forwards focus to its associated checkbox. Meanwhile, the trigger's fixed `aria-label` replaces its visible selected-value text, and `sync()` never updates that accessible name.

**Evidence:** Opening Season in the in-app browser focused the Summer checkbox even though it was marked `aria-hidden="true"` and had `tabIndex=-1`. The closed trigger's accessible name was only `Season` while its visible value was `Summer, Unknown season`. This is an accessibility defect; the audit did not classify the whole widget as keyboard-inoperable.

**Suggested fix:** Use one coherent listbox focus model with focusable options or an active-descendant combobox. Render decorative checks without a hidden focus target. Expose the selected summary through the trigger's accessible name or description while retaining its visible label.

**Guidance:** `accessibility`, `forms`.

### F08 — P2: IME confirmation changes onboarding selections

**Location:** `public/onboarding/multi-select.js:348–380`.

The custom Enter handler selects an option whenever the list is open. It does not check composition state. Confirming a Chinese, Japanese, or Korean text conversion can therefore toggle a city or technology instead of simply finishing text input. The handler also processes navigation keys during composition.

**Evidence:** Executing the actual keydown listener with `key: "Enter"`, `isComposing: true`, and `keyCode: 229` still called `toggleKey()`.

**Suggested fix:** Ignore composition keystrokes before custom selection/navigation handling. For Enter, follow the guide's cross-browser composition guard, including its Safari fallback. Validate with a real IME as well as a synthetic event.

**Guidance:** `ime-safe-enter-submit`, `forms`.

### F09 — P2: Public edition presents unavailable crawler controls and misleading health

**Locations:** `public/index.html:142`, `public/index.html:288`, `public/app.js:1603–1627`, `public/app.js:5039–5068`; server restrictions at `src/dashboard.ts:5965–5970`.

Public API responses explicitly set `capabilities.crawlerAdministration` to false and omit private source diagnostics. The dashboard client never reads that capability. Add source and Run crawl remain available, although their endpoints return 404 in public edition. The generic status renderer also reports `All configured sources checked` when no crawl evidence is available.

**Evidence:** The capability appears in the server payload builders but has no consumer in `public/app.js`. `updateScanButton()` decides visibility and enabled state solely from run activity. The existing public-projection regression test fails, while the server's personal/public data separation remains present.

**Suggested fix:** Gate owner controls, navigation, and private crawl summaries on the server capability. Use the aggregate public freshness component, including its unknown state, for ordinary visitors.

**Guidance:** `accessibility`, `html`; accurate control states and user feedback.

### F10 — P2: Background loading eagerly fills the DOM and every inactive tab

**Locations:** `public/app.js:115–116`, `public/app.js:5516–5543`, `public/app.js:5554–5638`.

After the initial page, `drainRemainingRoles()` immediately appends pages up to the 5,000-role cap. Once that finishes, `prefetchRoleTabs()` fully warms Summer and then every other inactive server tab, each with the same cap. A single visit can accumulate tens of thousands of overlapping card objects and many requests for tabs the visitor never opens.

**Evidence:** The live Canada view reached 344 ordinary rows plus its featured role and **19,489 DOM elements**. The code confirms that continuation is automatic rather than driven by proximity to the list end. Requests yield and remain cancellable, which helps responsiveness but does not bound the total work. The speculative-prefetch regression test also fails. No controlled LCP/INP measurement was taken, so this report does not assign a fabricated timing regression.

**Suggested fix:** Bound speculative work by page, item, or byte budget; warm only likely next views. Keep large feeds paginated or windowed as the user approaches the end. Measure the resulting foreground and tab-switch experience against a documented budget.

**Guidance:** `performance`.

### F11 — P2: Shared brand assets add about 1 MB of avoidable first-visit payload

**Locations:** `public/index.html:11` and its brand image; corresponding references in `public/landing.html:9`, `public/auth/auth.html:9`, and other HTML documents.

Pages reference the original logo and favicon despite smaller prepared renditions already existing in the repository.

| Asset | Referenced original | Existing smaller rendition |
| --- | ---: | ---: |
| Scout logo | 515,599 bytes, 2078 × 757 | 17,104 bytes, 264 × 96 |
| Scout favicon | 568,453 bytes, 1312 × 1199 | 10,888 bytes, 128 × 117 |
| Combined | 1,084,052 bytes | 27,992 bytes |

**Evidence:** Measured the actual PNG byte sizes and dimensions. The normal brand image is displayed around 30–32 CSS pixels. The corresponding asset regression test fails. These are asset sizes, not a claim that every browser downloads both files on every navigation.

**Suggested fix:** Point the shared document chrome at the prepared renditions and retain the original artwork for uses that require it. Confirm display dimensions and image clarity at supported pixel densities.

**Guidance:** `performance`, `html`.

### F12 — P2: The source marquee has no user-operated pause control

**Locations:** `public/landing.html:262`, `public/landing.js:272–300`.

The fragment/source marquee runs continuously with a 24-second repeating tween while visible. It pauses when the document is hidden and respects reduced motion at initialization, but visitors cannot stop it themselves. The later handoff section's Pause Motion button controls a different tween.

**Evidence:** The fragment loop's running condition uses only viewport visibility and `document.hidden`; no user pause flag or control is connected to it. The separate handoff loop does have such a control.

**Suggested fix:** Add a visible, keyboard-operable pause/stop control for the fragment marquee or make it static by default. Preserve reduced-motion handling; that preference does not replace a pause mechanism for other users.

**Guidance:** `motion`, `accessibility`.

## Test failures and follow-up triage

The 47 failures are **not 47 independently verified product defects**. Several tests assert exact source strings or retain expectations for retired behavior. The failures break down as follows:

| Test file | Failures | What the results establish |
| --- | ---: | --- |
| `accessibilityMarkup.test.ts` | 5 | Markup/source contracts differ. F04, F05, and F07 required additional code/runtime checks to identify the actual defects. |
| `frontendAssetLoading.test.ts` | 3 | Font, optimized-image, and optional-motion expectations differ; F11 confirms the image payload issue. |
| `frontendFeedPerformance.test.ts` | 3 | Speculative loading and optional motion/visibility-scheduler expectations differ; F10 confirms eager total work. |
| `legal.test.ts` | 3 | Legal routes return 404 and expected links are missing; F02 confirms delivery failure. |
| `privacy.test.ts` | 4 | Privacy routes/links and an exact external-link label differ. The existing contextual external application labels were not treated as defective solely for using different wording. |
| `publicSeo.test.ts` | 5 | Canonical/social metadata and private-page robots contracts differ; document markup also needs review after routing is repaired. |
| `operationsClient.test.ts` | 2 | Public projection and freshness markup expectations differ; F09 confirms the unused capability in the current client. |
| `ownerAnalytics.test.ts` | 3 | Owner analytics routes return 404. Restore supported features through their authorized router, or deliberately retire and update their contracts. |
| `operations.test.ts` | 10 | Schema expectations/migrations differ, and the legacy-schema path references `s.is_configured` without a matching guard in its ORDER BY. Further backend triage is required. |
| `crawlerLlmFallback.test.ts` | 5 | Expected fallback invocations/cancellation differ. Further crawler-specific triage is required. |
| `publicSources.test.ts` | 4 | Configured-source expectations differ, including sources with explicit retirement logic. Confirm intended catalog policy before updating these tests. |

The normal `pnpm` script commands attempted dependency verification and then failed to reach the package registry in the restricted network environment. Validation was completed using the already installed local tool entrypoints above. No dependency installation or lockfile update was needed for the completed checks.

The publication privacy failure is a separate existing release blocker. Its output identifies `docs/internship-loading-handoff.md:114–116`; the sensitive values are intentionally not copied into this report. A successful typecheck or lint run does not satisfy that publication gate.

## Additional observations

- Landing HTML still loads Google Fonts even though font files are available locally. Dashboard styles already self-host their Geist weights. Consolidating this would reduce external startup dependencies; check the required Outfit weights before changing the landing page.
- Dashboard and landing HTML eagerly include GSAP and ScrollTrigger. `public/landing-motion.js` already provides an optional loader, but these entrypoints do not use it. This loads the motion runtime even when reduced motion is requested.
- Canonical/social metadata is missing from the main landing/listings templates, and account/preferences templates lack the expected robots meta tag. Restoring static routing alone will not recreate tags absent from those templates. The server header policy should be checked separately from HTML metadata.
- Native dialog focus traps and manual focus restoration duplicate browser behavior. These are maintenance opportunities; they were not counted as additional user-facing defects without a demonstrated failure.

## Coverage and limits

The inventory contains **76 first-party HTML/CSS/JavaScript files, 49,834 lines**, across `public/` and `extension/`. I combined cross-repository pattern searches and structural checks with targeted code review, the full default regression suite, focused function probes, and live browser interaction checks.

| Surface | Audit coverage |
| --- | --- |
| Dashboard roles, filters, watchlist, applications | Loading, pagination/prefetch, storage, links, focus, native dialogs, actions, and existing transition regressions |
| Authentication | Form defaults, autocomplete/labels, initialization, CSRF client, cookie settings, logout path, and auth regressions |
| Onboarding/preferences | Wizard state, save behavior, custom combobox relationships, keyboard/composition handlers, and preference regressions |
| Marketing and conversion pages | Assets, fonts, semantic structure, motion, native-dialog patterns, and public document contracts |
| Browser helper website | Private form defaults, labels/autocomplete, profile save states, and helper tests |
| Extension | Manifest permissions, sender/origin checks, account-bound state, profile bridge, content-script sinks, submission detection, autofill entrypoints, and default extension regressions |
| Document preview | Bounded document decoding, local PDF worker/resources, text rendering, blob cleanup, and preview regressions |
| Operations and analytics | Entry routes, public/private presentation contracts, and test failures |
| Deals and price watch | DOM construction, URL handling, request/error paths, disclosure behavior, and feature regressions |
| Static delivery | Route mappings, template guards, versioned imports/assets, MIME types, caching, and headers |

Browser verification used the running personal dashboard at its observed 679px viewport. A requested 390px override did not change the measured viewport, and was reset; this report therefore does not claim a completed 390px/device-matrix test. Preferences were opened without saving changes. Native extension execution, live employer applications, real authentication email flows, and controlled performance benchmarks remain unverified. Backend algorithm coverage comes from the regression suite and relevant delivery/security boundary review.

Healthy patterns retained in the assessment include guarded public listing snapshots, context escaping and text-based DOM construction, same-origin/CSRF checks for account actions, HttpOnly authentication cookies, versioned static-module delivery, locally bundled PDF resources, and cancellable/version-checked role requests. Static matches for `innerHTML`, timers, or custom controls were inspected in context rather than automatically called vulnerabilities.

## Modern Web Guidance

I searched and retrieved `accessibility`, `forms`, `html`, `dialog`, `performance`, `security`, `privacy`, `motion`, `responsive-design`, and `ime-safe-enter-submit`. The audit used the requested skill version `2026_11_09-5bcc021b` for searches. No legacy scan was run, and no implementation changes or new browser APIs were introduced.

Recommended repair order: F01–F02 for privacy and delivery, F03–F09 for recovery/accessibility/interaction correctness, then F10–F12 for loading cost and motion. Address the publication privacy findings before sharing or publishing the repository.
