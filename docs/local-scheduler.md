# Local automatic crawling

The `com.internshipmatic.scout` macOS user launch agent runs `dist/src/scheduler.js`
continuously. launchd starts it at login and restarts it if it exits. It checks
once a minute and starts a separate crawler process when the last successful
full-catalog crawl started at least 90 minutes ago. A recent partial/manual
crawl does not count as a full refresh. Fresh database leases prevent
overlapping crawls, including manual runs. Failures retry after five minutes.
Workers exceeding the crawler's 45-minute limit plus one minute of grace are
stopped so they cannot block all later runs.

With `SCOUT_EXPIRE_UNAPPLIED_LISTINGS=1` in the local `.env`, the scheduler
also cleans up listings every 24 hours. It uses the date Shipmatic first saw
the listing and removes records older than seven days from SQLite and the
current JSON and CSV exports. Saved applications and their listing copies are
preserved. The cleanup runs independently of crawl success and catches up the
next time the scheduler is idle after a missed run. SQLite reuses freed space
and compacts the database when enough pages are free.

On macOS, launchd runs the scheduler through `caffeinate -i -s`. The assertion
lasts for the scheduler's entire lifetime, including the time between crawls.
`-i` prevents idle system sleep on battery and AC; `-s` additionally prevents
system sleep while on AC. The display can sleep normally, and locking the
screen or closing the browser does not stop crawling. Keeping the system awake
uses more battery; connect power for continuous unattended operation.

The scheduler no longer requires a full wake or queries `pmset -g systemstate`
before starting a due crawl. If macOS gives it CPU time during a background
wake, it can start immediately. A maintenance wake alone cannot guarantee that
macOS will keep the CPU or network available long enough to finish a crawl;
the continuous assertion prevents the idle sleep that caused missed runs.

Each active macOS crawl holds a bounded `caffeinate -i -s -w <worker PID>`
assertion. This prevents idle sleep and prevents system sleep while on AC from
suspending requests and exhausting the 45-minute deadline. `caffeinate -s` is
valid only on AC. This worker assertion also protects manual crawls. It ends
when the crawl finishes, fails, or its worker exits. The separate scheduler
assertion remains until the launch agent stops.

Closing the laptop lid, explicitly forcing sleep, shutdown, logout, an exhausted
battery, or loss of internet can still prevent fresh results. No local app can
execute while macOS has suspended the CPU. The scheduler catches up after login
or wake. Running during forced sleep, closed-lid sleep, or shutdown requires a
separate always-on computer/server. The 90-minute cadence is a start-time target,
not a guarantee that every source successfully refreshes.

To install or update from the project root:

```sh
npm run build
python3 scripts/install-local-scheduler.py
```

Once the crawler and listing maintenance modules have been built, `node
scripts/build-scheduler.mjs` can rebuild just the scheduler. The installer preserves
existing log paths and saves the previous agent configuration beside its plist
as `com.internshipmatic.scout.plist.before-supervised-scheduler`. The upgrade to
continuous wake protection also saves `com.internshipmatic.scout.plist.before-continuous-awake`.

Check the live service with `launchctl print gui/$(id -u)/com.internshipmatic.scout`.
New installations log under the project's ignored `output/live/` directory;
reinstalls preserve existing log paths, including `~/Library/Logs/Internshipmatic/`.
Verify the continuous assertion with `pmset -g assertions`; the owning process
should be `caffeinate` with `PreventUserIdleSystemSleep` and, on AC,
`PreventSystemSleep`. Stop the assertion and scheduler together with
`launchctl bootout gui/$(id -u)/com.internshipmatic.scout`.

Repository plists are portable templates containing `__PROJECT_ROOT__` and
`__HOME__` placeholders. The scheduler and resolver installers fill their paths
locally. To render a dashboard plist, run
`python3 scripts/render-launch-agent.py scripts/com.internshipmatic.dashboard.plist`.
It writes an expanded plist under ignored `output/launch-agents/`. Install that
rendered file with launchd; repository templates must be rendered first. Keep
expanded plists out of source control because they contain local paths.

Intern List is an active catalog source. Its adapter sends category-specific
POST requests to the Jobright mini-sites API, with a public HTML fallback.
Standalone API URLs remain excluded from the catalog because they lack the
required category body. See [the Intern List API](intern-list-api.md).

Large inventories reuse a normalized redirect index during persistence; the
index refreshes after an external database commit or at most one minute later.
Source settlement skips exact listing inputs already committed by early
publication, while changed payloads, HTTP validators, and resolved destinations
are saved normally. Failed early batches remain eligible for settlement.
This prevents a 60,000-role feed from rebuilding the entire redirect map twice
per role and then repeating every upsert in a long writer transaction.
