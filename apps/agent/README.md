# @sc2tools/agent - local replay daemon

Watches your SC2 Replays folder, parses each new replay, and uploads
the result to the SC2 Tools cloud API. Ships with a production
PySide6 GUI window for non-technical users, a system-tray indicator
for power users, and a console fallback for headless / CI runs.

## For end users - the easy path

1. Download `SC2ToolsAgent-Setup-X.Y.Z.exe` from the releases page.
2. Double-click the installer.
3. The agent launches and opens the **main window**. The
   pairing card says **Getting your code…**, then shows a large 6-digit
   code and its expiry countdown. Click **Link this PC in your browser**,
   sign in to SC2 Tools, and confirm the PC. The code is already filled in.
   Use **Copy code** for another browser or **Get a new code** to refresh it.
   If the internet is unavailable, leave the window open: it keeps trying.
   **Retry now**, **Open activity log**, and **Need help?** are there to help.
4. Done. The agent keeps running in the system tray. To open the
   window again, click the Start Menu shortcut **SC2 Tools Agent**
   or the desktop icon.

No command line. No `.env` editing. The Settings tab inside the
window covers API base URL, log level, replay folder override,
auto-start on Windows login, and "start minimised to tray".

For detailed map playback, enable **Settings → Map replay → Automatically
capture map replays**. The agent records new games with
StarCraft II before uploading them, including movement, attacks, spells and
creep. This can use substantial CPU for several minutes per replay. Re-sync
does not record playback. Compatible saved recordings are reused.
Leave the setting off to sync standard analysis only. The website's
**Generate accurate playback** button can record one game on demand with
either setting, using agent 0.16.11 or newer.

