---
version: 1
slug: "public-browser-helper-html"
primary_target: "public/browser-helper.html"
related_targets: ["public/browser-helper.css","public/browser-helper.js","public/index.html"]
---

# Scout extension profile

## Scope and mode

Operate. Extend the existing `/browser-helper` website page so students can enter their application information and extension preferences outside the popup. Reach it from the dashboard's Extension profile link and Settings. Preserve Scout's existing system and account boundaries.

## Direction contract

THESIS: One account-backed editor for information and preferences used by the Scout extension, with clear save and sync steps.

OWN-WORLD: Inherit Scout's Geist typography, paper fields, forest guidance panel, hairline-separated form sections, and lime save actions.

STORY: Enter or edit information; choose skills and written-answer preferences; save to Scout; explicitly sync in the connected extension.

FIRST VIEWPORT: Compact page heading and account status, a main form column with review note and sticky save bar, section shortcuts, and a desktop setup aside. Mobile follows the same content order in one column.

FORM: Local extension of the incumbent form; no seed or concept round applies. Code-led, without generated assets or a comp.

FINISH: Reviewed and documented on 2026-10-11. Disposition: ship. Preserve the incumbent DESIGN.md for this ordinary extension; review raster provenance is recorded below.

## Behavior and constraints

- Contact details, preferred names, optional gender, eligibility, websites, education, experience, skills, languages, and saved answers use the existing private profile API.
- Preferences apply only after explicit extension sync. Older profiles leave local preferences unchanged; older-client writes preserve saved preferences.
- Explicit false choices and intentional blank fields survive normalization. Clearing profile fields preserves the chosen extension preferences.
- Keep files, application-country selection, and pause/resume on the extension's current application workflow.
- No changes to the listings feed, crawler, authentication policy, or brand system.

## Verification evidence

- 113 targeted tests across six files passed, including profile round trips, older-client compatibility, malformed values, account isolation, and explicit preference sync. Website browser E2E1, typecheck, targeted lint, build, and `git diff --check` passed.
- Two popup-save browser tests timed out identically in an isolated baseline with this feature removed. They remain a pre-existing verification limit; this record does not claim the full browser suite passes.
- Finish review validated `desktop.png` at 1440px, `mobile.png` at 390px, `user-683.png` at 683px, and `preferences.png` at 1440px in `.impeccable/review/extension-profile/`. These are captures of the implemented website in an isolated local preview with synthetic sample data, not generated assets or evidence of a live employer application. The local dashboard was restarted to load the current schema.
- The in-app browser reached the running `http://127.0.0.1:4173/browser-helper` page through the new dashboard sidebar link and confirmed the profile form was visible. `live-preferences.png` (1280 × 720) captures that local running page without entering data or changing preferences; the final tab remains on the profile editor.

## Recorded system

The shipped page inherits Geist and Geist Mono, paper fields, forest guidance, lime save actions, and hairline-separated sections. Its compact ramp is a 22px page heading, 13px section headings and introductory copy, and 11px desktop field labels and controls; the mobile field and action text rises to 13px. The two-column desktop editor becomes one column at 760px; field pairs become single fields at 520px. The sticky save bar and explicit sync instruction carry the action hierarchy without introducing a new visual world.

`DESIGN.md` is unchanged. The `.impeccable/design.json` sidecar is absent; this pre-existing documentation drift is not repaired or canonized by an ordinary surface extension. Preferences remain nested in the existing JSON profile, so no schema migration is required. Usage is documented in `docs/browser-helper.md` under “Edit your profile on the Scout website.”
