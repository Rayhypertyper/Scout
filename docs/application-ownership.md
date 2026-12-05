# Application ownership and recovery

Application records belong to the explicitly configured workspace owner. Keep
ownership durable across migrations and preserve each application's dates,
links, status, and stage. Installation-specific ownership statements, activity
counts, account identifiers, and recovery evidence belong in ignored local
storage, outside published documentation.

Account actions live in `user_listing_actions` and
`user_listing_action_identities`. Unowned legacy rows are preserved in
`legacy_listing_actions_quarantine`; they must never be assigned to the first
user automatically. Recover records only when ownership has been established,
and compare every action field and identity row with the preserved originals.

Use the account store for later recovery. Periodically reimporting legacy
copies could undo subsequent stage edits or restore deliberately removed
decisions. Keep recovery snapshots and verification evidence under ignored
`output/` or `private/` directories.

## Local personal workspace

Set `SCOUT_EDITION=personal`, `SCOUT_LOCAL_USER_ID`, and
`SCOUT_LOCAL_USER_EMAIL` in an ignored local environment file to enable access
for an existing owner. `SCOUT_LOCAL_USER_NAME` optionally supplies the display
name. The owner ID is an explicit durable storage key; it is never inferred
from stored accounts, cookies, request data, or a union of accounts.

The configured owner can use saved applications, analytics, feed decisions,
preferences, matches, resume profiles, and browser-helper data without signing
in. These features continue to use the existing account and profile stores;
enabling personal mode does not migrate or reimport data. The homepage opens
the workspace directly, account pages redirect into it, and onboarding is
optional.

Local personal access is available only outside production to same-origin
requests over loopback without forwarded headers. Writes remain protected by
same-origin and CSRF checks. Disabling the local owner settings restores normal
sign-in requirements.

## Analytics and connection recovery

Local personal analytics reads saved decisions from the configured workspace
without waiting for account bootstrap or an authentication provider. The
Applications view includes closed and historical roles.

A resident SQLite connection can fail even when a fresh connection passes an
integrity check. The run watcher drops its reader and resident revision readers
on a corruption error so the next poll reconnects. Verify storage integrity
and compare saved decisions before treating a restart as a database repair.
