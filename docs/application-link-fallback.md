# Application links across the source catalog

Audited October 25, 2026 against all 31 entries in `src/config/sources.ts`
and the stored listings in `output/live/internships.db`. This audit checks
stored destinations and resolution code; it does not claim that every employer
endpoint was freshly visited. Every stored listing associated with these
sources produced either an employer link or the company/title search fallback.

Apply prefers an employer URL from the application field, qualification details,
or original posting. When only a discovery board URL remains, it opens
`https://www.google.com/search?q=<company name> <job title>` in a new tab.
The query includes only the company and job title. Source URLs and requisition
identities stay intact in storage, so a search URL never becomes a deduplication
key or a supposedly verified employer destination.

| Configured source | Existing destination retrieval |
| --- | --- |
| Levels.fyi | Jobs API, rendered Apply Now anchor, saved browser capture |
| Intern List | Category API/public SSR, cached Jobright Original Job Post |
| CSJobs Toronto | Structured/HTML role details and explicit employer Apply anchors |
| didtheboysgrindleetcodetoday.com | Public board feed application URL |
| Early Career Radar | Feed apply URL, optional first-party detail enrichment |
| DereC4/internships-and-newgrad | GitHub listing/application links |
| SimplifyJobs/Summer2027-Internships | GitHub listing links, Simplify manual-apply resolution |
| sonak11/internatlas | Public JSON inventory application URLs |
| grind-fyi/Software-Internships-Canada | Markdown links and opaque redirect resolution |
| Grind.fyi USA internships | Public feed and opaque redirect resolution |
| Grind.fyi Canada internships | Public feed and opaque redirect resolution |
| zapplyjobs/Internships-2027 | Markdown links, redirect and saved destination resolution |
| zapplyjobs/Canada-Internships-2027 | Markdown links, redirect and saved destination resolution |
| ApplyGuy/2027-Internships | Public inventory employer URLs |
| SuryaHarikrishnan/2027-internship-tracker | Public inventory application URLs, Markdown fallback |
| dreamworkhq/Tech-Internships-2027 | Public JSON inventory, Markdown fallback |
| jobbie-bot/Summer-2027-Tech-Internships | GitHub listing/application links |
| hanzili/canada_sde_intern_position | GitHub listing/application links |
| mazentalsam/Canada-CS-Internships-New-Grad | Markdown application links and redirect resolution |
| michelleokolie/canada-tech-internships-summer-2027 | Markdown application links |
| negarprh/Canadian-Tech-Internships-2027 | Markdown application links |
| speedyapply/2027-SWE-College-Jobs | GitHub application links |
| speedyapply/2027-SWE-College-Jobs INTERN_INTL.md | GitHub application links |
| speedyapply/2027-AI-College-Jobs README.md | GitHub application links |
| speedyapply/2027-AI-College-Jobs INTERN_INTL.md | GitHub application links |
| Bobwillrule/Canadian-Internship-List | Markdown application links |
| vanshb03/Summer2027-Internships | GitHub application links |
| zshah101 dashboard | Public JSON application URLs, README fallback |
| InternInsider | Structured/HTML application links |
| ApplyBolt | Structured/HTML application links and redirects |
| Useno masterlist | Public feed links, exact saved requisition matches and ATS resolution |

All these sources share the client fallback, including roles restored from
watchlists or listing snapshots and saved application cards. Legacy Radar hosts,
Jobright, Zapply, Simplify, Dreamwork, HiringCafe and Wellfound are also recognized
as intermediary boards. Generic HTTP/browser resolution inspects explicit
employer Apply anchors before leaving a board URL unresolved.

Structured Zshah, Surya, InternAtlas, Apply Guy and Dreamwork records with known
role identities also retain their metadata when the application field is empty.
An Apply Guy account-flow link uses the search fallback when its original
employer link is absent. Malformed identities and explicitly closed source rows
remain excluded.

Unresolved Jobright/Zapply records retain their known role metadata with unknown
employer availability. Levels.fyi also retains inventory metadata when a detail
cannot be retrieved, and retries the missing detail on later passes. Missing
company/title facts are never invented. Explicit employer closure checks remain
in effect.

`tests/listingLinks.test.ts` exercises every configured source, direct-link
priority, historical/intermediate hosts, search encoding and invalid URLs.
Pipeline tests cover unresolved Intern List/Zapply listings, Levels.fyi detail
retries, and subsequent cached employer-link promotion.
