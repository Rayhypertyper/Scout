# Grind Canada software internships

The separate [live Grind.fyi Canada feed](grind-fyi-canada-source.md) is also
configured and shares redirect-based listing identities with this repository.

The default dashboard and scheduled crawl catalog include
[grind-fyi/Software-Internships-Canada](https://github.com/grind-fyi/Software-Internships-Canada).
Repository, `blob/master/README.md`, and raw README URLs share one recurring source
identity, including URLs with tracking parameters.

The GitHub adapter fetches only the published README through the existing REST/raw
transport, with raw fallback when the API is unavailable. Both **Top Companies**
and **All Postings** tables are parsed, including the empty tier column and its
single-hyphen alignment separator. Other Feeds and promotional links are excluded.
Rows retain the employer, role, locations, source attribution, and the published
Grind application redirect. The redirect's `t` parameter is preserved and hashed
into a provider-scoped listing ID so distinct links with identical titles and
locations remain separate. Discovery does not follow redirects or invent employer
destinations. The **Extracted** date is retained as source metadata, not an
employer posting date. The crawler's existing role and location policies apply.

The README is rebuilt daily and capped at recent postings. Its coverage is always
incomplete for lifecycle reconciliation, so jobs disappearing from it are retained
rather than marked closed.

Run only this source with:

```sh
npm run scout -- --source https://github.com/grind-fyi/Software-Internships-Canada
```

Application-link identity now follows the [posting deduplication policy](listing-deduplication.md):
public Grind redirects are resolved by their Location header and cached for
fourteen days. Different tokens merge only when they resolve to the same posting.
Employer content is not fetched by this lookup, and feed robots policy is unchanged.
