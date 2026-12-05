# Scout

Scout gathers software internships and co-ops from job boards, applicant tracking systems and GitHub internship lists into one deduplicated feed. A TypeScript crawler records what is new, changed or closed in SQLite. A web dashboard lets students filter those roles, match them to their preferences and track applications.

TypeScript · Node.js 24 · SQLite · Playwright · Zod · Supabase Auth · Vitest

## What it does

- Crawls more than 20 default sources, including public job boards, structured feeds and GitHub internship repositories.
- Merges duplicate postings, keeps each record's source and tracks whether a listing is new, updated, unchanged or closed.
- Matches roles against a student's terms, locations, categories, technologies, degree, graduation year and work authorization. A confirmed eligibility failure excludes a role. A missing fact shows up as uncertainty.
- Keeps a watchlist and moves applications through stages such as online assessment, interview and offer.
- Fills blank application fields from a reviewed profile through an optional [browser extension](docs/browser-helper.md). The student reviews and submits every application.

## How it works

| Stage | What happens | Code |
| --- | --- | --- |
| Acquire | Scout tries structured endpoints and static HTML first. Playwright renders the pages that need a browser. | [`src/crawler`](src/crawler) |
| Extract | Dedicated parsers cover Greenhouse, Lever, Workday, Ashby, Oracle HCM and others. A generic parser reads structured job data and semantic HTML. | [`src/extractors`](src/extractors) |
| Analyze | Rules identify internships, assign a role category and parse qualifications, work authorization, dates, locations and technologies. | [`src/classification`](src/classification), [`src/parsing`](src/parsing) |
| Persist | URL canonicalization and identity matching merge duplicates. Content hashes detect changes between runs. | [`src/deduplication`](src/deduplication), [`src/database`](src/database) |
| Match | An eligibility engine and a preference scorer evaluate stored roles on request, without a recrawl. | [`src/eligibility`](src/eligibility), [`src/preferences`](src/preferences) |
| Serve | A Node.js HTTP server delivers the dashboard and API. Crawls also export JSON and CSV. | [`src/dashboard.ts`](src/dashboard.ts), [`public`](public) |

Zod schemas validate crawler settings and every extracted internship. The [implementation plan](docs/IMPLEMENTATION_PLAN.md) describes the core design.

## Engineering decisions

**Be a polite crawler.** Scout checks `robots.txt` by default, limits requests per host, backs off with jitter and honors `Retry-After`. It revalidates cached pages with `ETag` and `Last-Modified`. It never submits applications or bypasses CAPTCHAs and sign-in walls.

**A failed source is not a closed job.** One failing source leaves the others running. A per-domain circuit breaker persists between runs, and skipping a source does not mark its listings closed.

**Unknown stays unknown.** Role extraction and classification are rule-based, with no language model in the crawl. Scout does not guess at facts a posting leaves out.

## Measured results

**Crawl scale.** A live crawl recorded in August 2026 visited 1,664 pages, inspected 7,864 candidate postings and kept 798 jobs.

**API compression.** Moving dynamic responses from Brotli quality 11 to quality 5 cut median compression time for a 17.7 KB, 40-role JSON body from 22.4 ms to 0.05 ms. The compressed body grew from 582 to 662 bytes. Compression runs synchronously, so 80 extra bytes is a cheap price for getting 22 ms of the event loop back. These are local in-process measurements from August and September 2026, not production latency. [`scripts/performance/delivery.ts`](scripts/performance/delivery.ts) measures the current setting.

## Run it locally

You need Node.js 24 or later and npm.

```bash
npm ci
```

```bash
test -e .env || cp .env.example .env
```

```bash
npx playwright install chromium
```

```bash
npm run dashboard
```

Open http://127.0.0.1:4173/jobs. The last command builds the app, serves it on loopback and starts a crawl of live sources. After a crawl has stored results, you can browse them without starting another:

```bash
DASHBOARD_SKIP_STARTUP_SCAN=1 DASHBOARD_SKIP_LIVE_BOARD=1 npm run dashboard
```

Browsing needs no account. To enable sign-in, set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `AUTH_SITE_URL` in `.env`, then allow your site's `/auth/callback` URL in Supabase Auth.

To crawl from the command line:

```bash
npm run scout -- --location Canada --category swe,backend --new-only
```

Scout stores results in SQLite and writes `internships.json` and `internships.csv` to `SCOUT_OUTPUT_DIR`. Add `--help` to list every option. The [scheduler guide](docs/local-scheduler.md) covers recurring crawls on macOS.

## Test it

```bash
npm run check
```

```bash
npm run build
```

`npm run check` runs the TypeScript compiler, ESLint and the Vitest suite. The [CI workflow](.github/workflows/ci.yml) runs both commands on Node.js 24.

## Resume profiles and application drafts

Scout can keep a private resume profile for each verified account, create grounded role-specific resume and cover-letter drafts, and export edited resumes to PDF. See [the resume profile and draft guide](docs/tailored-resumes.md) for setup, provider data flow, review checks, and configuration.
