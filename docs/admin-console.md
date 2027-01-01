# Admin console

## Tabs at a glance

Overview contains Dashboard and Notifications. Community contains Users, Player
identities, Player channels and Moderation. Insights contains Global players,
Global trends, Classifier, Web analytics and Humdingers. Content contains Guides. Operations contains
Tools, Audit log and Infrastructure. Each page's Help link opens the relevant section here.

## Granting admin

An existing admin opens Users, finds the account, opens its detail page and uses
Grant admin. Server operators can also put the account's Clerk user ID in
`SC2TOOLS_ADMIN_USER_IDS`. Use an individual account so actions stay attributable. Revoke admin is available on the same user page; it cannot revoke your own role, the last administrator, or an account protected by the configured ID/email allowlists. Revocation uses a Mongo transaction; it requires a replica set such as Atlas. Remove an operator allowlist entry through the normal configuration process before revoking that account.

## Daily triage

Open Dashboard and work through Needs attention in order.

1. Read new support messages and check unread alerts for overdue jobs or stale backups.
2. Resolve open community reports. Several reports may refer to the same target.
3. Review pending identity submissions against their replay evidence.
4. Review player channel submissions in the filtered directory.
5. Open Infrastructure to investigate any capacity advisory or refresh provider data.

All clear means the queues above were empty at the displayed check time and
there was no cached watch or upgrade advisory. The dashboard
uses the cached advisory and leaves provider checks to Infrastructure. Refresh
the destination before acting and leave a short resolution note for other admins.

Open **Database storage** below Background jobs in Infrastructure to inspect
and sort individual collections. The dashboard links to that page from the
combined application database data and index size.

