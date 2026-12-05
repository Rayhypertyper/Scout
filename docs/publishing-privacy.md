# Publishing privacy

Run `npm run privacy:check` to inspect tracked files and unignored new files.
This includes tracked files even when a later ignore rule matches them. The
check covers filenames, local home paths, non-example email addresses, common
credential formats, and private documents and runtime artifacts. Upstream
vendor license contacts and the synthetic PDF upload fixture are permitted.
The check also rejects populated application-answer and disclosure presets in
the extension. Real applicant choices belong in private saved state.
It cannot prove the absence of every possible form of personal information.

Personal identifiers belong in the ignored local policy
`private/publish-privacy.json`, with this structure:

```json
{ "blocked_literals": ["Private Person", "private-handle"] }
```

Include names, usernames, personal email addresses, and account identifiers.
The policy stays local so the names being excluded are not themselves committed
in the check. Short identifiers match complete words; longer identifiers match
substrings, case-insensitively. Do not store credentials in this policy.
Binary assets are checked for longer identifiers and credential patterns; short
byte sequences in compressed data are not treated as names. Review document
and image metadata separately before adding new personal artifacts.

## Local hooks and author identity

Enable the repository's hooks using `git config --local core.hooksPath .githooks`.
The hooks require a nonempty local policy. `pre-commit` reads the actual index
and the upcoming author/committer identity. `pre-push` reads the refs Git intends
to send and checks all reachable commits, tags, metadata, filenames, and file
versions, including files deleted in later commits. Failure or missing local
configuration blocks the operation. These hooks require Python 3.
An existing executable checkout-local `.git/hooks/pre-push` is retained and
also runs after this check passes.

Use a neutral repository-local Git author name and a reserved example email if
commits must not contain a personal identity. This changes future commits only.
GitHub can still associate pushes with the authenticated account, and the
repository's owner username is public metadata. Choose an appropriate GitHub
account or organization separately if that association must also be avoided.

Hooks are local Git settings: a fresh clone requires enabling them and supplying
its private policy. Git clients that bypass hooks do not receive this protection.
CI runs the generic file check through `npm run check`; it does not have the
private local policy, and runs after upload.

## Existing history

Run `npm run privacy:history` before publishing. Cleaning the current checkout
does not erase older blobs, author/committer identities, commit messages, or
annotated tags. The push hook deliberately rejects a ref with identifying
history even when an earlier version was already uploaded.

Historical cleanup requires a reviewed rewrite of affected refs or a new
repository containing only an audited clean snapshot. Rewriting shared history
changes commit IDs and requires coordination and a force push. Local cleanup
cannot remove copies from GitHub caches, forks, or other clones. Do not bypass
the hook to publish a branch whose history still fails the check.