**Streams** accepts statistic tokens such as `SC2 | {mmr} MMR | {record}` and
shows a live preview. Pick **Session**, **Head-to-head**, or **Both** beside
**Use current-match template** to add your selection to your plain-text
prefix. **Both** can render as
`GM Protoss | 5321 MMR v Maru | H2H: 3W–2L (60%) | Session: 4W–2L (67%)`.
Unknown statistics are omitted. Use `{record_with_wr}` and `{h2h_with_wr}`
in custom templates to include the win rate when there are decided games.
Automatic updates start off. Choose the connected
platforms, enable **Refresh titles at the start of each game** or the independent
**Refresh titles after each synced game**, and save the settings. Game-start
updates run once for each live game when the current opponent is ready.
Post-game updates use the opponent and results from that same match after
its replay syncs and run at most once every ten minutes. Both skip unchanged
titles. Twitch and Kick are selected initially. Two further switches, off by default,
set Twitch and Kick channel tags and the StarCraft II category at game start.
A further switch, off by default, saves an OBS replay-buffer clip after each game.
See [Stream titles](https://sc2tools.com/help/desktop-stream-titles).

If you unpair this PC on the website, the desktop window says **This PC was
unlinked from your account**. Click **Link again** and confirm the new code.
Your settings, queued replays, and sync history stay on the PC. Closing the
window keeps the app running in the tray; use **Quit** to stop it.

During an outage, the Dashboard shows the number of waiting replays and a
retry countdown. **Retry now** starts another attempt. Temporary connection
problems explain the connection hold. Recent games keeps the latest per-file
outcome with friendly text: link this PC again for 401/403, wait for the rate
limit for 429, or wait/retry when the service is busy for 5xx. Right-click a
failed row for **Retry**, **Copy error**, and Help. Read [Pairing problems](https://sc2tools.com/help/pairing-troubleshooting)
or [Sync problems](https://sc2tools.com/help/desktop-app-sync-problems).

## For developers - the source-install path

```bash
cd apps/agent
py -m pip install -r requirements.txt
copy .env.example .env
# (optional) override the cloud target:
#   .env -> SC2TOOLS_API_BASE=http://localhost:8080
py -m sc2tools_agent
```

By default the GUI launches. Pass `--no-gui` to suppress the window
when you are iterating on backend code; the tray + console UIs come
up exactly like 0.2.x:

```bash
py -m sc2tools_agent --no-gui
```

The agent stores its pairing token + preferences under
`%LOCALAPPDATA%\sc2tools\agent.json` (Windows) or
`~/.local/share/sc2tools/agent.json` (POSIX).

### CLI flags

| Flag | What it does |
| ---- | ------------ |
| `--no-gui` | Disable the PySide6 main window. Tray + console only. |
| `--start-minimized` | Hide the GUI on launch - only the tray icon shows. The autostart entry uses this. |
| `--version` | Print version and exit. |

## Architecture

```
runner.py
  +-- config.py          load env (+ state-stored overrides), pick state dir
  +-- state.py           atomic write of agent.json (paused, folder, GUI prefs)
  +-- autostart.py       HKCU\...\Run toggle for "run on Windows login"
  +-- api_client.py      bearer-token HTTP + retries
  +-- pairing/flow.py    /start -> poll -> token persisted
  +-- replay_finder.py   probe Documents+OneDrive for SC2 dirs
  +-- replay_pipeline.py import existing parser, build CloudGame
  +-- watcher.py         watchdog FS events + periodic sweep + override
  +-- uploader/queue.py  bounded queue, dedupe, pause, resync
  +-- updater.py         poll /v1/agent/version, verify SHA-256, install
  +-- update_cleanup.py  delete the installers and temp files it created
  +-- crash_reporter.py  Sentry SDK with PII redaction
  +-- crash_capture.py   local crash.log, exception hooks, Qt messages
  +-- ui/
        +-- gui.py       PySide6 main window  (production UX)
        +-- tray.py      pystray indicator    (always alongside the GUI)
        +-- console.py   stdout fallback      (headless / CI)
```

The runner brings up all three UI sinks and broadcasts each event
(pairing code, status change, upload success/failure) through a
multiplexer, so they are always in sync. PySide6 imports are guarded:
on a source install without `pip install -r requirements.txt`, the
agent falls back gracefully to tray+console.

## Companion and in-game panels

The **Companion** is part of the existing agent and is the initial page for
paired installs without a saved page preference. Existing window and page
preferences are retained. It uses the same account, replay library, updater,
and tray icon. Choose an opponent, browse your meetings, and inspect each
player's build and important tech milestones. Replay timings distinguish
construction **started** from unit, upgrade, and morph **completed** times.
Missing replay details stay unavailable; the app does not infer enemy tech
during a live game.

Enable **Opponent**, **Scouting**, **Session**, or **Build Order Ghost** independently
to keep separate panels above the game. The master assistance switch hides
native panels while preserving your individual choices. Updates preserve your
saved choices. Opponent and Scouting follow the active opponent even
while you browse someone else, stay visible through the match, and hide in
menus and replays. Closing the main window keeps enabled panels running;
quitting the agent closes them all. Session can remain visible between games;
its timer, record, latest-known MMR and rating region use your owned Session feed.
Rating region is not verified active-server detection.

The race-themed button on the compact opponent strip expands **Standard** when
scouting is unavailable, including between matches. During an eligible live game,
it opens or closes the floating **Scouting** report without changing the Companion
size or your saved pin choice. Opening the Agent from its shortcut or tray also
opens Standard if you left the main window in Compact; pinned panels keep their size.
It uses the same paired build cards as Detailed view, including unit icons,
upgrade timings, Ghost reference buttons and 3/6/10-minute or full-build ranges.
It follows the live opponent even while you browse another profile. Between
matches, compact clears the opponent and waits for the next match.

The report lists the builds from each player's last five games, newest first,
each with your result, the map and how long ago it was. **You** is your last
five games in this matchup. **Opponent** is the last five games in your library
against this player, linked accounts included; a game they played as another
race says so. Fewer than five says how many there are. Choose a game to open
its build order in the card below: the newest opens first, and each player's
card follows its own list. The app knows a player's builds only from your own
games against them, so a first meeting shows **First meeting** beside your own
five games, never a guess. **Assistance → Keep scouting closed on a first
meeting** is on by default: a pinned report opens only when there is an earlier
game against the opponent, and the **Scouting** button still opens it. A server
that does not send the lists yet keeps the single replay picker.

While StarCraft II has focus, the compact button's **Scouting** action and the
floating **Scouting** report accept mouse input without taking game focus.
Scroll either build order directly, and use the report's game lists, range and
window controls. Other compact controls and display panels pass clicks through to the
game. Use Alt+Tab to interact with those display panels or expand Compact.
Right-click the strip to expand Companion, minimize, close or open the shared
Agent menu. These window actions are kept off the compact strip itself.
Compact uses a transparent background with text and one original control: a
Protoss crystal, Terran scanner, Zerg organic eye or Default shield. Race
borders remain on expanded views and the other panels.

Native panel positions are remembered locally without changing their sizes.
Removed-monitor positions are restored safely onto an available screen. Use
**Assistance → Reset panel positions** to return to the default placement.

The Companion requires the matching API update for account data. Update the
installed agent through the existing update flow; a second installation or
pairing is not needed. OBS browser sources and Build check-in remain available.

The **Agent** dropdown is shared by Companion and every Agent page. It includes
navigation, **Border and animations…**, **Help and troubleshooting**, **Check for updates** and
**Quit SC2 Tools**. Update checks open the Dashboard so progress and results are visible.

The **Build selectors** screen contains the pre-game plan and post-game check-in.
Choices, opponent corrections, and notes use the same records as the website
and floating game cards. Their independent switches can be changed at any time.
Use **Expand build names** to read complete names, including choices marked
**Detected in your replay**. Floating cards widen, long names wrap above their
badges and records, and tall cards scroll. **Compact build names** restores the
smaller view. Known opponent identities appear in both check-ins as
**vs Barcode (aka KnownPlayer)**, including with loading-screen scouting hidden.
The **Randomizer settings** screen silently manages the matchup's eligible pool
and its **Draw a build order** switch, and shows the saved pick. In the loading
check-in, **Randomize** selects and saves one build even when the separate widget
is closed. Every display uses that same result; animation, sounds and Randomizer
speech stay in the separate widget. Under the saved pick the loading card shows
the draw as a still: the build's first steps and its opening unit, or both units
of a 2 Gate build or a two-building opener, the same units the widget reveals
for that game. With only **Draw opening units** on (set on the web), the card
shows the units alone, and keeps them in the **Locked in** bar.
Selection failures show a message and allow retry. Hidden settings do not poll
the account; opening them refreshes the saved pool. Failed saves retain the draft
and allow retry. The settings page displays the saved result without drawing again.
**Build Order Ghost** arms a recorded replay target for
each matchup and follows the live game clock in an optional floating panel.
Each feature has its own on/off control. Turn **In-game assistance** off
to hide every game panel and pause native assistance without clearing settings.
Game-screen assistance starts **off by default**: opponent and scouting pins,
pre-game and post-game selectors, loading-screen scouting, spoken scouting,
Session and Ghost. Enable In-game assistance and the individual features you
want. Mode presets allow features without turning those choices on. Existing
saved opt-ins are preserved when updating.

Save local **Ladder**, **Customs**, **Teams**, **Practice**, and **Review** presets
under **Customize mode**. Preset gates never rewrite shared account settings;
Hybrid team scouting supports a selected enemy and an expanded roster, with
explicit identity/team confirmation when authoritative IDs are unavailable.
Team ratings are labeled as historical 1v1 data, not invented current team MMR.
Team Ghost must be armed explicitly for the confirmed game; automatic check-ins
and Randomizer draws remain limited to supported human 1v1 matches. The optional
**Ctrl+Shift+F10** shortcut toggles assistance without leaving the game.
Ghost accepts local replay files, account replays, and explicitly published
admin examples. Star per-build references, filter the replay library, restore
earlier reference versions, and compare completed replay timings against them.
Choose **Compact**, **Standard**, **Detailed**, or **Full workspace** from
the size picker. Compact shows opponent name, race, MMR, your W–L record against
them, and your win percentage, with one race-themed control. No league field is
added. Standard keeps a compact opponent summary and switchable profile, scouting
and tool pages. Detailed adds more tech steps and upgrades, with a portrait rail
when the screen has enough room; Full workspace exposes full replay
timelines and notes. Home, Back, opponent arrows, game arrows, and Previous
encounters let you browse without losing selected replays or unsaved notes.
Manual size and information layout are retained. The **Agent** menu opens the
existing Dashboard, Settings, Streams, Replays, and Logs.

Cloud replay targets, references and late replies are fenced to the current
account. Unpairing or switching accounts clears private cloud-derived Ghost data;
explicit local replay targets remain local. Pending replay archives also retain
their owner, and older unowned tasks require an owned-game check before resuming.

**Voice on/off** in the Companion header controls spoken scouting independently
of pinned panels. **Assistance → Read scouting report aloud in Companion** is
the same saved switch; **Read report now** repeats the current live report and
**Stop reading** cancels it. This uses the Windows system voice without OBS.
Automatic reports require a fresh human 1v1 game or a confirmed live team enemy
and play once per game across Companion and connected OBS Browser Sources.
The first reader ready to speak handles the automatic report. They wait briefly for opponent history before falling back
to the known profile if enrichment is unavailable. Browsing history never triggers speech. Only notes marked
for readout are included. Master-off, a disallowing preset, stale telemetry, or
quitting stops speech; enable the per-mode speech gate under Customize mode if
needed. OBS and native voice choices remain separate; **Read report now** can
repeat a report deliberately, including for another confirmed team enemy. Missing native speech engines show an error
instead of silently claiming playback.

## Main window - what is where

| Tab | Contents |
| --- | -------- |
| Companion | Searchable opponent directory, meetings, build comparisons, recorded tech timings, notes, and independent game panel switches. |
| Dashboard | Shared status and recovery; Last game and locally tracked Today W–L/MMR; Synced with today's uploads, Waiting, persistent relative Last upload, Failed (24 h), and history-import progress. Pause and Open dashboard remain here; Re-sync is in Settings → Maintenance and Updates is beside the sidebar version. |
| Replays | Tabs: Recent games, Replay Librarian and Pro replays. Recent games: latest 200 local outcomes, kept across restarts. When, result, matchup, opponent, map, length, own MMR and status; status/date filters and collapsed history imports. Double-click opens game analysis. Right-click selects the exact replay in Explorer, copies its path/error, retries or re-analyzes; select failed rows for Retry failed. |
| Search (Ctrl+K) | Jumps to any page, tab or settings section. The sidebar lists each page's tabs under it, puts Activity log under Help, and collapses to a rail of icons. |
| Activity log | Incremental tail of `%LOCALAPPDATA%\sc2tools\logs\agent.log`, with complete tracebacks, readable level filters, Ctrl+F search, follow/pause, copy selection or last 200 lines, and Open log folder. Native crashes are written to `logs\crash.log`. |
| Settings | Replay folders and sync date range (including Last 30 days), start-up, updates, capture, build check-in and OBS. Use the section index or Jump menu to find a setting. Timing labels identify what applies instantly, what needs Save, and what takes effect after restart. The API field supports Reset to default and Test. |
| Streams | Shared stream title and YouTube description, connected channels, and verified or accepted per-platform save results. |

Closing the window hides it in the tray while syncing continues. A one-time reminder
explains where it went. Launching the shortcut again brings that same window forward.
Without a tray, Close offers Quit or Minimize and remembers the choice.
Use **Quit** in the tray or **Quit SC2 Tools** below sidebar Help to fully exit.

### Recent games and replay history

The first launch seeds up to 100 dated upload entries. Those entries do not
invent results from filenames; **Today** counts locally tracked game details,
using the played date in your local timezone. Net MMR compares consecutive
ladder games only when region, ladder race and both ratings are known. Synced
**+N today** uses upload time, so an old history import can increase that number
without changing today's W–L. The private `recent_games.jsonl` holds at most 200
rows in the agent state directory and only displays the currently linked account.

**Waiting** includes eligible replays still on disk, counted in the background;
queued files are already part of that inventory and are not counted twice.
The import card shows counts and measured throughput; ETA appears only after
enough samples and is hidden while paused or waiting for a connection. **Only
import this season** applies just that saved filter. **View on website** opens
your dashboard.

### Incremental library re-sync

Resume syncing, set the date range to **All time** and save. Open
**Settings → Maintenance → Re-sync replay library…** and confirm. The app
checks local files against saved analysis. Missing games and games analyzed
by an older parser need processing. Current games skip analysis. Missing
original replay files can queue for private backup independently.

The server permits one active run per account across PCs. The 24-hour
wait begins when the run starts, including a run that fails or is cancelled.
Large libraries can keep syncing past 24 hours while the Agent stays connected.
Keep the Agent open and the PC awake. If the Agent stops checking in for
15 minutes after the wait ends, the server frees the slot. Start another
incremental check to pick up missing work without reprocessing current games.
New game syncing continues normally. The website's **Settings → Backups & data**
shows active runs and the next eligible time.

Dashboard and Maintenance show the scan phase, files checked, current
games, successful uploads, queued backups, skipped files and errors. A
completed check can still have backups waiting. **Cancel re-sync** preserves
completed work. If a run stalls, check the initiating PC and contact support.

For troubleshooting and migrations, an administrator can open
**Admin → Users**, select the account (including their own), and approve one
early incremental check or one forced reprocess. Enter an audit reason and
confirm. Explicitly superseding an active run invalidates its authorization.
The approval expires in one hour and is used when the desktop app starts
the next run.

### Skipped games and desktop notifications

In **Replays → Recent games → Skipped**, older markers have an unknown date and appear
only under All dates. **Retry these** for an unresolved player, unreadable replay,
unfinished file or date-filtered replay clears only that reason. Fix the cause
first; the saved date filter still applies. AI games, incomplete matches and
resumed/synthetic results do not become ordinary ladder records by retrying.

To see a local result message such as **Victory vs Opponent (Z) on Alcyone LE**,
set **Settings → Desktop notifications** to **Every game** and Save. History
imports stay quiet. To get an unread milestone after a game, enable
**Show game milestones in the tray** beside that setting and turn on
**Milestones** under **Settings → Preferences** on the web. The agent waits
until you finish playing before showing it. To get a weekly report reminder,
turn on **Show weekly reports in the tray** and choose **Important** or
**Every game**. The reminder waits until play ends and the details stay in
your private [Notifications inbox](https://sc2tools.com/notifications).
See [Your recent games](https://sc2tools.com/help/desktop-app-recent-games)
and [Importing your replay history](https://sc2tools.com/help/desktop-app-import).

### Streams

The **Streams** page saves one title for your connected YouTube, Twitch and
Kick accounts and reports whether each title was verified or accepted. Kick's
public API can omit its title while offline, so an accepted offline save does
not claim verified readback or disconnect the account.

Edit the **YouTube description** directly below the shared title, then click
**Save title and description**. The description applies to both YouTube formats
and is saved for future sessions. A current unfinished pair is updated when
its ownership can be verified; the vertical description automatically includes
the horizontal partner's watch link. Unsaved edits survive page refreshes,
and saved templates preserve deliberately empty descriptions.

Pair the agent with your SC2Tools account, then use **Connect** for each
platform. Authorize stream-control permission in your system browser once;
SC2Tools keeps provider credentials encrypted on its server. Existing alert
connections need this explicit permission upgrade before they can manage
streams. The agent never asks normal users to register developer apps.
The only available YouTube channel is selected automatically. Two different
existing reusable keys are suggested when their horizontal and vertical roles
are clear; ambiguous keys still need your choice. Fresh setup defaults to Public,
Not made for kids, automatic next-session preparation and an editable description.
Review these choices and the exact OBS output names, then save setup. Existing
saved preferences and custom descriptions are preserved. Suggestions never
save settings or prepare broadcasts by themselves.
The server must provide the streaming API before these controls can connect.
SC2Tools never imports OBS login tokens or creates stream keys.

Deployment operators must enable **Update channel information** (`channel:write`)
in the registered SC2Tools Kick app before users connect stream controls. A URL
requesting that scope cannot grant it when the developer app has it disabled.
Normal users only complete the official consent screen.

After saving YouTube setup, open **OBS connection details** and choose
**Horizontal** or **Vertical**. **Fetch connection details** reads only that
selected reusable key. Copy its server URL and key into the Aitum output named
in the panel. The key stays masked until **Reveal key** or **Copy key** is used;
the agent keeps these details only in the open panel. Repeat for the other
format. This provides connection information; it does not write OBS settings.

Website account badges distinguish **Notifications ready** from **Stream
controls authorized**. A desktop agent paired to the same SC2Tools account
uses those stream-control permissions. **Ready** on a YouTube destination
means its session has also been prepared and bound to the saved key.

Click **Prepare YouTube session** once while both outputs are stopped. When
both show **Ready**, start their existing Aitum broadcaster buttons. If enabled,
SC2Tools prepares the next pair after both broadcasts have ended and both
outputs have stopped. Keep the agent running in the tray for this feature.
Each session has separate horizontal and vertical viewing links and chats;
the vertical description automatically links to its horizontal partner.

An existing pending broadcast on either selected key blocks preparation and
is preserved. Review that event in YouTube Studio before trying again. An
uncertain create response also blocks replacement; **Check / recover session**
can recover a known owned broadcast without inserting another.

**Advanced local setup** remains available for owners using their own OAuth
apps. Import a Google Desktop client with YouTube Data API v3 enabled. Twitch
requires a public OAuth client; Kick requires a client with the redirect
`http://localhost:8768/oauth/kickcallback`. Local connections use Windows DPAPI
under the agent's `streaming/` directory. Google's external Testing mode can
expire a local refresh token after seven days; use production consent for
ongoing use. Public rollout requires Google verification of the added sensitive
scope and enough shared project quota; packaging alone does not deploy the API.

The controller prepares metadata and sessions; OBS/Aitum sends the video.
It never starts a stream when the agent launches or when a game changes scenes.

The sidebar **Help and support** link opens the desktop guide. The round **?** buttons beside sync range, replay folders, OBS, build check-in and Activity log open their matching how-to. Closing the window keeps syncing in the tray; use the tray **Quit** action to stop it.

### Preview and place check-in cards

Settings → Build check-in → Cards previews either card with fixed sample data,
even with check-ins off. **Preview - nothing is saved** means answers stay local;
dragging the header still remembers the position for real cards. Any answer,
Escape or 90 seconds closes the sample, and real cards take priority. **Reset card
positions** clears every card kind and moves visible cards to their default spot;
**Open check-in queue on sc2tools.com** uses the same URL as the tray. Previews use
the last accepted replay's known race, falling back to ZvP; older history cannot
replace a newer race. Preview code does not change controller business logic.

On a real after-game card, click search, type, Enter to pick/focus the top visible
match, then Ctrl+Enter to confirm. Down focuses the first result without choosing;
Up returns to search. No match leaves the choice unchanged. Esc closes an opponent
list first, then means Later. These keys never activate a card over the game.

### Private scouting

Settings → Build check-in → **Show scouting at loading** is a local PC choice.
It starts off. With check-ins and this option enabled, loading cards show the
current opponent's record, recent opening samples, best recorded answer, each
player's last five builds in short form (`Their last 5 games: W vs 12 Pool · …`,
newest first, with your result) and a two-line private note. Turning off
Ask during the loading screen leaves a slim scouting-only card only when
Show scouting at loading is enabled. Missing or ambiguous identity never borrows
another account's private note. **Open dossier**
opens the validated account path in your configured dashboard.

After the replay syncs and identifies the opponent, **Note for next time → Save
note** saves up to 500 characters to that opponent's private dossier, separately
from the game's check-in notes. Notes are never enabled for read-aloud. Scouting
uses a bounded authenticated device-room brief with a current-game cache fallback;
private notes and the build lists do not go to OBS overlay rooms. Native cards retain their Windows
capture-exclusion request and non-activating loading flags. Offscreen tests verify
those requests, not every capture tool's behavior or real OS foreground state.
Read [Private desktop scouting](https://sc2tools.com/help/desktop-scouting).

## Tray menu (right-click the indicator)

| Item | What it does |
| ---- | ------------ |
| Status lines | The same status and next action as the window; full headline in the tooltip. |
| Install update vX | Requests the pending installer at the next safe moment. |
| Open SC2 Tools | Default/double-click action; restores the running window. |
| Open dashboard | Opens your account in the browser. |
| Build check-in… | Opens a pending game check-in or its website queue. |
| Pause syncing / Resume | Shared with the window and persisted across restarts. |
| Pause → For 1 hour / Until I resume | Holds queued replays; a timed pause resumes automatically. |
| More → Add replay folder… | Opens the window's Qt picker; applies immediately with Undo. |
| More → Re-sync library… | Uses the window's confirmation and paused/date-filter guards. |
| More → Open log folder | Opens the local logs in Explorer. |
| More → Check for updates | Reports a ready version, up-to-date result, or failed check. |
| Quit | Stops the agent. |

Replay folder rows show region, toon handle, replay count, newest replay age, and
Auto-detected / Added by you. Hover for the raw path, use Open in Explorer, or
press Delete to remove a row. Add, Remove, and Auto-detect persist immediately;
Undo restores the previous selection without resetting upload history. Redirected
Windows Documents and localized OneDrive folders are included in detection.

### Game Mode

Settings → Performance offers Gentle (up to 2 workers, idle priority), Balanced
(up to 4 workers, below normal priority), and Maximum (up to 12 workers, below
normal priority), each limited by CPU count. Save and restart to apply the worker
count. Existing custom worker limits remain until a speed is saved. On POSIX,
background workers request nice(10).

Companion defers hidden scouting timelines and their icons until that view opens.
Keeping the app hidden or Compact does not build the full replay-history views
when opponent data arrives. Opening a scouting page uses the selected replay,
time range and worker/supply filter.

Pause history import while I'm in a game is on by default. The shared live-game
gate holds new history parses, queued historical uploads and archive jobs through
loading/play and for 20 seconds after the match ends. An upload already in flight
finishes durably; the next historical batch waits. Fresh rank-zero replays retain
their priority lane.
A reserved overflow of up to eight pending priority games keeps fresh results
moving when history fills the primary upload queue. Larger new bursts defer for
a later sweep; already accepted retries remain retained.
Automatic accurate replay capture does not start mid-match. Pause on battery also
holds background work. A 120-second event silence or 45-minute match safety limit
releases the gate; --no-live disables it. Manual Pause holds all queued syncing.

The separate update card offers What's new (Markdown notes), Install now, and
Later (24 hours). Optional automatic updates respect the saved setting; Install
now still works when auto-update is off. Required updates defer at most 24 hours
from first discovery. Every install waits for two idle minutes, stopped OBS
outputs, and no capture. Failure leaves Retry and Download installer actions.
Installers download to `%LOCALAPPDATA%\sc2tools\updates`. Once the new version
runs it deletes its own setup and older ones there and in `%TEMP%` (where
versions before 0.25.6 left them), plus abandoned partial downloads.
Capture notices cannot erase an update. After a version change, an Updated toast
and What's new link offer bundled notes even offline. Source checkouts use the
manual installer path. No release is published by these source changes.

Read [Tray and window](https://sc2tools.com/help/desktop-app-tray),
[Status lights](https://sc2tools.com/help/desktop-app-status),
[Performance](https://sc2tools.com/help/desktop-app-performance), and
[Updates](https://sc2tools.com/help/desktop-app-updates).

## Parse pool modes

The replay-parse step runs through one of two `concurrent.futures`
executors. Which one the agent picks is decided once at startup and
logged on the next line of `agent.log`:

```
parse_pool_mode=process workers=12       # the fast path
parse_pool_mode=thread  workers=12        # fallback, GIL-serialised
```

### What changed in v0.5.8

Process mode is the default again. v0.3.9 first shipped it and ran
into a `BrokenProcessPool` on every PyInstaller-frozen child during
spawn — the child's `sys.path` did not contain the analyzer roots
the parent had added, so `from core.sc2_replay_parser import …`
inside the lazy import path of `parse_replay_for_cloud` failed
during pickle-rehydration. v0.3.10 disabled the feature entirely
and pinned everyone to threading mode.

v0.5.8 re-enables process mode with three guardrails:

1. The worker function `_parse_in_worker` calls
   `bootstrap_analyzer_path()` as the FIRST thing it does on the
   child side, so the analyzer roots are unconditionally on the
   child's `sys.path` before any of its real imports run.
2. A synthetic boot-time probe spawns one child, asks it to import
   `core.sc2_replay_parser`, and waits 30 s for an answer. A failure
   means the agent transparently falls back to `ThreadPoolExecutor`
   for the rest of the session and logs `parse_pool_probe_failed`
   with the underlying exception type and repr.
3. A runtime catch in `_submit_parse` swaps the live process pool
   for a `ThreadPoolExecutor` if `BrokenProcessPool` ever surfaces
   mid-session (e.g., a worker OOM during an unusually long replay
   parse). The replay re-submits to the new pool transparently.

### Why process mode matters

`sc2reader` is GIL-bound. Under `ThreadPoolExecutor`, raising
`parse_concurrency` from 1 to 12 produced no measurable wall-clock
improvement on a backfill — every thread was waiting on the GIL
held by whichever sc2reader call happened to be active. Under
`ProcessPoolExecutor`, each worker is a real OS process with its
own GIL, so 12 workers actually parse 12 replays in parallel.

Measured impact on a backfill of ~12,000 historical replays:

| Mode | Wall-clock | Throughput |
| ---- | ---------- | ---------- |
| Threads, 1 worker | baseline | ~30 replays / min |
| Threads, 12 workers | ~baseline | ~33 replays / min |
| Processes, 12 workers | ~5× faster | ~150 replays / min |

The cost is memory: each warmed-up worker holds ~150 MB of
`sc2reader` parse state and the analyzer's build-detector caches.
On a 12-worker backfill that's roughly 1.8 GB of resident set above
the baseline agent — fine on any modern gaming PC, but worth
knowing about on a 4-GB-RAM Surface or similar.

### Forcing threading mode

Set `SC2TOOLS_PARSE_USE_PROCESSES=0` (or `false`, `off`, `no`,
case-insensitive) before launching the agent. The opt-out skips
the boot probe entirely so you don't pay the 1–3 s spawn warm-up.

```powershell
$env:SC2TOOLS_PARSE_USE_PROCESSES = "0"
py -m sc2tools_agent
```

Use this if you suspect the process-pool path is causing
instability on your install — and please include the
`parse_pool_probe_failed` log line in any bug report so we can
debug the underlying spawn issue.

### What to look for in `agent.log`

After a normal startup:

```
parse_pool_mode=process workers=12
```

After an env opt-out:

```
parse_pool_mode=thread workers=12 reason=env_opt_out
```

After a probe failure:

```
parse_pool_probe_failed err=broken_process_pool repr=… falling_back_to_threads
parse_pool_mode=thread workers=12 reason=probe_failed
```

After a mid-session worker death:

```
parse_pool_runtime_failure_falling_back reason=BrokenProcessPool(…) workers=12
parse_pool_mode=thread workers=12 reason=runtime_fallback
```

The runtime fallback only fires once per session — once the agent
has committed to threading, it stays there until the next restart.

## Tests

```bash
py -m pytest
```

Unit tests cover state round-trips (including the new GUI-pref fields),
config env handling, the API client retry/auth behaviour, the updater
(download + SHA-256 verify against a local stub HTTP server), the
crash reporter PII redaction, the upload queue pause / resync
behaviour, the autostart registry helpers (with a fake `winreg`),
and the GUI module import-without-PySide6 contract. Integration
tests against a live API are out of scope here - see
`apps/api/__tests__/` for that.

## Production packaging

```powershell
cd apps\agent
pwsh packaging\build-installer.ps1 -Installer
```

The script reads the canonical version from
`sc2tools_agent\__init__.py` and outputs
`dist\SC2ToolsAgent-Setup-<version>.exe`. Local `-SigningCert` signs both
the inner executable and setup. The release workflow uses owner-configured
SignPath Foundation signing and verifies trusted timestamped signatures; absent
credentials do not turn an unsigned build into a signed one. The installer drops a Start Menu
shortcut and optional desktop shortcut. Installation options default Windows
startup on for a first install; installer and Settings share the per-user
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\SC2ToolsAgent`
value with `--start-minimized`. Legacy Startup shortcuts migrate to this value,
and silent upgrades preserve the existing choice. The Finish page offers Launch
now. Uninstall keeps pairing/settings/logs unless local-data removal is explicitly
selected; original replay folders and cloud games are kept. See [packaging/README.md](packaging/README.md) for the full
build pipeline including code signing and the release-feed publish
step.

Read [Install, start-up and uninstall](https://sc2tools.com/help/desktop-app-install).


### Practice HUD and keyboard shortcuts

In **Companion → Build Order Ghost**, assign a target for your matchup and enable Ghost. Preview or move the Practice HUD between games, adjust opacity and size, and turn on voice cues if you want them. The HUD is hidden from screen capture by default and passes clicks through after you finish moving it. It follows target timings and does not verify your builds until the replay is available. See [Practice in-game with the desktop HUD](https://sc2tools.com/help/practice-hud).

Press **Ctrl+1–6** to open Companion, Dashboard, Recent games, Streams, Activity log, or Settings. **Ctrl+,** opens Settings, **Ctrl+S** saves on Settings, **Ctrl+F** opens log search, and **F5** refreshes the current data page. Use **Up** and **Down** to move between sidebar buttons and **Enter** to open the focused page.