Tap or click an activity row's title, identity or message body to open its full
details. Keyboard users can focus the row and press Enter or Space. The details
panel shows the complete support message, included diagnostics and exact time;
linked accounts and infrastructure alerts have their corresponding destination
links. Status / Reply works inside the panel. Escape, Close or the backdrop
closes it and returns focus to the row. Opening details does not mark activity
read; use the row's own Mark as read control or a mark-all action (see
[Notifications and support inbox](#notifications-and-support-inbox)).

### Dashboard counters

- **Total users** counts registered accounts. The signup series counts recorded
  signups, including those in the two comparison weeks.
- **Agent downloads** counts website download clicks, with platform subtotals.
  A click does not confirm a completed download or installation.
- **First connections** counts a paired device's first authenticated agent
  connection. The app does not measure verified installations.
- **Active agents** counts paired devices with authenticated activity in the
  past 24 hours. The tile's labelled first-connection comparison measures newly
  connected devices. The dashboard has no historical active-device series.
- **Unread** counts activity and messages currently marked unread. Read status
  is mutable and has no week-over-week series.

The daily chart and its table use UTC dates. The current day is partial. The
week-over-week figures compare the last seven completed UTC days with the
seven before them. A zero baseline shows **new** when events begin.

## Moderation

Reports are grouped by target. Dismiss keeps the content and restores auto-hidden
review content. Remove unpublishes a community build, suppresses an opponent's
public profile, or permanently removes a review/comment. Removing review content
costs its author 20 review karma. Review content automatically hides after three
distinct reports; this does not mean three reports from one account.

Open the target in context before deciding. Expand Individual reports for each
reporter's reason, note and time. Add note accepts up to 500 characters. Dismiss
uses that note immediately; Remove opens a confirmation showing the target,
consequence and editable note. A failure stays on that card with Error ID and
Retry, which repeats the same action and note. Already resolved means another
admin acted first and the queue refreshes.

One decision resolves all open reports on that target, including reports beyond
the oldest 100 currently shown. Decisions and notes are stored on each
`community_reports` row as `resolution`, `resolvedBy`, `resolvedAt` and
`resolutionNote`. A build removal also records the note as its unpublish reason.
Filter by target type or sort by oldest, newest or report count. Clear the oldest
batch to reveal the next batch when the queue is capped.

## Identity and channel review

Review the evidence before approving identity or channel claims. Follow
[Player identities](player-identities.md) and [Player channels](player-channels.md).

## Users and repairing data

### Filters and export

Users shows 50 accounts per page with an exact matching total. Sort by Last
activity, Signed up, Games, Opponents or Agent last seen; click a heading again
to reverse it, or use the phone sort controls. Search matches email, internal
user ID or Clerk ID as literal text. Filters reset the page and remain in the URL.

- **All** includes accounts without replay data. **Has games** and **No games
  yet** use stored game counts; **Has agent** means paired at least once.
- **Signed up in 7 days** includes accounts created at or after the current time
  minus seven days. **Admins** includes the stored admin role and server allowlist.
- **Agent inactive 14 days** requires at least one historical device-token row
  and its newest recorded device activity to be strictly older than 14 days.
  Retained revoked installations count as pairing history. Missing activity is
  unknown and excluded; a newer device prevents an old installation from
  classifying the account as inactive. Device activity can be any authenticated
  Companion request, not only a heartbeat.

**Export CSV** downloads the current search and filter, latest replay activity
first (falling back to sign-in or signup for accounts without games). It streams
at most 10,000 users and reports truncation; narrow the filters for the rest.
Counts and the truncation flag are read when the export starts; the streamed
rows are not a database snapshot and can change during concurrent activity.
There is one export per administrator per minute and one active export on the
server. Columns are `userId`, `clerkUserId`, `email`, `signedUpAt`, `lastActivity`,
`games`, `opponents`, `agentPaired`, `agentLastSeen` and `isAdmin`. Text cells are
escaped for spreadsheets. The export contains emails: keep it internal and
delete it after use. Export audit rows record counts and truncation, not emails
or search text. No credentials are exported.

User detail measures:

- **Games:** stored live games and recorded wins/losses, including hidden and
  undecided games in the total. Deleted and pending-deletion markers do not
  count as replay history. Wipe confirmation uses the existing authoritative
  deletion preview; it can additionally include records already pending deletion,
  with an explanation beside the action.
- **Win rate:** wins divided by wins plus losses; no decided games displays an
  em dash.
- **Opponents:** stored opponent records for this account.
- **Last activity:** latest replay date on detail. The list and CSV fall back to
  last sign-in, then signup when an account has no replays, matching their sort.
- **Last sign-in:** the account's recorded `lastSeenAt`.
- **First replay:** earliest stored replay date.
- **Signed up:** account creation time, with absolute date and relative age.

Relative dates expose the absolute date on hover and as semantic time elements.
Copy either ID with Copy; if clipboard access is blocked, select the read-only
field and copy it manually. Recent opponents and the five most recent games
open the opponent drill-down; a game link selects that replay. Recent activity
shows this user's last ten retained notification events; View all opens a
user-filtered feed. Anonymized events are never relinked to a deleted identity.
The feed's unread total remains global, and Mark all read is disabled while a
user filter is active.

### Game results

The opponent and global-player game lists and selected-game detail use the same
result labels: Win, Loss and Tie. A neutral dash means the result was not
recorded, including an undecided replay; assistive technology reads it as
"Result not recorded". These are the stored game's result labels. Victory/Win
and Defeat/Loss are the only wins and losses; Tie/Draw is a tie, and anything
else is unknown, never a loss.

The opponent page opens with a **Head-to-head** strip over every game against
that opponent, whatever the list filter: W–L–T, win rate over decided games only
(ties and unrecorded results never count), average length of games with a
recorded duration, the five most played maps with each map's record, and the
last 10 results. Fewer than five decided games shows **Small sample**.

Both game pages filter by result (All, Wins, Losses, Ties) and map; the
global-player page also filters by user. Filters live in the URL, reset the
cursor and keep the selected game. In the list, j or ↓ selects the next game,
k or ↑ the previous one, and Enter opens the game and moves focus to its
detail; the arrows act while focus is in the list, and no shortcut fires while
you type in a field. Each selection is announced, for example "Game 3 of 25:
Victory on Alcyone".

### Repairing a user's data

Use the 300 ms debounced email/ID lookup in Tools, or open the user's detail page.
An exact internal user ID resolves to a chip; an arbitrary pasted string cannot
activate a repair. Verify email, game count, opponent count and recent activity.

Rebuild derives opponent counters from saved games and heals identity lookups.
It keeps games, the account and custom builds. Wipe is an all-history delete of
replay-derived data; it keeps the account and custom builds. Type the resolved
email, or internal user ID when no email exists, to confirm. The dialog states
the resolved game count. If that count changes, the API refuses the wipe: dismiss,
refresh the user or change/reselect the lookup, and confirm the new count.

A wipe has no Undo and deleted replay/detail objects cannot be recovered from an
account snapshot. Do not promise that it can be undone. Both entry points use
the same result line, including games, opponents and macro jobs; Dismiss resets
the card and Open user checks the outcome. Unknown IDs produce No user with that
ID. Games-only legacy IDs still must pass the normal owner mutation fence; these
records are not automatically turned into accounts.

Support snapshot shows active devices with platform, version, online state and
last recorded device activity, the same doctor
warnings shown to the owner, replay archive counts, the last five imports and
recent audit rows. It excludes tokens, replay paths and message bodies. Refresh
it before retrying an uncertain action. See the [operations runbook](runbooks/admin-operations.md)
for job health, Run now, audit retention and cohort definitions.

## Notifications and support inbox

Event types:

- **Signups**: a new account, from the Clerk webhook or its first sign-in.
- **Downloads**: a website Download click (an anonymous beacon with a masked IP).
- **Installs**: a paired desktop agent confirmed by its first heartbeat.
- **Messages**: a signed-in user's report from the app, or support email
  imported from Gmail.
- **Backups** and **Jobs**: an overdue Atlas snapshot or background job.

The line under the header shows Gmail import status. Only mail with the
configured label (default **SC2Tools Support**) is imported; a failed check
shows its error code and the next poll retries. Read the report, supplied
context and Error ID. A message's **Status** and in-app **Reply** live in its
row and its details panel. **Open user** opens the linked account directly
from a signup, install or message row.

Read state works at three scopes:

- **One event:** the row's Mark as read / Mark as unread button (on hover or
  focus with a mouse, always visible on touch screens). The change shows at
  once; if saving fails it reverts and offers Retry. Repeating it is harmless.
