# Canada job board locations

Scout opens the Canada tab sorted by **Newest first**, using the posting date.
Undated roles appear after dated roles; crawler discovery and recheck times do
not stand in for publication dates. Relative source dates are frozen when
observed, and later mirrors cannot advance a saved posting's original date.
Explicit sort choices in shared or bookmarked URLs still take precedence.

CSJobs-only copies do not supply a verified employer publication date. Their
board date stays in source history, while the card shows **Posting date unknown**
and sorts after dated roles. A matching employer posting can supply its date.

The Canada tab uses the shared location parser. A Canadian province or
territory name, a recognized abbreviation, an explicit Canadian country, or
one of the following 30 tech hubs is enough to identify a Canadian location:

Toronto, Montreal (Montréal), Vancouver, Ottawa, Waterloo, Calgary, Edmonton,
Winnipeg, Quebec City, Halifax, Victoria, Kitchener, Mississauga, Markham,
Burnaby, Richmond, Surrey, Kanata, Kelowna, Saskatoon, Hamilton, London,
Guelph, Burlington, Oakville, Kingston, Regina, Moncton, Fredericton, and
St. John's.

City names can appear after a borough, such as `Saint-Laurent, Montreal`.
Explicit foreign countries and U.S. states resolve shared names, so
`London, United Kingdom` and `Kingston, NY` stay outside Canada. Ambiguous
city names inside facility labels still require geographic evidence.

The primary displayed location determines Canada membership. Later locations
appended by an aggregator do not change that decision. Remote roles must also
have a Canadian location; their season or year does not grant an exception.
Canada's default season selection includes Summer and unknown seasons.
Eligibility rules, explicit season/work-mode filters, and saved Applied/Skip
decisions continue to apply.

Saved roles are parsed again when the dashboard reads them, so older records
benefit immediately without a database migration or another crawl.