- **One type:** with a filter chip active, the header button reads, for
  example, **Mark 3 messages read** and marks only that type.
- **Everything:** with All selected it reads **Mark all 12 read**.

Each chip shows its unread count (hidden at zero). A failed mark-all shows an
alert with Retry; nothing is marked by the failed attempt. Mark-all is disabled
while a user filter is active. The sidebar badge updates in the same tab after
any of these. Add `?debug=1` to show the API source line when checking a
staging deployment.

## Audit log

Review administrator actions by action or target. Wipes include actual deleted game counts. Audit rows expire after 400 days and account deletion anonymizes their identifiers. Recording is best effort; follow the [operations runbook](runbooks/admin-operations.md#audit-log) for interpretation.

## Infrastructure

Provider capacity and operational health load independently; Retry only the
failed section, or Refresh now to check both. Watch is a prompt to investigate a
trend. Upgrade is a planning threshold, not an automatic purchase instruction.
Costs are estimates and may differ from final invoices. Inspect the provider's
own usage and billing page before changing a plan.

If Browser replay backup says Needs setup, check the private R2 bucket's upload
CORS rule and key permissions using [Browser replay backup](instant-analysis.md).
Database backups shows the actual Atlas schedule and freshness; authentication
failures can require rotating an expired service-account secret. For recovery,
follow [Restore database](runbooks/restore-database.md), preserving logged wipe
date ranges after a restore.

### Outbound bandwidth

Open **Admin → Infrastructure → Outbound bandwidth** (`/admin/health`).
Check **Sent** and **Share of sent** first. A large database read can show up
under **Received** even if the API sent only a small query. The panel refreshes
with the existing admin health check and shows the actual window for the API
instance that answered. It covers up to one hour in minute intervals and
starts over when that process restarts.

The API measures application bytes on TCP connections it opens, including
pooled connections. Known destinations are grouped by service. Unknown
hosts appear under **Other** or **Other (port 27017)**. The meter does not
record hostnames, IP addresses, credentials, request paths or payloads.
HTTP and WebSocket replies to clients, other processes, UDP and network
overhead are outside these counters. Render's billing figures can differ.

For longer comparisons, filter API logs on `outbound_bandwidth`. Sum the
per-destination `sentBytes` in the non-overlapping `intervalStart` to
`intervalEnd` records across instances for the same UTC period. Idle
intervals are omitted. The top-level totals already include the destination
rows. Compare with Render's server-initiated traffic over the same time
range. Dashboard snapshots overlap, so adding snapshots will count traffic
more than once. No historical breakdown is available before deployment.

### Personal chart cache

Under Operational health, Personal chart cache reports the setting of the API
process answering the request. **Off** means personal chart requests use their
normal API path; it does not mean there has been no traffic. Activity figures
are hidden while it is off. This card has no activation control.

When enabled, hits and misses are observations since that API process started.
Misses count newly started cache work, so do not turn these numbers into a request
hit rate. Stored entries can include entries awaiting expiry cleanup. Accounted
bytes include cache buffers, keys and tags, including retired entries still in
use; reserved bytes are a separate allowance for work in progress. These are not
total Node or MongoDB memory figures, a performance test or a cost-saving estimate.

**Not reported** means this API response lacks a complete valid cache snapshot;
it must not be read as Off or zero activity. Refresh now uses the existing health
checks. Changing the cache setting still requires the normal reviewed operator
configuration process; the card changes no setting or provider connection.

Optional coverage includes the overview summary, macro summary, MMR progression,
build/strategy mix, the original six personal charts, the four strength-adjusted
responses and the matchup win-rate-over-time chart (each keyed to the calibration
snapshot that computed it), the current streak, the Macro report, net MMR by
matchup with its opponent drill-down, the random-race summary behind the
matchup picker, and the opponent-MMR histogram with its games drill-down. It does not cover every dashboard
request: Doctor, the Opponents list and profile, build stats and other mixed
responses have additional dependencies. The cache remains off, with no measured
performance or cost saving claimed.

## Web analytics (GA4) setup

Set `GA4_PROPERTY_ID` on the API to the numeric GA4 property ID. Provide a Google
Cloud service account using `GA_SERVICE_ACCOUNT_KEY_B64` (base64-encoded JSON key),
or set `GOOGLE_APPLICATION_CREDENTIALS` to an available JSON key-file path. Enable
the Google Analytics Data API in its Google Cloud project. In GA4 Property access
management, add the service account email with Viewer access, then redeploy the
API. Keep the key on the API; never put it in a public web environment variable.

The production web stream is `SC2 Tools` for `https://sc2tools.com`
(`G-Y90FRFK3D7`). The site sends page views after analytics opt-in. In the
stream's Enhanced Measurement settings, keep browser-history page changes,
Site search, and Form interactions off. The site reports its own navigation
and filters the URLs it sends. The active Internal Traffic filter excludes
events tagged with `traffic_type=internal`.

In Pages and screens, use **Page path and screen class** to see individual
pages. Record views are grouped by route template. When testing in DebugView,
check for one `page_view` on arrival and after each client-side navigation,
including its location and preceding page referrer. Changing a filter or tab
on the same page should leave the count unchanged.

Choose a preset or a Custom inclusive date range of at most 365 days. The previous
comparison window has the same length and ends the day before the chosen range.
GA4 metrics may take 24–48 hours to settle. Realtime is separate and can be retried
without discarding the summary. Export CSV downloads the displayed top pages or
channels for the selected range. Share percentages use the displayed breakdown's
total; top pages use total page views when supplied.

## Humdingers plays

**Insights → Humdingers** shows who plays the Humdingers browser RPG and how
much, for the last 7, 30 or 90 days.

- **Totals** at the top: loads, daily players (each player counts once a day,
  added up over the range), active play time with idle time left out, plays
  over a minute, how many daily players had a save, and the furthest chapter in
  players' saves.
- **Players** lists the accounts that played, most recent first (up to 200).
  Each row shows the profile display name, with the BattleTag and email under
  it, and links to the account's admin page. The columns are the range's
  sessions and active play time, when the player last played, the furthest
  chapter, and the game clock (the play time stored in the account's saves).
  Select a player's session count to see each visit: when it started, its
  active play time, the chapter reached and whether the player saved. Accounts
  whose saves changed in the range appear even without sessions.
- **By day** has one row per UTC day with plays.

Every visit to the game page is kept with the account as a play session for 90
days, starting November 27, 2026; sessions are exported and deleted with the
account. The totals and the By day table come from anonymous daily counts that
go further back: a player is counted there through a hash of the day and their
account that is deleted after 35 days. See ADRs 0102 and 0103.

## Humdingers replays

From November 28, 2026 every visit also records a run tape: the player's button
presses and the few values the game read in their browser, enough to replay the
visit exactly (ADR 0113). In a player's sessions, **Watch** opens the replay of
that visit (with its length); a session without a tape shows a dash.

- The game plays in a frame that takes no input. **Play** and **Pause**, speeds
  1x to 16x, and **Sound** (off at first). Drag the position bar or click a mark
  to jump; jumping back starts the tape again and fast-forwards, which takes a
  few seconds for a long visit.
- The timeline marks fights (amber), wins (green), losses and game overs (red),
  saves (cyan), level-ups, hints read and new goals. Grey stretches had no
  button pressed for a minute or more: an idle tab, or a player who is stuck.
- **What happened** lists every mark and idle stretch with its time; click one
  to jump there. **Buttons held** shows what the player is pressing right now.
- The facts at the top give the visit's length, fights won and lost, hints
  read, and the goal the player spent longest on.
- A replay is exact on the build it was recorded on. The site keeps the last
  three builds under `/play/builds/`; an older tape plays on the current build
  and a notice says so. If the game ever stops matching the tape (a changed
  build, a lost part of the tape), a notice gives the time it happened; the
  timeline stays exact.

Tapes are kept for 90 days and are exported and deleted with the account. The
title's **Watch a demo** shows only for admins; players get **Hints** instead.

## Classifier console

**Insights → Classifier** shows where confirmed build check-ins disagree with the
label the replay detector produced, by disagreement volume. It never claims an
accuracy. Rows appear only once at least three players contributed, and samples
carry no player, game or opponent identity. Rules stay human-edited in Build
Studio; nothing here changes one. See [Classifier quality](classifier-quality.md)
for the views, the nightly job, Copy as test fixture and its guardrails.

## Global Trends

Player population controls choose whose uploaded perspectives contribute.
Use the directory, races played and each player's latest available rating to
define the cohort. Game filters narrow the individual games by date, matchup,
opponent rating and other recorded details. If both players uploaded the same
match, both perspectives count. MMR changes and momentum follow each player's
history separately. Read the sample size alongside a rate.

The filters share one pending state. Choose **Apply** or press Enter in a
filter field to update the charts and the address together. **Reset** restores
the applied settings. Remove an active chip above the charts to apply just that
removal, or choose **Reset all** to clear every filter.

Open **Views** to save, rename, apply or delete a private cohort. Built-in
presets are available to every administrator. **Copy view link** shares the
applied filters with another administrator. Links carry opaque player
references and include up to 50 selected or excluded players. Save larger
selections as a private view.

## Guides

Follow the [Guides admin workflow](guides.md#admin-workflow) for draft protection, video controls and statistics runs.

## Sharing views

Copy the current URL to share the Users, account-opponent, Global players,
Notifications or game-browser view. Search, filters, sorting and pagination
survive refresh. Defaults are omitted; unrelated parameters such as `debug`
are preserved. Searches settle after 300 ms without losing typing focus; use
the clear button or Escape to clear and refocus Search.

Filter and sort changes replace the current view and reset its page. Next and
Previous add history entries, so browser Back restores your earlier page and
selected game. A shared cursor cannot reconstruct its preceding pages; its
**First page** button returns to the beginning instead of guessing a Previous
cursor. Retained rows dim and say **Updating…** during a fresh request.

Sortable table headers show their direction. On phones the same columns become
cards with a Sort by control and type-specific order labels. A row's main link
opens its detail; other buttons and links remain independently usable.

Game links include `game`; global-player game links also include `owner`, the
internal ID of the user who owns that replay. An off-page selection loads from
the existing owner-scoped detail endpoint and explains that it is not on the
current page. A missing game offers **Clear selection** without discarding the
other filters. Do not remove `owner` from a global game link or substitute a
different account's ID.

Admin URLs still require an admin account. Sharing a URL does not grant access;
send it only through an appropriate private support channel.

## Build Studio

Open **Content → Build Studio** to traverse every released preset, every private
custom definition across owners, and every community snapshot, including removed
listings. Next definitions uses a stable keyset cursor; it is not an arbitrary
first-page cap. Private/community rows show their owner and source slug. Filter
by the owner's internal user ID when needed.

Select a definition to inspect all its valid stored steps and rules. A v3
rule-only definition legitimately has no authored steps. Released procedural
presets show their real source/description; empty legacy signatures are never
presented as executable criteria. The two Archon Drop presets expose the same
shared criteria used at their released tree slots, including a real Warp Prism
**completion by 6:00**. Structure presence, construction starts, production starts
and unit completion have separate clocks. Hallucinations and units without their
observed prerequisite technology do not satisfy real-unit counts.

For a preset, choose **Replace detection criteria**, **Disable this preset label**,
or **Keep released decision tree**. Replacement alternatives are ORed; every
condition within an alternative must pass. Lower priority wins, with the label as
a deterministic tie-breaker. Detection surfaces are fixed by the released
catalog: personal Protoss matchup presets cannot rename generic opponent Protoss
strategies, and vice versa; Terran/Zerg retain their existing shared taxonomy.
Private custom-rule matches take precedence. If a released match is replaced or
disabled and no replacement matches, it becomes **Unclassified** instead of
bypassing the edit through its old hardcoded predicate.

Authored preset reference steps and descriptions are editable independently of
detection. Steps do not become hidden rules. Supply is bounded to the SC2 cap of
200. **Run unsaved preview** evaluates bounded raw/synthetic events without a
policy write. **Review changes** shows before/after data; **Confirm save** applies
a new version using the expected active hash. A competing edit returns a conflict
and preserves the draft. Reload latest is an explicit discard action. **Review
restore to released** removes the selected preset's policy override. Global preset
policy history allows inspection of a complete historical manifest before
restoring it as a new immutable revision; it never rewrites history.

Custom/community definitions expose their safe complete JSON shape for editing
names, steps, signatures and v3 rules. Private notes, replay links, ownership,
publication/removal state and counters are not editable. A community correction
changes its published snapshot independently of the private source and keeps a
removed listing removed. Private saves can explicitly queue owner-scoped
reclassification. All saves check the current definition version and hold the
owner's shared data-write lease, so account erasure/restore excludes the edit.
Previous definitions are reviewed and restored as a new version. Community
versions include their listing title and description alongside the build rules;
restoring older records without those fields keeps the current listing text.
Private definition/version writes and linked game check-in renames commit in one
MongoDB transaction before cache notifications. All versioned admin saves and
preset restores require transaction support and return a recoverable 503 when it
is unavailable. Standalone development MongoDB permits only legacy owner saves;
it never falls back to partial writes for a versioned admin operation.
Invalid legacy definitions exceeding validated bounds are marked incomplete and cannot be
silently overwritten by their bounded projection; they require a reviewed repair.

The shared runtime contract is **schema 1 / evaluator 1** (`preset-policy-v1`),
not a promise that an old installed executable supports it. Compatible desktop
engines refresh the anonymous global manifest after healthy heartbeats. Signed-in
browser imports refresh before analysis, at most once per minute. The
visitor-only `/try` flow retains its no-API-before-save promise and uses bundled
classification rules. A validated last-good manifest survives outages; fresh
installs fall back to their bundled released
trees. Hash/schema/label incompatibility never installs an unverified policy.
Older clients and incomplete raw evidence keep their uploaded classification;
update and reanalyse those files to adopt current policy. Existing history does
not silently change after a global save. Confirmed build selections/corrections
remain the displayed label while the current detector result is stored separately.

Repository validation: `python apps/replay-engine/scripts/export_preset_catalog.py
--check` verifies the generated catalog, detector surfaces, source fingerprint and
full real-unit prerequisite/proxy tables. Re-run the generator after released
classifier changes. New executable labels/schema/evaluator behavior ship through
normal desktop/browser releases; an admin cannot upload executable code, URLs or
arbitrary new labels through this editor.
