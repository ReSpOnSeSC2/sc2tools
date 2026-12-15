# Changelog

All notable changes to `@sc2tools/agent` go here. Newest first.

## 0.27.8

### Fixed

- **Live scouting** could show another player's MMR and region when
  several accounts shared a barcode. The Agent now skips ladder searches
  for barcodes and uses a rating from the current match when available.
- **Companion** leaves the record blank when it can't confirm the barcode
  account. A dash can appear even in ranked games because SC2 sometimes
  shows a rating on the loading screen without sending it to the Agent.

## 0.27.7

### Changed

- **Settings → Maintenance → Re-sync replay library** now checks replay
  fingerprints in batches before opening the analyzer. Renamed files with
  current analysis can be skipped. Missing backups queue separately.
- Follow progress, cancel a run, or resume an interrupted check on the
  same PC. One manual re-sync can run per account every 24 hours, measured
  from the start. New games continue syncing during that wait.
- Administrators can approve an early incremental check or one full
  reprocessing run in **Admin → Users → Replay library re-sync**.

### Fixed

- **Help and troubleshooting** now shows which diagnostics have yet to run,
  which are in progress and which actually failed. Choose **Run system
  check** to see results.

## 0.27.6

### Added

- The desktop app now measures replay habits for both players in a 1v1.
  Barcode comparisons can use control groups, camera bookmarks, targeted
  orders, selection speed and action timing across the replay database.
  Choose **Settings → Maintenance → Re-sync replay library** to include
  these measurements for older replays still on disk.

## 0.27.5

### Fixed

- The postgame card now waits for the replay before suggesting a build.
  Previously, a quick Confirm could save your usual build or a randomizer
  roll as your plan, making a Twilight opening show up as Phoenix into Robo.
  You can still pick a build immediately. If you start typing notes while
  the replay uploads, the suggestion appears without replacing your notes
  or a build you chose.

## 0.27.4

### Fixed

- Replay Librarian's automatic tidying no longer leaves a new replay unsorted
  when another program has it open, such as StarCraft II showing the replay. It
  tries again for up to an hour and moves the replay once it is free.
- The Activity log records when automatic tidying waits for an open replay or
  skips one, and Skipped shows "Open, locked or unavailable" instead of a
  Windows error code.

## 0.27.3

### Added

- Pro replays lists five 2026 tournament packs, including HomeStory Cup XXVIII
  and XXIX, the RSL London Finals, the ISSL Premier Playoffs, and the Stellar
  Fest 2 online qualifier.
- Download a pack from its source, then select **Import ZIP** to browse and open
  its games in StarCraft II. Pro replays marks packs that require membership.

## 0.27.2

### Fixed

- Replay Librarian sorts season folders newest first in StarCraft II's Replay
  Browser and keeps Short Games below them. It removes old folders after their
  contents move, including empty read-only folders on Windows.
- Replay Librarian retries temporary Windows sharing errors during preview and
  apply. If a replay is still skipped, the Activity log records the reason.

## 0.27.1

### Fixed

- Windows upgrades now replace the bundled Qt runtime as a unit. This fixes
  the Agent staying in the tray when an older Shiboken library prevented the
  window from opening. If a file is locked, setup keeps the previous
  installation and reports how to retry. Settings, pairing, and replays are
  preserved.

## 0.27.0

### Added

- Search: press Ctrl+K, or click Search in the sidebar or the Agent menu,
  type part of a page, tab or setting name, and press Enter to go there.
- The sidebar lists each page's tabs under it: Companion's Scouting, Build
  selectors, Randomizer and Build Order Ghost, and the Replays tabs. The
  arrow beside a page shows or hides its list.
- The arrow beside Search collapses the sidebar to a rail of icons. Updates
  and Quit stay on the rail as two icon buttons.
- Companion shows a row of chips above the build orders, one for each
  previous game against the selected opponent, with the result, the date
  and the opponent's opening. Click a chip to open that game. Alt+Left and
  Alt+Right step through the games; Alt+PgUp and Alt+PgDn change opponent.
  With more games than fit, the mouse wheel moves the row.
- Dashboard has shortcuts to Scouting, Build Order Ghost, Replay Librarian,
  Pro replays, Streams and Activity log.

### Changed

- The Recent games page is now named Replays, because it also holds Replay
  Librarian and Pro replays. It reopens on the tab you used last.
- Activity log sits under Help in the sidebar. Ctrl+5, Ctrl+F and the Agent
  menu still open it.
- Help is in the sidebar's page list only; the separate "Help and support"
  link below it is gone.

## 0.26.6

### Added

- Open the Watch later folder directly from Recent games to find replays
  sent from the website.

## 0.26.5

### Fixed

- Open in StarCraft checks for the matching game executable before opening
  a replay. Incomplete Battle.net version folders are reported as missing
  builds.

## 0.26.4

### Added

- 1v1 replay analysis now records fight composition, losses and multi-kill
  moments without including player names in the summary.
- Open supported replays in StarCraft II on a paired PC, or save them to Watch
  later. Recent Games also lists supported organizer-published replay packs.
- Replay Librarian previews rename and folder changes before applying them,
  supports undo and can organize newly synced replays when enabled.

### Fixed

- Replay Librarian preserves large Windows file identifiers in its local
  journal, so previewed changes can be applied and undone on NTFS.
- Replay Librarian detects edits made after preview even when the file size
  and modification time stay the same.
- The two new replay pages open their matching help articles.

## 0.26.1

### Added
- Optional **Save an OBS replay-buffer clip** under the new **After each game**
  heading on the Streams page, off by default. When a game ends and its result
  is known, the agent asks OBS to save its replay buffer, which must already be
  running (a stopped buffer shows a hint, and the agent never starts it). The
  clip moves into a `Highlights` folder inside the folder OBS saved it in, named from the
  game once its replay syncs, for example
  `2026-11-28 21-05 PvZ Victory vs Barcode on Alcyone LE.mkv`, and is listed in
  the Stream Dock's Clips panel. Nothing is overwritten or deleted. It uses the
  same OBS WebSocket settings as the other stream features.

## 0.26.0

### Changed
- The Streams page groups its automatic switches by when they run:
  **At each game start**, **After each synced game**, then **Channels**.
- Companion's Randomizer switch is now **Draw a build order**: it turns the
  build draw alone, since opening units have their own switch on the web. A
  matchup the Companion adds starts with both draws off.

### Added
- Optional **Set channel tags** and **Set category to StarCraft II**
  switches under **At each game start** on the Streams page, both off
  by default. Tags follow your matchup, race and league, with `ViewerGames` in
  a custom game (when the live feed reports its map) and `Tournament` during a
  Series. Tags you set by hand are
  kept, and the category only changes at a game start, never back.
- Optional **Add a chapter to the OBS recording** under **At each game
  start** on the Streams page, off by default. Each game adds a chapter such as
  `Game 4 · PvZ` to the file OBS is recording. It needs OBS 30.2 or newer
  recording Hybrid MP4; otherwise it quietly does nothing.
- **Stream Guardian** on the Streams page: four optional warnings, all off by
  default (microphone muted for two minutes while live, frames dropping or the
  stream reconnecting, a game started with OBS neither streaming nor recording,
  still live on a break scene long after the last game). You pick which OBS input
  is your microphone. A warning is a silent tray notice and a banner in the
  Stream Dock, once per incident and cleared when the cause clears. It reads
  OBS every few seconds while live, only now and then to notice going live, and
  makes no request when every switch is off. A stream that runs only through an
  Aitum or vertical-canvas output counts as live.
- The loading card shows a Randomizer pick's draw as a still, under the pick
  and in the **Locked in** bar: the build's first steps, then **First unit**
  for a 1 Gate build or **Opening pair** for a 2 Gate build. It repeats the OBS
  widget's draw for that game instead of rolling again, and has no animation,
  sound or timer of its own. Catalog builds store no steps.
- The loading card's draw covers Terran and Zerg opening units too (**Opening
  pair** for a two-building opener), and with only **Draw opening units** on
  it shows the units alone under **Randomizer: opening units**, kept in the
  **Locked in** bar whatever build you play. Settings saved before keep their
  meaning: units still follow a drawn Protoss build only.

### Fixed
- The end card's "Checking your replay" bar no longer animates; it repainted
  the whole card about 180 times a second.
- Overlay click-through stops checking which window has focus while no overlay
  panel is open (it asked about 400 times a minute).
- Companion's Randomizer page no longer rebuilds an unchanged pool, or flashes
  its loading line, on each 3-second refresh.

## 0.25.11

### Added
- Choose **Session**, **Head-to-head**, or **Both** for automatic stream
  titles at game start and after the match syncs. Records include wins,
  losses, and win percentage when decided games are available. **Both**
  places the labeled head-to-head record right after the opponent and the
  session record last.

### Fixed
- After sync, opponent details and head-to-head results use the match that
  just synced. Saved copies of the previous preset switch to **Session**.

## 0.25.10

### Changed
- Automatic game-start stream titles show your MMR before your opponent, as in 5321 MMR v Maru. The title still shows your opponent if the rating is unavailable.

## 0.25.9

### Changed
- The Dashboard has one Install now. The status checks no longer repeat "Version X is ready to install." with a second Install update button. A version that failed to install or is no longer supported still shows there as a warning, with Retry on the update card.

### Fixed
- Install now works right after a match. It used to wait out the same two-minute quiet period as automatic updates, which also starts every time the agent opens, and it ignored the click without a word while the card said "Will install after this match". Now it installs at once unless a match is running, OBS is streaming or recording, or a replay capture is running. In those cases the button shows Queued, the card says what it is waiting for, and the update installs the moment that ends. Later cancels a queued install.
- The update card says what an automatic update is waiting for: the match, OBS, a replay capture, or "Will install in about 2 minutes if no game starts" after a game or a restart.
- The update card keeps showing "Downloading the verified installer…" until the installer starts, instead of clearing after a few seconds.
- After an update, the relaunched agent reads the settings saved since the previous copy started (API base URL, Workers after restart, Upload concurrency, Upload batch size and Log level), not the values that copy loaded when it started. 0.25.9 is itself started by 0.25.8's updater, so it can still carry those older values, through Restart agent and later updates, until you fully quit the agent and start it again.
- `agent.log` keeps startup, update and warning lines again. A Log level of WARNING or ERROR saved in Settings had silently dropped them. Levels quieter than INFO now run as INFO and write one `log_level_capped` line, and DEBUG still adds detail. Settings offers INFO and DEBUG; a saved ERROR shows as INFO, and the next Save writes INFO.

## 0.25.8

### Changed
- Saving `agent.json` makes about a third fewer Windows file calls (131 instead of 193 on a large history), so saves finish sooner while the agent is busy, for example parsing a replay.
- Loading `agent.json` parses the file once instead of three times, which halves load time on a large history.
- Replay capture checks whether it is switched on without loading your credentials, and rereads `agent.json` only after it changes. Waiting for a captured replay to upload no longer holds up the uploader's saves. An unreadable credential store no longer turns capture off; capture still needs it switched on in a readable `agent.json`.

## 0.25.7

### Changed
- A new look, Command Glass, matching the website: cooler blue-black surfaces, cards lit from the top, a lit primary button, softer corners and pill badges. Each race skin keeps its canvas, accent, focus colour, brand mark and border art.
- Cleaner layout. The sidebar is now the one place to navigate: your live status sits at the top (select it to open the Dashboard), the pages are grouped under Play, Sync and stream, and Setup, and the duplicate back, Home and breadcrumb row only appears in narrow windows, Companion and Compact. Every page opens with its title and a one-line summary of what it is for.
- The Dashboard leads with a status card holding the headline, Pause syncing and Open dashboard, with the checks below it (shown whenever something needs attention, behind Show details otherwise), then your numbers, then Last game and Replay folders side by side in wide windows.

### Fixed
- The mouse wheel scrolls every page, panel, floating window and dialog. Scrolling over a dropdown, number box, date, slider or tab no longer changes it unless you clicked into it first; lists and tables scroll themselves and hand off to the page at their end.
- Settings, Replay folders: a folder's path, its status (for example "Not found (external drive?)") and "Added by you" no longer draw on top of each other. Each folder shows its status, its path (shortened in the middle, full path on hover) and where it came from on separate lines.
- Activity log: the page summary sits under the title at every window size.

## 0.25.6

### Fixed
- Delete downloaded update installers once the new version runs. Updates now download into SC2 Tools' own `updates` folder. The setups earlier versions left in your temporary folder (about 230 MB each) are removed too, along with abandoned partial downloads and temp files left by interrupted saves. Only files SC2 Tools created are touched, and uninstalling removes the `updates` folder.
- Closing first-time setup with Esc, the title-bar X or the new Finish later button no longer quits SC2 Tools. The status card shows Finish setup until you complete it, and syncing starts then.
- Show one notification when a problem first appears: this PC was unlinked, startup failed, the replay analyzer didn't load, an update couldn't install, OBS rejected the saved password, or a replay folder is missing. You see it even when the window is hidden in the tray. Notifications wait until your match ends, and the tray tooltip now names the first problem.
- Try replays skipped because they couldn't be read (`parse_failed`, `analysis_failed`, `unsupported_replay`) once more after each update, since a new version can often read them after a StarCraft II patch.
- Keep replays that OneDrive hasn't downloaded yet, or that another program has open, waiting instead of skipping them at once. SC2 Tools tries them three more times over about 20 minutes before recording the skip, which the next update retries.
- Keep a local record of crashes: native crashes go to `logs\crash.log` (kept under about 1 MB, with a backup), and errors that escape a background task or the window, plus Qt warnings, go to the activity log. Nothing is sent anywhere.
- A failed save can no longer leave a timed pause on for good.
- Stop sc2reader's per-event messages from filling the activity log. They also carried player names.

## 0.25.5

### Fixed
- Show your record and win rate against the current opponent on the Compact bar and the pinned opponent panel instead of dashes. A record the cloud matched only by the opponent's display name is marked ≈ and says so in its tooltip; barcode names stay hidden.
- Pick the opponent's SC2Pulse account on your own server. Live SC2Pulse reports regions as text and the lookup compared them with region numbers, so the server never counted and no match was ever certain.
- Send the opponent's exact account to the cloud when SC2Pulse finds exactly one match, so your record, notes and opponent links attach to that account.
- Keep the pinned opponent panel's text size after changing skins, and fit "Random" and long records at the smallest Compact width.
- Still save the replay archive's progress on shutdown if Windows refuses to start the archive worker.

## 0.25.4

### Fixed
- Show which automatic title refresh options are saved and prompt to apply pending changes.
- Use newer replay game data to resolve more abilities and units while keeping existing replay IDs stable.

## 0.25.3

### Fixed
- Keep Orbital Command landings from appearing as extra upgrades in replay
  build orders.

## 0.25.2

### Added
- Opt in to tray notifications for unread game milestones after playing.
- Opt in to a weekly report reminder in the tray after play.

## 0.25.1

### Changed
- Make the Standard Companion window taller so the Scouting report shows more
  of both build orders above the Ghost buttons.

## 0.25.0

### Added
- List the builds from each player's last five games in the floating **Scouting**
  report, newest first, each with your result, the map and how long ago it was.
  **You** is your last five games in this matchup. **Opponent** is the last five
  games in your library against this player, linked accounts included: the app
  knows a player's builds only from your own games against them. Fewer than
  five says how many there are. Choose a game to open its build order. Until
  the opponent's account is confirmed, their side reads **Not identified yet**,
  never **First meeting**.
- Show the same two lists in short form on the loading-screen scouting strip,
  with long build names shortened so all five games fit.
- Add **Keep scouting closed on a first meeting** to Companion's Assistance
  settings, on by default. A pinned report now opens only when your library has
  an earlier game against the opponent. The Scouting button still opens it, with
  your own five games and **First meeting** on the opponent's side, never a guess.
- Include recorded camera tracks, a fuller build log, unit trade details and
  your own control-group and camera habits in newly analyzed replays.
- Follow a build in the native Practice HUD with a countdown, optional voice, and a capture-hidden preview you can reposition.
- Choose replay folders, history and Windows start-up on first setup before syncing begins. Existing linked devices keep their settings.
- Use keyboard shortcuts, save or revert pending settings, and choose a rolling Last 30 days replay sync range.
- Include your observed league when a ranked 1v1 replay records it, so
  enabled Discord channels can show verified league changes.
- Opt in to desktop randomizer draws without an open OBS source. Play the
  saved pick, reroll once, or dismiss the loading card.
- Re-analyze games on request from **Settings → Backups & data** on the website:
  the agent re-reads each requested game with the current analysis engine, from
  the replay on this PC or, when it is gone, a verified copy from your Cloud
  Replay Archive that is deleted right after reading, and uploads it like a new
  game. One game at a time, 100 per batch; never a full Re-sync or a recording.
- Record the engine and agent versions that analyzed each uploaded game.

### Changed
- Refresh Streams, menus and dialogs with the shared Agent theme. Stream setup
  controls wrap at the smallest size, and the native tray separates status,
  navigation, help and sync actions. See the [interface gallery](../../docs/images/agent-0.25.0/interface-gallery/README.md).
- Restyle the floating build check-ins and Scouting report with shared controls,
  readable build and status colors, and the selected skin's accent and race mark.
- Refresh the Companion console, build selectors and Build Order Ghost with
  flat surfaces, shared type and controls, and a mark and accent for each skin.
- Give the main window and its Dashboard a flat, modern look: quiet dark
  surfaces told apart by tone and space instead of a gradient bezel and a
  border around every panel, and one type scale in the system font (Segoe UI
  Variable on Windows 11). Buttons, fields, check boxes, tabs, tables, menus
  and tooltips share one style, and a page's main action is its only filled
  button.
- Give each skin one accent colour for the selected page, the main action and
  checked controls: violet for Default, gold for Protoss, steel blue for Terran
  and orange for Zerg. The race border artwork stays, and a small race mark
  beside the SC2 Tools name replaces the cyan dot.
- Keep text at 4.5:1 contrast or more in every skin and show keyboard focus on
  every control. Help buttons are round again instead of squeezed.
- Shorten the border animation to 0.3 s, and skip it while Windows has
  animation effects turned off.
- Bring Recent games, Activity log, Settings and Help and troubleshooting into
  the same look: one page margin, results and statuses in the shared status
  colours, the two upload-concurrency buttons as one segmented choice in the
  skin's accent, setting names always on the left, a muted subtitle, and
  Help's checks together in one card.
- Move the desktop Settings form into its own module. Use a section index on
  wider windows and see when changes take effect.

### Fixed
- Status lights on the Dashboard keep their colour after you change the skin.
- Say "and" in Help and support, Border and animations…, Help and
  troubleshooting and Save title and description. Windows read their "&" as a
  keyboard shortcut and drew a gap.
- Activity log and Recent games scroll at the smallest window size instead of
  squeezing their heading, filters and search over one another.
- Pressing Enter or F3 in the Activity log reveals the selected match while
  keeping keyboard focus on the search field.
- Build check-in preview buttons in Settings wrap when space is tight, so the
  page fits the smallest window without horizontal scrolling.
- The Dashboard's four counts and their captions sit on one line; View
  problems moves to the foot of its card.
- Show the release version in Windows file properties for the packaged agent.
  Reject a version mismatch before signing or packaging the executable.
- Make Practice HUD drag, resize and window controls respond in Move mode.

## 0.24.11

### Added
- Add optional game-start stream titles with the current opponent, known alias,
  race and head-to-head W–L record and win-rate tokens. Include a map only when
  the live source supplies it. A template preset preserves your custom prefix.
- Keep game-start updates off by default, with their own on/off checkbox in
  Streams. Choose the destination platforms and save to opt in; turn the
  checkbox off and save to stop future updates. The existing post-sync option
  remains independent. Saving a template or settings never publishes a title.

### Fixed
- Allow both automatic title options to be turned off even with a blank or
  invalid draft title, keeping the last valid saved template.
- Let the floating build-versus-build scouting report receive mouse clicks and
  wheel scrolling over either build order while StarCraft II keeps focus.
- Cancel pending title work when a game ends, its identity changes, the account
  changes or automatic updates are turned off. Retain attempted-title receipts
  so ambiguous platform requests are not automatically repeated after restart.

## 0.24.10

### Fixed
- Let build check-ins expand complete build names, including replay-detected
  choices, in floating cards and Build selectors. Wrap names above badges and
  records, keep tall cards scrollable and preserve selections while expanding.
- Show known opponent identities in parentheses at loading and after the game,
  including when loading-screen scouting is hidden.

## 0.24.9

Includes all changes prepared for 0.24.8 but not published in that installer release.

### Changed
- Protect the saved device token and OBS password with Windows user storage.
  Migrate before starting sync, preserve unavailable saved credentials, and
  require an explicit password replacement or removal in OBS Settings. Test
  connection uses a separate client and leaves the saved settings unchanged.
- Add Help system checks, Copy support info in Help, Activity log and the
  tray, and a reviewed local support bundle with redacted diagnostics and
  selected logs. Keep support tasks separate from replay sync and discard
  results when the linked account or connection changes.
- Add an account from your private web Sync health list and retry only the
  selected skip reason on one linked PC. Prefer exact saved SC2 accounts,
  keep the sync date range and capture opt-in, and safely retire old account
  work when linking changes. Preserve explicitly saved player-name overrides
  for their own account across restarts.
- Report current sync queues, skipped games and upload problems to your own
  Settings Sync health card. Include frequently seen unmatched player accounts
  there, with a small bounded report that clears resolved problems.
- Keep the health checklist current when the website connection, StarCraft II,
  OBS, player-name source or replay folders change.
- Explain desktop sync health in one dashboard card, with a next step for
  each problem, help links and Restart agent for startup failures. Keep its
  action buttons steady as live counts change.
- Match the tray dot to the dashboard: green, amber, red or grey when paused.
  Show disabled features in the card's grey footer.

### Fixed
- Use the opponent's current regional season and active race when selecting
  MMR. Prefer recent activity over a higher older team, and refresh season
  information across rollovers instead of keeping an old rating indefinitely.
- Play one automatic scouting report per game across Companion and connected
  OBS Browser Sources, preventing the same opponent MMR and scouting facts
  from being announced in two voices. Read report now remains available for
  deliberate repeats.
- Cancel pending readouts when the match, linked account or voice permissions
  change. Check native voice availability before claiming playback so an
  unavailable Windows speech engine leaves OBS free to read the report.
- Open the import help article from "Import help" on the import card and from
  "Help" on skipped lines; in 0.24.7 both opened nothing.
- Say why a card preview in Settings > Build check-in cannot open: In-game
  assistance is off, the app is not paired, or Companion is still connecting.
  It no longer claims the current check-in is already open for every refusal.

## 0.24.8

### Release history
- As of 2026-11-03, the existing `agent-v0.24.8` source tag had no published
  installer release. Its [tagged installer run](https://github.com/ReSpOnSeSC2/sc2tools/actions/runs/41217171109)
  failed the required signing check. Keep that historical tag fixed; the
  unpublished changes are carried forward in 0.24.9.

## 0.24.7

### Fixed
- Recognize early PvT ground Dark Templar openings as DT Rush before later
  Charge or Blink follow-ups. An early Dark Shrine excludes Charge-first
  labels; a proven Robo and real Warp Prism drop retains DT Drop priority.
- Require PvZ 2-Stargate Void Ray and 2/3-Stargate Phoenix openings to establish
  their Stargates, two bases and four real air units by 7:00.
- Let the floating scouting report's close and minimize buttons work while
  StarCraft II has focus, with other report content still passing clicks through.

### Changed
- Show recorded opening forecast percentages, confidence and effective sample
  size, plus linked account names when supplied by the scouting service.
- Clarify that account-synced Ghost practice assignments update their existing
  OBS source URL automatically, and include current widget-size recommendations.

After updating, use Recompute analysis to refresh an existing replay's stored
detected build. Confirmed planned-build selections remain separate from detection.

## 0.24.6

### Fixed - Reduce game-start and match-time load
- Defer hidden scouting timelines and their icons until the relevant view opens.
  Compact and hidden Companion windows no longer build full replay-history views
  when opponent data arrives; visible views still refresh when selections change.
- Avoid repeated native overlay style and ownership checks while focus and
  visible windows are unchanged; revalidate periodically and after window changes
  so click-through recovers if Windows or Qt changes the native handle or style.
- Keep queued historical uploads paused during matches when Pause history imports
  in game is enabled, preserving fresh replay priority and resuming queued work
  afterwards. Limit fresh-replay overflow to eight pending jobs so bulk file
  events retain backpressure; defer larger bursts safely for a later sweep.
- Coordinate the web Randomizer performance update: bound animated motion fields
  to 12 contenders and 30 frames per second, retaining the full weighted draw,
  selected winner, reveal timing, sound and voice. Correct frame-dependent motion.

### Included from main

- Repair recognized generated OBS source URLs after overlay-token rotation when
  OBS scene switching is already enabled. Follow exact owned replacements,
  preserve layout and URL options, and revalidate cached targets before writes.
  Custom sources and Docks require a manual URL update.

- Streams supports live statistic-token previews and optional updates to selected
  Twitch, Kick and YouTube accounts after synced games. Automatic updates start
  off, preserve platform receipts, skip unchanged titles and run at most every
  ten minutes without blocking replay uploads.

## 0.24.5

### Changed - Game-screen assistance is opt-in
- Start pre-game and post-game build selectors, and loading-screen scouting,
  off for new or unset preferences. Opponent/scouting pins, spoken scouting,
  Session, Ghost and the assistance master switch also remain off by default.
- Use the same explicit opt-in defaults in the Agent, API and website. Preserve
  saved enabled choices; missing or malformed flags do not enable prompts.
- Keep fresh offline sessions quiet. Apply a saved account opt-in as soon as it
  loads, without duplicate preference updates or waiting for another game event.
- Update Settings, help and documentation to explain how to enable features.

## 0.24.4

### Fixed - One Compact opponent display
- Fold the main Compact window into the visible pinned opponent HUD, preserving
  its position and leaving one race-themed scouting control. Explicitly opening
  the Agent still restores Standard; Compact remains available without a visible pin.
- Remove obsolete scouting input controls when switching surfaces and hide them
  immediately with the main window, preventing stray clickable icons after collapse.
- Refresh the visible opponent library and selected history about every 30 seconds
  between matches so uploaded games appear without manual refresh. Preserve loaded
  pages, replay selection and notes drafts; skip automatic library refresh in matches.

## 0.24.3

### Fixed - Reduce work while games are loading and running
- Apply each live snapshot to Companion panels once instead of refreshing the
  same panels and replay views several times through mode and roster callbacks.
- Pause expensive replay-folder discovery and inventory scans during matches
  when Pause history imports in game is enabled. Keep resync requests queued
  until the match ends; filesystem events still handle newly finished replays.
- Reuse unchanged build-chain layouts instead of removing and reinserting their
  widgets on repeated viewport events. Keep responsive rows and font changes.
- Skip rewriting the local replay state for unchanged window geometry, page or
  size settings, reducing disk work with large replay libraries.

## 0.24.2

### Fixed - Compact expansion and reopening
- Make the race button open Standard when scouting is unavailable, including
  between matches. During eligible live games it still toggles the scouting report.
- Open the main app in Standard when explicitly launching it or reopening it from
  the tray or shortcut. Preserve compact pinned panels and background startup.
- Keep expansion clicks out of the game's click-through exception; only the live
  scouting action accepts clicks while StarCraft II has focus.
- Fit two or three full-size build icons per row in narrower scouting cards by
  sharing available row space, including Detailed and the floating scouting panel.

## 0.24.1

### Added - Compact scouting control
- Toggle the floating scouting report directly from the compact opponent card.
  Use a slim transparent 420 × 44 strip with opponent identity, race, MMR, your
  record and win rate, and one original race-themed Scouting control. Compact has no box or
  decorative border. Window actions move to its context menu.
  While StarCraft II has focus, only this button accepts clicks; the rest of
  compact and every floating report passes clicks through. Alt+Tab restores controls.
- Share Detailed view's build-vs-build cards, unit icons, upgrades, Ghost reference
  actions and 3/6/10-minute/full-build controls with the floating scouting report.
  Its selected replay follows the live opponent independently of library browsing.

### Fixed - Check-in Randomize without an open widget
- Make Randomize select and save one build directly rather than waiting for an
  external widget to roll. Repeated clicks and connected displays reuse that result.
- Keep the native Randomizer settings page silent and its saved result read-only.
  Animation, sound effects and spoken results remain in the separate widget.
- Skip unavailable builds in the saved pool without deleting preferences, refresh
  open widgets after pool changes, and show actionable selection failures with retry.

### Fixed - Opponent reset and consistent Agent menu
- Clear compact opponent identity and record between matches and on stale telemetry;
  disable the scouting toggle until a current opponent is available.
- Share one Agent dropdown across Companion and every Agent page, including
  Check for updates, Help & support, Border & animations and Quit SC2 Tools.
- Open update checks on the Dashboard so progress and results are visible;
  disable duplicate checks and restore both menu and button actions afterward.

## 0.24.0

### Fixed - Account isolation and recovery
- Bind Companion snapshots, Ghost requests and reference writes to the captured
  account connection; clear private cloud caches and reject late account replies.
- Fence replay-upload acceptance, check-in callbacks and durable archive tasks
  across account/API changes. Legacy archives require owned-game verification.
- Release stuck build-selector requests after relinking, retry same-owner drafts
  safely and keep completed post-game cards completed.
- Clear Streams catalogs and OBS secrets when pairing changes, reject stale
  actions, and pause another account's saved broadcast setup until verified.
- Require trusted HTTPS update URLs, validate redirects before following them,
  bound installer sizes, reject malformed metadata and clean interrupted downloads.
- Restore Randomizer save retries and error visibility without enabling native
  draws or audio; stop hidden settings from polling account endpoints.
- Keep Scouting pins, update recovery, import/archive actions and Settings forms
  readable at small sizes without changing the approved window dimensions.

### Added - Remembered native panel positions
- Remember Opponent, Scouting, Session and Ghost positions locally, restore safely
  when monitors change, and provide an Assistance reset action. Preview and
  programmatic moves do not overwrite saved placement.

## 0.23.1

### Fixed - Companion resizing
- Wrap build-selector, Ghost, Randomizer and assistance controls instead of
  clipping their labels when switching to smaller layouts.
- Scroll Home, Builds and Randomizer vertically rather than compressing text,
  action buttons or build-pool rows. Keep the existing window sizes unchanged.
- Reflow team cards immediately on resize, size their header to its controls,
  and shorten long display names visually while retaining their full accessible text.
- Elide long navigation breadcrumbs cleanly and retain the full path in a tooltip.
- Keep scrolling from changing unfocused Companion dropdown values.
- Keep the Session timer, MMR and rating region clear of every themed border,
  including when resizing across the compact-frame threshold.

## 0.23.0

### Added - Native Session record and game-safe mouse input
- Optional, default-off Session panel shares the OBS widget's authoritative
  four-hour-inactivity record: wins, losses and elapsed session time. It remains
  available between games and uses the same local race artwork and controls.
- Show your own latest-known MMR and rating region when provided by owned
  Session metadata. These are not opponent ratings or active-server detection;
  the local SC2 API does not expose the active server. Missing values stay
  unavailable instead of becoming zero or guessed region labels.
- Reuse an existing owned overlay token for Session access. When none exists,
  setup requires explicit confirmation; polling and reconnects never create or
  recreate credentials automatically. Account, connection and freshness guards
  prevent stale records or another account's information from reappearing.
- In-game assistance off hides Session without resetting its record or saved
  choice. Its independent switch turns the panel and its Session connection off.
- Pinned panels and the main Compact bar automatically pass clicks through only
  while StarCraft II is the verified foreground application. Alt+Tab away
  restores interaction; Standard and other expanded layouts stay interactive.
  Existing minimize and close-to-tray behavior is unchanged.

### Changed - Widget-only Randomizer
- Keep current-game Randomizer draws, visuals, sounds and spoken results in the
  widget only. Companion retains silent shared-pool configuration and a read-only
  saved result; no native current-game Randomizer popup or draw engine runs.
- Build check-in cards show the widget's selected result. A Roll in widget action
  only releases its decision hold, never performs a native draw. Native scouting
  voice remains independent and unchanged.

## 0.22.1

### Fixed - Replay icons and installer verification
- Resolve replay steps with incomplete categories against the bundled unit,
  building, and upgrade icons, including Sentry and Phoenix, without changing
  their recorded event categories or timings.
- Add a direct Border & animations action in the Companion Agent menu.
- Keep the full opponent card scrollable in narrow Standard profile views,
  instead of clipping it to a thin strip, without changing window dimensions.
- Allow the expanded packaged-GUI verification up to 60 seconds on cold Windows
  runners and report sanitized diagnostic stages when verification fails.

## 0.22.0

### Added - Hybrid team Companion
- Compact follows the selected enemy; expanded layouts show the enemy roster.
  Confirm your player and teammate/enemy roles when authoritative team IDs are
  unavailable. Team scouting labels historical 1v1 MMR and head-to-head records
  rather than inventing current team ratings or aggregate team records.
- Arm Ghost explicitly for one confirmed team game from a selected replay player
  or example. Local team replays expose individual human-player build previews.
  Temporary targets clear on session, identity, roster, enemy, or assistance
  changes and do not overwrite saved 1v1 targets. Automatic team check-ins and
  randomizer draws remain disabled.

### Fixed - Consistent panels and private history recovery
- Pinned panels use the same frameless race artwork and themed minimize/close
  controls as Companion. Default retains the original purple appearance.
- Fill incomplete legacy Recent games receipts gradually from owned cloud game
  metadata without resyncing, re-uploading, or modifying the replay cursor.
  Preserve source paths, upload timestamps, richer new rows, and account scope;
  sort by actual played time and recover available Today record details.
- Keep OBS SDK credentials and repetitive connection-refused tracebacks out of
  the Activity log while retaining sanitized connection status.
- Refresh the illustrated how-to and landing showcase for the 0.22.0 local
  verification preview, separate from the current public stable download.

## 0.21.3 - 2026-10-23

### Changed - Smaller Companion and themed window controls
- Compact becomes a slim opponent bar with race, MMR, your head-to-head record,
  win percentage, expand, minimize, and close controls. Standard is 520 × 480;
  Detailed is 1024 × 800, with all pages and tools accessible at every size.
- Replace the Windows title bar with matching minimize, maximize/restore, and
  close buttons. Header dragging, edge resizing, and close-to-tray remain.
- Narrow layouts collapse navigation into menus and retain unsaved settings.
- Optional Protoss, Terran, and Zerg console skins use original generated
  textured artwork: gold and cyan, blue steel, and organic shell respectively.
  Responsive frames preserve corner details across all four window sizes.
  Default retains the original purple console unchanged; skins and short
  expansion effects are local, persistent choices independent of opponent race.

### Added - Expandable replay build orders
- Both players' icon chains default to three minutes, with six-minute,
  ten-minute, and full stored build-order ranges independent of window size.
- Load the selected owned replay's stored events, preserving repeated production
  steps and recorded timing types. Worker/supply steps can be included.
- Clearly label incomplete scouting previews, missing events, and retry states;
  viewing a different range never changes a saved Ghost target.

## 0.21.2

### Changed - One desktop console
- Dashboard, Recent games, Activity log, Settings, and Streams share the
  Companion's purple console frame, dark inset panels, typography, and controls.
- Agent navigation, return-to-Companion actions, menus, dialogs, check-in cards,
  and pinned panels use the same visual language without replacing controllers.
- Changing pages keeps the window size, information layout, selected encounters,
  and unsaved settings intact. Compact retains its small opponent-only layout.
- Assistance controls explain the master switch and always-on-top panels in plain
  language, including that scouting timings come from previous replay history.

## 0.21.1 - 2026-10-23

### Changed - Reference-led Companion console
- Replace the tab-heavy Companion shell with a persistent portrait dossier,
  Home/Back navigation, separate opponent/game arrows, and replay history.
- Compact adds your W–L record and win percentage; Standard uses opening icon
  chains, Detailed adds tech and upgrades, and Full retains complete timelines.
- Preserve selected encounters, history scrolling, and unsaved notes while
  refreshing or changing information layouts.

### Added - Native scouting readout
- Optional desktop scouting speech with a header switch, manual repeat, and Stop;
  uses the Windows system voice without requiring OBS or browser audio.
- Saved local and per-mode speech switches respect master-off, live freshness,
  human 1v1 scope, note consent, and one automatic announcement per game/session.
- Unsigned verification builds remain separate test artifacts; they do not
  replace the signed public stable download or bypass the signing requirement.

## 0.21.0

### Added - Complete Companion controls

- Choose a build before the game and confirm or correct both players' builds
  after the game directly in the Companion, using the existing build check-in
  records and preferences shared with the website and game cards.
- Control the randomizer from the Companion, including its eligible build pool
  and persisted match result, without requiring an OBS browser source.
- Arm a Build Order Ghost from a saved replay and follow recorded target steps
  against the current game clock in an optional always-on-top panel.
- Open or drop a local .SC2Replay, preview either player's timed build, and
  assign it to an exact matchup. Star a reference replay per build in Builds
  and Opponents; account references are available in the desktop Companion.
- Administrators can preview and explicitly publish curated replay examples.
  Private imports and starred references are never published automatically.
- Native-first how-to guides and the landing page include real desktop
  screenshots with clearly labeled sample data.
- Each feature has an independent on/off control. The master assistance switch
  hides all game panels and pauses native assistance while preserving choices.
- Saved Ladder, Customs, Teams, Practice, and Review presets remember local
  panel choices without rewriting shared account settings. Unsupported team
  guidance remains clearly unavailable rather than guessing a 1v1 matchup.
- Four information layouts fit the current monitor: Compact shows only
  opponent name, race and MMR with a small expand button; Standard adds tabbed
  build information; Detailed adds tech timing detail; Full workspace exposes
  all replay tools. Manual resizing and the chosen layout remain saved.
- An optional Ctrl+Shift+F10 global shortcut hides or restores assistance
  without stealing keyboard focus. Shortcut conflicts are reported visibly.
- Replay source filters, clear panel status, bounded reference history with
  safe restore, and post-game reference timing comparisons improve practice.

### Fixed

- Retry-After scheduling tests use a controlled clock and tolerate floating-point
  rounding, preventing intermittent Windows CI failures without changing uploads.

## 0.20.0

### Added - Native Companion

- Extends the existing paired agent with a clickable Companion for browsing
  opponents, previous meetings, build comparisons, notes, and important tech
  milestones for both players. Local SC2 icons ship with the installer.
- Independent Opponent and Scouting panels can stay above the game while the
  agent is in the tray. A master switch hides both and preserves individual
  choices. Preferences persist across restarts; all panels default to off.
- Uses the existing account and replay sync. Current opponent data is kept
  separate from manually browsed history and older post-game payloads.
- The matching API and scouting widget update supplies recorded tech timings,
  explicitly labeled as construction starts or completions. Historical data
  is not presented as observed enemy tech in the current game.

### Improved - Desktop reliability and history

- Dashboard shows the last game, locally tracked Today record/MMR, persistent
  upload facts and history-import progress. Recent games keeps 200 private local
  outcomes, with filters, exact-file actions, narrow retries and skipped reasons.
  Optional every-game notifications stay quiet during history imports. Re-sync
  is in Settings Maintenance; Check for updates is beside the sidebar version.

- PvZ Archon Drop detection requires a real Warp Prism completed by 6:00 and
  observed Archons, preventing late Templar transitions from being called drops.

- Desktop check-in previews use local sample data, remember dragged positions and
  reset every card kind. Search Enter picks the top result, Down/Up moves between
  search and results, and Ctrl+Enter confirms without automatic focus changes.

- Loading cards show private opponent history and notes, with a local scouting
  switch and a slim card when loading build choices are off. After-game cards
  save a separate private opponent note once the replay identifies the account.

- Desktop installation and Settings share one Windows startup switch; upgrades
  preserve choices and uninstall offers explicit local-data removal. Signing
  preparation verifies both executables before release checksums are generated.
- Saving desktop settings keeps the window responsive while the durable write
  finishes; completion and errors return to the window without losing edits.

- Launching a second shortcut restores the running window. Tray and window share
  pause state, timed pauses resume automatically, and quitting is available in
  the sidebar. Folder rows explain region/account, newest replay and missing
  paths; both Add paths apply immediately with Undo.
- Background history parsing, replay archiving, capture, and installer launches
  respect game activity. Performance profiles request lower worker priority;
  updates have persistent notes, safe-time installation, snooze and retry.
- Time-limited service notices use their own plain-text card and tray message,
  with safe links, toast deduplication and automatic expiry.
- Dashboard, sidebar and tray share one structured status with a cause and next
  action. Connection holds use that card, recent terminal failures expire, and
  the padded logo shows a matching coloured status dot.

- Pairing keeps running through outages, refreshes expiring codes, opens the
  browser with the current code, and offers recovery after a PC is unlinked.
- Sync retries use capped backoff and wake when the connection returns.
  Queued replays stay queued; Recent uploads shows terminal outcomes with
  readable errors and details to copy.
- Includes the coordinated desktop improvements merged since agent 0.19.0.
  Installer signing and publication follow `docs/runbooks/agent-wave2-release.md`.

## 0.19.0

### Added - Build check-in

- At the loading screen of a 1v1 a small "What's the plan?" card shows your
  builds for the matchup with their records. Click the build you are going
  for and that game counts toward its win/loss record, even if an early
  scout or an all-in knocks you off it before the replay meets every step.
  The card never takes keyboard focus from StarCraft II, leaves about 30
  seconds into the game, and is hidden from screen capture so it never shows
  on stream. It appears over Windowed (Fullscreen) and windowed modes.
- With the build randomizer on, the card says it will roll: pick a build to
  skip the roll on stream, press Roll now, or let it roll after a few
  seconds. "Change" reopens the list without letting the randomizer spin.
- When the game ends, "Which build were you going for?" pre-selects the best
  guess (your loading-screen pick, the randomizer roll, the closest match
  from your replay, or your usual build) and shows how the replay was
  classified. Confirm, choose another build, pick No set build, or Later, and
  add notes on what threw the build off. If you picked at loading and the
  replay matched, nothing is asked.
- The same card shows the opponent's build. Change it when the replay got it
  wrong; your opponent stats then use your correction. "Add new build…"
  opens the game on sc2tools.com with the custom-build editor ready for this
  replay, for your build or the opponent's.
- Settings has a Build check-in group (on/off, ask during the loading
  screen, ask after each game), shared with the website. The tray menu's
  "Build check-in…" reopens a card you closed. Your last settings are kept
  if the app starts before the network is up.
- The matching website update adds check-in cards on game pages, a header
  list of games waiting for a check-in, build-stat markers and a step-by-step
  guide in Settings → Help.
- Includes replay engine **1.6.12**, shared with browser Instant Analysis.

## 0.18.14

### Added - Timeline kills and losses

- Replay analysis now records unit, building and worker kills and losses for
  both players at each death's exact game time. Workers stay separate from units;
  morphs, Archon merges, canceled construction, temporary units and hallucinations
  do not inflate casualties.
- The matching website update adds a killed/lost breakdown below the timeline
  values. Army offers independent Units, Buildings and Workers filters; Workers
  shows worker casualties only. Counts follow the inspected moment, and filter
  choices persist when switching views.
- Update the agent and re-analyze older replays to populate the new breakdown.
  Missing records remain unavailable rather than appearing as zero casualties.
- Includes replay engine **1.6.12**, shared with browser Instant Analysis.

## 0.18.13

### Fixed - YouTube chat identity and Stream Dock recovery

- The matching cloud update discovers live broadcasts from your channel's
  structured live listings. Recommended videos can no longer connect your
  widget or Stream Dock to another channel's chat.
- Separate landscape and vertical YouTube broadcasts appear together in chat.
  A direct live-video URL stays pinned to that broadcast. Temporary polling
  failures retain each chat's position, and restored history stays silent.
- YouTube readers have a separate bounded request budget so multiple OBS
  sources cannot delay the Dock's settings. The Dock retries unavailable chat
  settings promptly and shows its loading state instead of claiming it is ready.

## 0.18.12

### Fixed - Live player identity and opponent intelligence

- Live games identify the local player by a unique name match instead of
  assuming player order. Missing, stale, or ambiguous names can no longer
  identify your own account as the opponent.
- The running overlay picks up player-name corrections from replay parsing
  and Settings, and can recover the local character name from a toon-verified
  recent replay when a cloud BattleTag does not match. Opponent lookups also
  recover when loading telemetry arrives late, and outdated profile responses
  cannot overwrite a corrected identity.
- The matching website update displays streak, cheese, rematch, rival, meta,
  top builds, favorite opening, and best-answer cards during the current
  match when their historical data is available.

## 0.18.11

### Fixed - Scouting timing and repeated activations

- Healthy zero-clock snapshots with the same established player roster retain
  the current match identity, even when the clock reset outlasts the normal
  telemetry grace period. Recovering gameplay no longer activates scouting
  or the randomizer a second time. Incomplete telemetry still expires, and
  confirmed menu and match-end transitions allow the next match to start.
- The matching overlay update waits until the match starts before displaying
  scouting for its full 15-second window. Reconnect preludes, delayed match
  keys, enrichment updates, and stale voice fallbacks cannot announce the
  same match again or announce the previous opponent.

## 0.18.10

### Fixed - OBS port scrolling and PvT opening labels

- Scrolling over the OBS port no longer changes it, even when the field has
  focus. Typing and deliberate arrow controls still work. Settings show the
  default **4455** and where to check the matching port in OBS.
- PvT Oracle-first openings keep their Oracle identity when Phoenix are added
  later. The two-Gate, fast-third Oracle into Robo and Twilight variant is
  recognized as **PvT - AlphaStar Style (Oracle/Robo)**; other Oracle-first
  openings use **PvT - Oracle Opener**.
- TvP Widow Mine Drop requires early mines and Medivac-first Starport production.
  Viking-first openings with later support mines keep their actual opening label,
  including **TvP - Fast 3 CC Bio**. The generic PvT mine-drop fallback follows
  the same Starport ordering rule.
- Includes replay engine **1.6.11**, shared with browser Instant Analysis.

## 0.18.9

### Fixed - Duplicate game-start widget triggers

- Brief loading-screen changes and temporary zero-clock snapshots retain
  the current match identity, preventing repeated randomizer and scouting
  triggers as an opponent loads. Missing telemetry still uses bounded grace;
  confirmed menu, replay, and match-end transitions retire the old identity.
- Healthy gameplay anchors a complete player roster. A different complete
  roster on the next loading screen starts a new match even when the agent
  missed the intervening end/menu snapshots. Partial player data and cosmetic
  clan, casing, or roster-order changes keep the existing match identity.
- The matching overlay update retains one reveal and scouting voice readout
  per match across reconnects and partial updates. Randomizer draws use the
  current matchup instead of the previous game's cached data.

## 0.18.8

### Fixed - Charge-first PvT build classification

- PvT Blink labels require Stalker Blink to be the first completed Twilight
  upgrade. Later Blink support no longer changes a Charge or Glaives opening
  into a Blink build, and Dark Templar's Shadow Stride no longer counts as
  Stalker Blink.
- Twilight-first Charge openings that start their third Nexus before 6:00
  use **PvT - Charge First (Fast 3rd Nexus)**. Later thirds retain the
  Standard Charge Macro label. Reanalyze saved games to update old labels.
- Includes replay engine 1.6.10, shared with browser Instant Analysis.

## 0.18.7

### Removed - TikTok LIVE Studio card

- The Streams page no longer shows the TikTok LIVE Studio card. **Open LIVE
  Studio**, **Start virtual camera**, **Stop camera**, **Check setup** and
  **Copy title** are gone, together with the OBS virtual-camera actions and
  the LIVE Studio detection that backed them. TikTok broadcasting stays in
  LIVE Studio itself; YouTube, Twitch and Kick titles are unchanged.

## 0.18.6

### Fixed - Returning to the between-games scene

- Recognizes SC2's slash-qualified UI names, including
  `ScreenLoading/ScreenLoading` and `ScreenScore/ScreenScore`, while retaining
  the raw screen paths for diagnostics. Loading switches early and score
  screens keep their configured post-game scene.
- Returning to a definite SC2 menu retires the finished match even when
  the local game API still reports its cached result. The results screen
  continues to use the configured match-ended scene; the menu uses the
  configured between-games scene and its existing debounce.
- A delayed opponent-profile lookup cannot publish an older active phase
  after the bridge has moved to the menu or a newer match.

## 0.18.5

### Added - YouTube setup defaults

- Places the YouTube description directly below the shared stream title with
  one **Save title & description** action. The description applies to both
  YouTube formats and future sessions; the vertical partner link is added
  automatically.
- Fresh setup selects the only authorized channel and suggests two distinct
  reusable keys when their horizontal and vertical roles are unambiguous.
  Public visibility, Not made for kids and automatic next-session preparation
  are shown as defaults. **Save setup** is still required before broadcasts
  can be prepared; displaying these suggestions makes no account changes.
- Adds an editable StarCraft II description for new setups. Saved descriptions,
  including deliberately empty ones, saved key mappings and unsaved edits are
  preserved. Unavailable saved channels and keys remain visible instead of
  being silently replaced by suggestions.

### Fixed - Kick titles while offline

- A title update accepted by Kick remains accepted when its API returns an
  empty title while offline. The Streams page distinguishes accepted updates
  from verified readback instead of reporting a failed connection.
- Inconclusive title checks preserve a valid account connection. Proven
  permission or identity loss still requires reconnection, and failed or
  ambiguous writes are never reported as accepted or retried automatically.

## 0.18.4

### Fixed - YouTube session recovery

- YouTube returns scheduled broadcast times at whole-second precision. New
  sessions use that precision, and a saved fractional-second creation request
  can recover its original owned event without creating a replacement. Exact
  operation, channel, title, description, audience and auto-start checks remain.
- The server recovers from complete active and upcoming event inventories,
  so a channel's archive of more than 200 past broadcasts no longer blocks
  recovery. An uncertain event that has already ended still requires review.

## 0.18.3

### Fixed - YouTube discovery during consent

- While a YouTube consent you just started is still open in the browser,
  channel and key discovery keeps trying at a steady pace without using up
  its automatic retries, so the first attempt after you approve loads the
  keys. Connecting Twitch or Kick no longer restarts YouTube's retries, and
  **Refresh connections** reloads the list even when names are already shown.
- The Streams headline now reports a completed consent, a lost connection or
  a successful background load instead of asking you to keep waiting.
- Discovery messages match the connection mode (SC2Tools account or your own
  Google client), a loading state no longer shows a previous failure's status,
  a server without stream controls is not retried automatically, and a
  channel with a single reusable key is told that two are needed. The
  dropdowns distinguish an automatic retry from an exhausted one, and the
  zero-key wording no longer appears on the Channel dropdown.

## 0.18.2

### Fixed - YouTube channel and key discovery

- An account already authorized for YouTube stream control showed empty
  **Channel** and **reusable key** dropdowns until **Refresh keys** was
  pressed. The Streams page now loads the channel and key names on its own
  after startup, after **Refresh connections**, and within seconds of a
  completed YouTube consent. A failed load is retried three times with
  growing delays and explained in plain words under the dropdowns; after
  that, **Refresh keys** starts the retries again. Discovery never selects a
  channel, key, visibility or audience and never marks a destination Ready.
- A restarted agent with a saved YouTube setup shows its saved channel and
  keys again, so **OBS connection details** can be fetched without first
  pressing **Refresh keys**.
- Scrolling the page with the mouse over an unfocused dropdown no longer
  changes the channel, key, visibility, audience or OBS destination choice.

## 0.18.1

### Added - YouTube connection details for OBS

- **OBS connection details** fetches the saved horizontal or vertical
  destination's YouTube server URL and stream key on request. The key starts
  masked, with explicit Reveal and Copy controls, and the panel identifies the
  matching Aitum output. Details clear when the selection or account changes
  or the panel closes; keys are never saved in agent settings or status.

### Fixed - stream setup and installer checks

- The Connect YouTube controls inside the horizontal and vertical cards are
  now real buttons. Connected cards show **Setup needed** or **Prepare session**
  so authorization and broadcast readiness are clear.
- Isolates the Windows packaging environment from unrelated native libraries.
  This prevents a local build from collecting an incompatible ICU DLL and
  starting without its window.
- Requires the frozen agent to construct and render its Streams workspace in
  an isolated offscreen check before an installer can be produced. The check
  does not load saved settings or connect to OBS or streaming accounts.

## 0.18.0

### Added - stream titles and paired YouTube sessions

- Adds **Streams** to the desktop app. A shared title updates connected
  YouTube, Twitch and Kick accounts with a separate verified result for each.
- Prepares independent horizontal and vertical YouTube broadcasts on two
  existing reusable stream keys. Both are bound before the broadcaster starts;
  each has its own viewing link and chat. The vertical description links to
  its horizontal partner.
- Optional automatic preparation arms after the first successful Prepare.
  It creates the next pair only after both broadcasts finish and both OBS
  outputs are confirmed stopped. Unknown or failed creation is preserved for
  recovery rather than creating duplicate events.
- Connects through the paired SC2Tools account with an explicit stream-control
  consent upgrade. Provider credentials stay encrypted on the server; an
  advanced local OAuth setup uses Windows DPAPI. Linking and initial
  preparation are explicit.
- Adds a redesigned stream studio with destination cards, session badges and
  collapsible YouTube setup. Visibility and audience require explicit selection.
- Adds TikTok LIVE Studio discovery, explicit launch and OBS virtual-camera
  controls for the horizontal feed, plus title copying and audio guidance.
  TikTok title changes and Go LIVE remain in LIVE Studio.
- Stream monitoring runs on its own worker and OBS connection, independently
  of the replay pipeline and scene switcher.

## 0.17.10

### Fixed - air openings keep their build labels

- Two-Stargate Void Ray and Phoenix openings keep their labels when they
  later add Carriers or Tempests. A Carrier produced before 10:00 used to
  override the opening even after a committed Void Ray army. The reported
  Rorschach LE replay now reads **PvZ - 2 Stargate Void Ray**.
- Carrier and Tempest rushes follow the first real capital unit and respect
  earlier Robo or Twilight transitions. Hallucinated units do not decide
  the opening.
- Hatch First labels require the natural Hatchery to start before the Pool.
  Pool-first macro games no longer receive a Hatch First label.
- Adds regression coverage for air transitions, Hatch/Pool ordering, and
  the previously fixed Terran starting-base and two-base timing rules.
- Ships bundled replay engine 1.6.9.

Use **Re-sync** (or **Recompute** on a game) to refresh games already uploaded.

## 0.17.9

### Fixed - Banelings, Ravagers, Brood Lords, Overseers and Transport Overlords are recorded

- They change type in place like Lurkers (Banelings since patch 5.0.11 at the
  latest), so no build log had them, the Ling/Bane labels and "ZvZ - Roach
  Ravager" never fired and a custom rule about any of them could not match.
  Each is logged once, when its morph finishes; unburrowing and Oversight mode
  do not log it again.
- The "2 Base Roach/Ravager" labels count Roach births only, so a Roach that
  becomes a Ravager is counted once.
- Ships bundled replay engine 1.6.8. Stored games gain these lines when
  re-synced.

## 0.17.8

### Fixed - Lurker Dens and Lurkers are recorded

- The replay types the Lurker Den `LurkerDenMP` and a Lurker is a Hydralisk
  changing type in place, and the engine read neither, so no build log had
  them, "ZvT / ZvP - Lurker Contain" never fired and a custom rule about
  either could not match. The den is logged as `LurkerDen` at its start,
  each Lurker as `LurkerMP` when its morph finishes; burrowing and
  unburrowing do not log it again.
- Ships bundled replay engine 1.6.7. Stored games gain these lines when
  re-synced.

## 0.17.7

### Fixed - build detection for the 12-worker game

- A proxy Robo (home Gateways, then a proxy Pylon with a Robotics Facility
  at ~2:15 and a Gateway beside it) is no longer labelled "PvP - Proxy 2
  Gate". A true proxy 2 or 3 Gate has its Gateways down between ~0:30 and
  ~1:15, so the rule now wants a forward Gateway started by 1:45; a forward
  Gateway at 2:00-3:00 (proxy Robo / Stargate, a 3-4 Gate with a proxy
  Gateway) is not one. The same rule labels an opponent's proxy 2 Gate and
  the new PvT / PvZ Proxy 2 Gate.
- A Stargate, Robo or Twilight started before the natural makes the game a
  tech opener: "PvP - 1 Gate Expand" used to swallow Stargate, Phoenix,
  AlphaStar, Blink Stalker and Rail's games whenever the natural came down
  before 5:00. New "PvP - Robo Opener" and "PvP - Proxy Stargate Opener".
- Worker births are counted: every Drone / Probe rule read 0, so a 14 Pool
  was "12 Pool", any Spire by 7:00 was a "2 Base Muta Rush" and the macro
  labels gated on worker counts never fired.
- PvT / PvZ: Archon Drop before Stargate into Robo; 2 Base Templar no longer
  takes Blink games; 2 Gate Blink (Fast 3rd) without a Robo; hallucinated
  Immortals ignored; Blink All-in (2 Base) needs two bases; Adept Glaives
  without the 4-8 Gateway cap; new PvZ Cannon Rush / Proxy Stargate Opener.
- Terran: the pre-placed Command Center is counted, so 3 Rax / 3-4 Rax
  Marine rush can fire and 2-3 Rax Reaper rush stops firing on two bases;
  two-base labels need two bases; a proxied Factory / Starport is Proxy
  1-1-1.
- Ships bundled replay engine 1.6.6. Stored games keep their labels until
  re-synced or reprocessed.

### Fixed - custom builds match the same games as the website

- A "proxied" rule no longer counts a third base. Town halls, gas and Spine /
  Spore Crawlers are proxies only when more than 80 units from your main;
  every other structure keeps the 50-unit test. A standard third Hatchery,
  Nexus or Command Center sits 50-80 units out on most maps, so "proxied
  Hatchery before 4:00" used to match ordinary macro games.
- The proxy list the agent uploads uses the same test and is marked as
  version 2, so the website can tell it from the older 50-unit list.
- Custom rules compare when a unit, upgrade or morph (Lair, Orbital Command,
  Warp Gate) was started, as the website does, instead of when it finished.
  The start is worked out from the build time, using the 8-worker patch
  5.0.16's times for games played on it.
- Rules on Zergling speed and Overlord speed now match. The replay names
  those upgrades in lower case, which the rule matcher refused.
- Built-in build labels are unchanged. Re-sync a replay to refresh the proxy
  list of a game uploaded by an older agent.

## 0.17.6

### Fixed - PTR games no longer replace your ladder MMR

- A Public Test Realm game (a `98-S2-1-<id>` account) no longer becomes the
  MMR the overlay and session widget fall back to. The PTR rating used to
  overwrite your ladder MMR whenever the PTR game was your newest. If a PTR
  game already replaced it, your next ladder game puts it back.

### Fixed - replay folders created while the agent runs are synced

- StarCraft II creates a new replay folder the first time you save a replay
  with a new region or account, including the 5.0.17 PTR
  (`...\Accounts\<id>\98-S2-1-<id>\Replays\Multiplayer`). The agent now
  checks for new folders on every sync pass (every 10 seconds by default)
  and starts watching them straight away. It used to look only at startup,
  so a PTR game's replays waited for a restart.
- Saving Settings no longer switches off folder detection. The Settings list
  used to be saved as the complete folder list, so a folder created after
  any Save was never watched. Folders you add are now watched alongside the
  detected ones, and a detected folder you remove stays unwatched until
  Auto-detect or Add folder… brings it back. Saving an empty list resets to
  detection alone. If you removed a detected folder before this release,
  remove it again, since older versions didn't record removals.
- "Add replay folder…" on the dashboard and "Choose replay folder…" in the
  tray add the folder alongside the detected ones. They used to leave only
  the chosen folder watched after the next restart.
- Replays in a `StarCraft II PTR` (or Test/Beta) folder next to
  `StarCraft II` in Documents are picked up too.

## 0.17.5

### Changed - pool openers are named by the replay's patch

- On 5.0.16, the 8-worker patch, the pool-first openers are named "8 Pool".
  On every other patch they are "12 Pool": before 5.0.16, and from 5.0.17,
  which restored 12 starting workers.
- 0.17.4 named them "12 Pool" on every patch. The website stores 8-worker
  games as "8 Pool" whichever agent sends them.

## 0.17.4

### Changed - 12 starting workers are back (StarCraft II 5.0.17)

- The pool-first openers are named "12 Pool" again ("Zerg - 12 Pool", "ZvP -
  12 Pool Rush", "ZvZ - 12 Pool into Baneling", "ZvZ - 12 Pool Speedling").
  From 0.14.3 they were "8 Pool" for the 8-worker patch 5.0.16. Only the
  names change; detection is the same.
- The engine's build-time table is back to the 12-worker game's values
  (Adept 27 s, High and Dark Templar 39 s, Reaper 32 s, Warp Gate morph 7 s).
  Uploads are unaffected, since they carry the times recorded in the replay.

## 0.17.3

### Fixed - APM matches StarCraft II

- Each game's APM is the number StarCraft II records in the replay, for you
  and your opponent. Counting the replay's events read about 14% low: one
  game SC2 recorded at 221 APM showed 196. A hotkey plus a target click is
  a single replay event, while SC2 most likely counts both inputs.
- The APM timeline keeps its shape and is scaled to SC2's number. Replays
  too old to record it are still counted from events, which now include a
  command repeated with its hotkey (queueing a second and third Probe, for
  example).

Use **Re-sync** (or **Recompute** on a game) to refresh games already uploaded.

## 0.17.2

### Fixed - replay stats sent to the website

- Your average APM and spending quotient now reach the website. Both were sent
  empty for every game, so the replay list, battle card and league benchmarks
  had no APM or SQ to show. SQ is the macro breakdown's spending quotient.
- APM is counted like StarCraft II's in-game APM: every command, selection
  and control-group action, averaged over the real time the player was in
  the game. It used to count commands only, which read far below the
  in-game number. Each action counts once, including control-group clear
  and steal (sc2reader's APMTracker counts those twice).
- The APM curve credits each player with their own actions. It compared
  sc2reader's 0-based user id with the 1-based player slot, so player 1 was
  shown player 2's actions and player 2 always read zero. Curves now carry
  a version (`v: 2`) so the website can skip the old ones, and a final
  window shorter than 15 seconds is folded into the one before, so the
  curve no longer ends on a one-second window that reads as zero.
- Map Intel's death-zone heatmap has data. Fights you lost (more army value
  lost than your opponent within the fight) are recorded where your units
  died, weighted by the net loss. The list was always empty before.

Use **Re-sync** (or **Recompute** on a game) to refresh games already uploaded.

## 0.17.1

### Fixed - replays stuck in background sync

- A recorded replay whose playback could not be split into segments no longer
  stops its game from syncing. The game analysis uploads, and any playback
  already stored for it is kept. Previously the replay was neither uploaded
  nor skipped, and the import card stayed at "N replay files remain".
- Two long recordings uploading at the same time no longer block each other.
  Recordings publish one at a time, and a busy server is waited out on the
  same segment instead of restarting from the first one.
- A recording the server refuses, or that fails five times in a row, no
  longer re-uploads its game forever. The game completes without it.
- Every replay now ends with a visible outcome. An unexpected analysis error
  is reported as "analysis failed", and a replay file that stays empty is
  reported as "file unstable", each with its file name. Use **Re-sync** to
  retry them after updating.
- After a restart, the agent re-attaches to an unfinished import even when
  only a few files remain, so the website card finishes instead of showing
  those files as remaining indefinitely.

## 0.17.0

### Fixed - long replay upload capacity

- Upload complete engine playback as hash-verified, bounded segments rather
  than one oversized game document. Long recordings keep their observed
  movements, attacks, effects and creep; interrupted uploads can retry safely.
- Keep normal analytics small and mark a recording uploaded only after the
  server verifies every segment. Reuse compatible local recordings.
- Preserve compact JSON transport, byte-accurate request limits and explicit
  capacity failures instead of repeatedly retrying oversized payloads.

### Added - private local bot integration

- Bundle the optional bot runtime source and an authenticated local-agent
  bridge for the hidden administrator Bot Lab. Local configuration is required;
  ordinary installs do not import ML packages or start a game.
- Launch only catalogued maps and immutable checkpoints. Persistent request
  identities prevent duplicate starts after disconnects. Replay capture and
  bot sessions coordinate access to the local game engine.
- Preserve eight starting workers, Protoss's 200 APM and camera restrictions,
  separate Terran/Zerg limits, and fog of war. These are development bots,
  without a validated ladder rating or bundled champion weights.

## 0.16.11

### Fixed - automatic map replay capture

- **Settings → Map replay → Automatically capture map replays** now records
  detailed movement, attacks, spells and creep as new and re-synced games are
  processed, before upload. No website visit or generation button is needed.
  The setting remains off by default and existing selections are preserved.
- For games already synced, use **Re-sync** once with automatic capture on.
  Compatible saved recordings are reused. Only one capture runs at a time;
  turning automatic capture off stops its active recording. If recording
  fails, ordinary analysis still syncs and the agent reports the failure.
- The website's **Generate accurate playback** button requests one recording
  even when automatic capture is off, without changing the automatic setting.
  Keep the desktop agent open on the computer holding the original replay.
- The agent and website explain automatic versus on-demand recording. New
  recordings run StarCraft II in the background and can use substantial CPU
  for several minutes per replay. Viewing saved playback does not start capture.

## 0.16.10

### Fixed - unit composition through morphs

- Replay analysis preserves each unit's form at the time of the sample.
  Roaches that later become Ravagers, for example, remain Roaches in earlier
  army samples instead of being labeled as Ravagers for the entire game.
- In-progress morph cocoons and explicitly identified hallucinations are
  excluded from completed-unit samples. Burrowing, other mode changes, and
  completion events retain one unit identity without duplicate counts.
- Warp-in completion events resolve the unit's historical form rather than
  its form at the end of the replay.

### Updating existing analysis

- Install agent **0.16.10** and select the ordinary **Recompute** action for
  affected games, or perform a full **Re-sync** to refresh older history.
  The paired computer needs the original replay files. Existing saved unit
  timelines are not corrected by the installer alone.
- The companion website's **Army composition** view shows sampled peak-alive
  averages, typical ranges, unit frequency, and sample games on mobile and
  desktop. These counts describe units observed alive; they are not lifetime
  production totals. The web/API changes deploy separately from the installer.
- This parser correction does not require accurate replay capture or a new
  StarCraft recording. The existing accurate-capture opt-in remains unchanged.

## 0.16.9

### Changed - accurate capture is optional

- Accurate replay capture is **off by default**, including upgrades from
  earlier agents. Enable **Settings → Map replay → Accurate replay capture
  (uses more CPU)** only when you want to record detailed movement, attacks,
  spells and creep. Enabling requires acknowledgement that new recordings
  run StarCraft II in the background and can use substantial CPU for several
  minutes. Nothing is recorded automatically when you enable the setting.
- The agent displays an enabled-state notice and announces when a new capture
  starts. Turning the setting off stops an active capture and prevents new
  engine launches. Complete cached recordings can still be reused while off.
- The website's ordinary **Recompute** action updates analysis without
  recording. **Generate accurate playback** is a separate explicit action,
  with the CPU cost explained above the map. Reading a recorded replay does
  not start StarCraft II.
- The accurate-capture API uses a new event that older agents do not handle,
  preventing pre-opt-in agents from starting an engine recording. Those
  agents can continue normal syncing and analysis; accurate capture requires
  0.16.9 or later. Existing recorded playback remains available.
- A normal resync preserves an existing complete recording when another
  computer only uploads sparse tracker playback. Other analysis still updates.

## 0.16.8

### Fixed - background recording windows

- StarCraft recording starts off-screen without activation. The agent keeps
  its owned capture windows out of view while the engine records the game.
  The user's existing StarCraft process and window are not controlled.
- The recorder's process tree is owned by the agent and stops when capture
  finishes or the agent exits, including crashes. Progress and diagnostics
  remain available in SC2 Tools.

### Fixed - recorded paths in large replays

- Recompute reuses a complete local recording when its replay hash, player,
  format and observation channels match. Reanalysis and upload fixes no longer
  run StarCraft again for a game that has already been recorded. Incomplete,
  incompatible or lower-resolution recordings still trigger a new capture.
- Large recordings preserve the first position after cargo release, morph
  boundaries and movement discontinuities. Upload compression now adapts a
  declared position error instead of dropping arbitrary route points, which
  could place units far from their actual positions after recording.
- Recordings that cannot fit safely report an explicit error instead of
  silently publishing damaged movement tracks.
- The website follows observed fast units and moving structures without
  applying the sparse tracker movement limits.
- Unit recording passes no longer request and decode unused minimap images
  or score data. Global creep retains its dedicated observation pass.

### Migration note

- Install agent **0.16.8** and select **Recompute** for affected recordings.
  The connected desktop agent reuses its saved recording or captures the replay;
  users do not need to open it manually. Existing recordings remain available
  online while regeneration runs.

## 0.16.7

### Fixed - Macro Breakdown recording controls

- The web viewer's **Recompute** action now generates recorded map playback
  through the connected desktop agent and refreshes macro analysis after the
  upload finishes. Previously it only reparsed the replay, so updating the
  agent and clicking Recompute could still leave limited position data.
- **Generate accurate playback** appears above the map on mobile and desktop,
  including games without existing playback. Both controls share progress and
  errors, and reopening Macro Breakdown resumes an active recording.

### Fixed - Windows engine launch

- The packaged agent launches StarCraft II without inheriting conflicting
  bundled DLL search paths. Engine capture failures preserve a diagnostic log
  and include its location in the reported error.

### Migration note

- Deploy the updated web viewer and install agent **0.16.7**. Keep StarCraft II
  and the original replay on the paired computer, then select **Recompute** in
  Macro Breakdown or **Generate accurate playback** above the map. A normal
  Re-sync still reparses replays without generating engine recordings.

## 0.16.6

### Added - recorded map replay and attack animations

- The map replay's **Generate accurate playback** action records the original
  replay through the installed StarCraft II engine. It captures sampled unit
  paths, morphs, transport presence, global creep, supported spell effects, and
  weapon activity for both players.
- The desktop agent bundles the required SC2 protocol dependencies, records in
  the background, reports capture/upload progress, and preserves normal replay
  playback while the recording is being generated.
- The updated web viewer uses recorded weapon activity and observed targets
  for attack timing and aiming, with 37 native attack animations and weapon
  cues for models without an authored attack sequence.

### Fixed - movement and unit lifecycle fidelity

- Command destinations no longer masquerade as unit positions. Tracker playback
  uses recorded anchors without inventing worker mining routes or movement.
- Morphs, loaded units, spent workers, and recorded deaths no longer create
  duplicate units or leave ghost units on the map. Spell and creep rendering
  retain the timing and coverage supplied by the engine recording.

### Migration note

- Deploy the updated API and web viewer before distributing this agent. Keep
  StarCraft II and the original replay on the paired computer, update the
  agent, then select **Generate accurate playback** for each existing replay.
  A normal Re-sync alone does not generate engine recordings. Older tracker
  data remains usable; recorded positions interpolate between engine samples.

## 0.16.5

### Added - exact group membership and camera bookmarks

- Version 3 replay signatures reconstruct unit and building assignments for all
  ten logical control groups (0–9), including when the same unit is shared across
  groups. Opening assignment/recall order and timing distinguish habits such as
  assigning the starting Nexus to both 3 and 0. Invalid selections stay unknown.
- Retains saves to all eight camera bookmark slots (0–7), setup order/timing,
  and global/per-slot rhythm of observed returns to saved positions. Camera
  returns do not establish which physical key or input caused the movement.
- Automatic selection/group transactions generated by control-group steals are
  excluded from player action counts and rhythm and applied only once during
  membership reconstruction.

### Migration note

- Deploy the v3-capable API before distributing this agent. Run a full Re-sync
  to enrich existing target and candidate games; old v1/v2 signatures remain
  readable but cannot supply missing membership or bookmark evidence.

## 0.16.4

### Added - detailed replay identity evidence

- Version 2 opponent signatures add control-group steals, first-use timing,
  phase usage, recall intervals, commands and abilities after recalls, queued
  and repeated commands, selection observations, and camera cadence. Events
  use canonical player ownership and real game seconds. The bounded summaries
  contain replay observations, never physical keystrokes or key bindings.
- Unsupported, corrupt, or overflowing evidence stays absent; valid independent
  evidence families can still upload. Existing v1 signatures remain readable.

### Migration note

- Deploy the updated API before distributing this agent, then perform one full
  Re-sync to replace older signatures for both barcodes and known opponents.
  Updating the server alone cannot recover event details absent from old rows.

## 0.16.3

### Fixed - precise PvZ Stargate transitions

- AlphaStar PvZ now requires Stargate into third Nexus into Robotics Facility,
  with the Robo started by 5:30 and before Twilight. Macro games without that
  Robo-first transition are separated by their first Twilight upgrade into
  Blink, Charge, or Resonating Glaives.
  Twilight may precede the third when that Nexus follows within four minutes,
  and a later support Robo no longer steals those labels.
- The replay token `AdeptPiercingAttack` remains stable internally but is now
  shown to players by its proper in-game name, Resonating Glaives.
- Ships bundled replay engine 1.6.2.

### Migration note

- Existing replay rows keep their stored classification. Re-sync or reprocess
  affected PvZ replays to apply the refined AlphaStar and macro labels.

## 0.16.2

### Fixed - hallucination-safe build classification

- Explicitly hallucinated units are now excluded from replay extraction and
  build classification, so a Sentry's hallucinated Phoenix or other Stargate
  unit cannot change the player's detected build before a real Stargate exists.
- Ships bundled replay engine 1.6.1.

### Migration note

- Existing replay rows parsed by an older agent are unchanged. Re-sync or
  otherwise reprocess affected replays to replace classifications influenced by
  hallucinated units.

## 0.16.1

### Added - private barcode identity leads

- New replay uploads include a compact, versioned behavior signature for each
  opponent: the first ten minutes of control-group set, add, recall,
  double-tap, and transition habits, plus a bounded sequence of build-order
  milestones. Timing uses real game seconds and short games report their true
  observation window, so fast games are not scored as if ten minutes of input
  had been observed.
- Until a barcode has a readable SC2Pulse reveal, its opponent profile can now
  compare that evidence with same-race opponents in
  the signed-in user's own replay history and show up to five identity leads.
  Every lead includes an honest likelihood estimate, an independent pattern
  match score, sample strength, and separate control-group, build-order,
  matchup, and timing evidence instead of presenting a guess as a confirmed
  identity.
- The result reserves explicit probability for "another or unknown player",
  handles sparse evidence with lower confidence, and keeps a slow SC2Pulse
  lookup off the profile's critical path. The matcher is owner-scoped,
  responses are private and non-cacheable, and behavior signatures never
  enter public replay projections.

### Fixed - release packaging integrity

- Clean installer builds now stop immediately if any dependency-install step
  fails. A later successful PyInstaller install can no longer mask a failed
  agent-requirements install and produce an incomplete Windows bundle.

### Migration note

- Behavior evidence begins with replays parsed by agent 0.16.1. Existing
  replay rows remain valid and are ignored safely until they are reprocessed;
  candidate quality grows as both unresolved and known opponents accumulate
  signatures from this version.

## 0.16.0

### Added - proxy-aware custom builds

- Replay extraction now reuses the production proxy geometry to identify the
  exact building and timing of each proxy, and carries that evidence into
  replay-created custom builds.
- A custom-build building rule can explicitly require a proxied structure.
  Preview matching, durable cloud reclassification, and the bundled replay
  classifier all enforce the same optional requirement, while existing rules
  remain unchanged.

### Fixed - reliable stream alerts and scene-switch control

- TikTok follows and public YouTube subscriptions now use a trusted cloud
  receipt timestamp when an alert Browser Source joins or reconnects late, so
  the centered hero alert and its saved Marine, Zealot, or other 3D visual are
  not discarded while the event still appears in the chat timeline.
- Turning off automatic OBS scene changes now hot-applies immediately,
  atomically clears queued and debounced work, and closes the startup race
  that could let a controller keep switching after it was disabled.
- Ships bundled replay engine 1.6.0.

## 0.15.23

### Fixed - perspective-safe custom build classification

- Cached custom definitions now honor their saved `you` or `opponent`
  perspective, so an opponent opener can never replace the user's own build
  label, including in mirror matchups where both players share a race.
- Opponent custom definitions now validate `vs_race` against the user's race,
  while older definitions without an explicit perspective remain user-side for
  backwards compatibility.
- Ships bundled replay engine 1.5.9.

## 0.15.22

### Fixed - connected OBS B-roll and complete alert placement

- Horizontal and vertical Starting Soon / BRB players remain separate video
  renderers but follow one deterministic playlist clock, including shuffle,
  skips, reconnects, and clip handoffs.
- OBS now assigns one explicit B-roll audio owner and keeps every other canvas
  silent, preventing doubled or out-of-phase sound from long-lived Browser
  Sources.
- Existing generated scenes gain correctly sized chat-alert sources, while
  Live and vertical layouts reuse one audio owner without shrinking visual
  copies or duplicating chat TTS, dings, or alert sounds.
- Startup repairs stale manual-cover URLs, browser roles, ordering, and source
  references independently, so one unavailable OBS scene cannot prevent the
  remaining repairs from completing on the next connection.

## 0.15.21

### Fixed - Windows installer handoff after automatic updates

- The hidden Windows updater helper now uses a no-window child process instead
  of `DETACHED_PROCESS`, which could make PowerShell exit before it launched
  the verified installer.
- Automatic updates still wait for orderly replay-upload shutdown and keep the
  installer hidden, but now reliably install and relaunch the new agent.

## 0.15.20

### Fixed - lossless server backpressure during concurrent re-syncs

- When the API safely defers a replay batch because another user's ingest is
  already using the server's bounded memory slot, the agent now yields after
  one response and requeues the complete batch after `Retry-After`.
- Capacity deferrals no longer look like failed or oversized payloads: they do
  not reduce adaptive batch size, advance the uploaded cursor, drop pending
  replay paths, or emit misleading upload-failure telemetry.

## 0.15.19

### Fixed — reliable Windows updates and replay discovery

- Automatic updates now serialize overlapping startup/manual checks, reuse an
  existing installer only after exact size and SHA-256 verification, and use
  unique staging files when another process is holding the normal temp path.
- The detached Windows launcher no longer relies on `cmd timeout` with
  redirected input. It waits for graceful agent shutdown, with a fallback
  timeout beyond the full bounded upload window, before invoking the silent
  installer so an update cannot cut off an in-flight replay upload.
- Cached replay discovery now detects a newly added `.SC2Replay` even when
  NTFS reports the same directory timestamp for rapid consecutive writes. The
  lightweight filename fingerprint keeps the large-library resync cache fast
  without waiting for its one-minute safety refresh.

## 0.15.18

### Changed â€” faster, crash-safe Full Re-sync

- Parsed replay analysis and private original-file archival now use separate,
  durable work lanes. Analysis can advance without waiting on each R2 upload;
  unfinished `.SC2Replay` backups survive an agent restart and resume through
  one bounded archive worker until storage acknowledges them.
- The archive lane shares the existing two-request network ceiling with game
  ingest, retains the 500-item ingest backpressure gate, adaptive batch
  reduction, retry/backoff behavior, and live-game priority. It does not trade
  reliability or server stability for raw concurrency.
- Historical parser callbacks coalesce briefly into fuller API batches, and a
  cached newest-first replay inventory refills parser slots without repeatedly
  walking and sorting a large OneDrive library. Pause, filter, resync, missed
  filesystem-event, and worker-failure paths invalidate or rebuild the cache
  safely.
- Full-history parsing defers slow SC2Pulse lookups while preserving toon
  identity for the bounded cloud backfill. Fresh games still resolve
  immediately, and historical game-time MMR is never replaced with today's
  rating.
- Existing private archives are skipped only after the server verifies the R2
  object and the agent confirms the returned size and SHA-256 match the local
  replay. Missing or stale objects automatically fall back to the normal
  idempotent repair/upload flow.
- Import progress no longer sends idle heartbeats or reports a quiet/rate-
  limited backlog as complete. It shows accepted and remaining files,
  recovers from a stalled state when work moves again, and remains cancellable.

## 0.15.17

### Fixed — replay-resume results are retroactively quarantined

- **Resume from Replay / Take Command** files now upload an explicit
  non-competitive marker instead of stopping at a local skip. Running **Full
  Re-sync** therefore repairs synthetic wins/losses that an older agent had
  already added to cloud history, while preserving the sessions for the
  optional resumed-session history view.
- Reconciliation includes any prior game IDs already associated with the same
  local replay file, so parser-era ID drift cannot strand a legacy false row.
- Deep parsing now fails closed rather than falling back to a level that omits
  StarCraft II's hijack event, and direct event recognition protects against
  sc2reader failing to promote its convenience flag. Ships bundled replay
  engine 1.5.8.
- Zerg opener detection now labels **3 Hatch Before Pool** only when the third
  Hatchery actually starts before the Spawning Pool. A normal Hatch/Pool build
  with a later third can be corrected with **Macro Breakdown → Recompute**.

## 0.15.16

### Added — private replay archive and one-time library re-sync

- Accepted games now archive their original `.SC2Replay` file directly to
  private cloud storage through a short-lived upload URL. Permanent storage
  credentials stay server-side, and the bulk replay transfer bypasses the
  SC2 Tools API (the API reads only the four-byte replay signature while
  validating completion).
- The desktop dashboard shows a one-time **Re-sync replay library** action
  when an existing account still needs its original replay files archived.
- Re-syncing is idempotent: originals already verified in cloud storage are
  skipped, while transient upload failures remain queued for retry.

## 0.15.15

### Fixed — replay format and ladder classification

- Replay uploads now distinguish observed 1v1, team, FFA, and other formats
  instead of treating every game with more than two players as a team game.
- Ranked/custom detection now reads sc2reader's real numeric flags and keeps
  missing metadata unknown instead of guessing.

## 0.15.14

### Added — exact replay timestamps for stream VOD links

- New replay uploads now include StarCraft II's exact UTC game-start time so
  Twitch and YouTube links can open at the beginning of the matching game.
- The existing replay `date` remains the game-end time for compatibility, and
  older uploads continue to work by deriving their start from game duration.
- Ships the bundled replay engine 1.5.7 timestamp metadata update.

## 0.15.13

### Fixed — resumed replays no longer become false match results

- Replays created by **Resume from Replay / Take Command** are now detected
  from StarCraft II's own replay marker and intentionally skipped. Their
  synthetic replay-branch result can no longer create duplicate wins/losses or
  pollute opponent records.
- Resume artifacts are reported as an intentional import skip, not a parse
  failure. Legacy resumed replay formats retain the marker even when their
  tracker stream requires sc2reader's compatibility fallback.

## 0.15.12

### Fixed — legacy generated scenes now repair automatically

- Existing `SC2 Tools — Between Games` and `SC2 Tools — In Game` scenes now
  receive their missing full-screen Stream Dock cover automatically when the
  enabled scene switcher connects to OBS. Auto-started and minimized agents no
  longer require a hidden **Test connection → Update my scenes** migration
  before Starting Soon or BRB can cover the camera and game capture.
- The migration remains non-destructive and idempotent: it derives the manual
  route from the generated scene's existing authenticated Browser Source,
  adds or reuses one shared cover, and changes no camera, capture, widget, or
  custom source.

## 0.15.11

### Fixed — Stream Dock cards overridden by automatic scene switching

- The scene builder now puts one shared, full-canvas manual override at the
  top of both generated layouts. It stays transparent during Go Live and
  displays Starting Soon or BRB above whichever scene the automatic switcher
  selects underneath.
- Existing generated scenes are detected during **Test connection** and can be
  upgraded with **Update my scenes**. The update adds or repositions only the
  shared cover, preserving the current layout and custom sources; a full
  replacement remains a separate, explicit option.

## 0.15.10

### Fixed — OBS auto scene switching not switching
Four defects in 0.15.9's scene switcher, each of which could read as
"it just doesn't switch":

- **Enabling the checkbox and saving without touching the dropdowns
  disabled the feature.** The Settings form writes all six phase rows,
  and every untouched row saves as "don't switch" — so the persisted
  map was six blanks, which the switcher obeyed by never switching
  anything. A map with no real value in it now means "unconfigured"
  and falls back to the default In Game / Between Games mapping (the
  behaviour the state file always documented for a missing map), both
  live on Save and at the next boot for already-poisoned installs. The
  Settings panel now shows that default mapping instead of a column of
  "don't switch", so what the form displays is what actually runs.
- **Scenes created by "Build my scenes…" were invisible to the
  switcher until a reconnect.** The builder runs on its own throwaway
  connection, and the long-running connection's scene-name cache is
  filled once, at connect — so the switcher refused every switch with
  ``obs_scene_missing`` for scenes that plainly existed. It now
  re-reads the scene list once before refusing, which makes the cache
  self-healing.
- **Enabling from Settings silently required an agent restart.** With
  the feature off at boot no switcher exists, and Save used to just
  log ``restart_required``. Save now builds and starts the switcher on
  the spot (when the Live Game Bridge is running).
- **Every auto-switch counted itself as a manual override.** OBS
  echoes ``CurrentProgramSceneChanged`` for our own switches on the
  event socket, which routinely beats the request's response — so the
  controller logged a bogus "manual hold" suppression per switch. The
  target is now recorded before the request is issued (and rolled back
  if it fails, so a failed switch is retried on the next tick).

Also: after a successful "Build my scenes…", the still-blank dropdown
rows are pointed at the scenes it just created, so the natural next
click — Save — produces a working setup instead of six blanks.

## 0.15.9

### Added — automatic OBS scene switching
- **What.** The agent can now switch OBS scenes by itself, driven by
  the Live Game Bridge phase it already tracks. Enable it in
  Settings → OBS scene switching, point each phase at a scene, and the
  stream cuts to your gameplay layout when a match loads and back to
  your downtime layout when you return to the menu.
- **One-click scene builder.** "Build my scenes…" creates a *Between
  Games* scene (big camera, full-height chat column, small game-capture
  inset so viewers can see you queueing, and the new SC2 backdrop) and
  an *In Game* scene (game full-screen, camera in the corner) from the
  sources you already have. Both reference the same webcam and game
  capture — a scene item is a reference, not a copy, so there is no
  extra capture cost. Your existing scenes are never modified: the
  builder only creates names prefixed ``SC2 Tools — ``, refuses to
  replace one without an explicit rebuild, and nothing is sent until
  you confirm a dialog showing which sources it will use.
- **Won't fight you.** Entering a match cuts immediately (before the
  map appears); leaving one waits out a 3 s debounce, so a dropped
  poll or an alt-tab can't yank your layout mid-game. ``match_ended``
  deliberately holds the gameplay scene so viewers see the score
  screen. Watching a replay doesn't trigger anything. Switching scenes
  by hand parks auto-switching until the next phase change.
- **Two-PC setups.** Host and port are configurable, so the agent on
  your gaming PC can drive OBS on a separate stream PC over the LAN.
- **Off by default**, and inert on every existing install. Requires
  obs-websocket (ships with OBS 28+). ``--no-obs`` disables it for one
  run without clearing your settings.
- **Notes.** New dependency ``obsws-python`` (imported lazily, so a
  source install without it degrades to "OBS features unavailable").
  The obs-websocket password is stored in ``agent.json`` next to the
  existing device token and redacted from crash reports — see
  ``docs/adr/0021-obs-credential-storage.md`` for why, and
  ``SC2TOOLS_OBS_PASSWORD`` to keep it in the environment instead.

## 0.15.8

### Changed — version re-cut, no code changes
- Identical to 0.15.7. That version's release tag was created against
  a commit that still declared 0.15.6 (its landing PR hadn't merged
  yet), so the installer workflow's tag-vs-package guard refused the
  build and the tag is burned. 0.15.8 is the shippable cut carrying
  the 0.15.6 chrono/MULE expected-count fix and the 0.15.7 creep
  tumor tracking (engine 1.5.6).

## 0.15.7

### Added — creep tumor tracking for Zerg (engine 1.5.6)
- **What.** The bundled engine now records every creep tumor the
  player starts: origin (Queen-cast vs self-spread, classified from
  the init-time unit type before the burrow morph renames both forms
  to ``CreepTumorBurrowed``), plant time, and whether it was killed.
  The macro breakdown's raw payload carries the aggregates
  (``creep_tumors_queen`` / ``_spread`` / ``_total`` / ``_lost``,
  ``first_tumor_sec``) for Zerg games.
- **Effect.** The web's Mechanics panel and macro breakdown show a
  creep summary next to inject efficiency: tumors planted with the
  queen/spread split, first-plant clock, and losses. Informational
  only — the macro score is unchanged. Applies at parse time; older
  breakdowns omit the fields (no fake zeros) until recomputed.

## 0.15.6

### Fixed — expected chrono/MULE counts credit starting energy
- **What.** The bundled engine computed expected chronos and MULEs as
  Nexus/Orbital alive-time divided by the energy-regen cooldown,
  ignoring that each Nexus and each Orbital Command finishes with 50
  energy banked — exactly one cast available on spawn. Expected now
  adds one free cast per Nexus (chrono) and per Orbital (MULE).
- **Effect.** Chrono/MULE efficiency can no longer read over 100% on
  normal play (e.g. "11 of ~8 expected (138%)"): a player spending
  each caster's starting energy was casting more than the regen-only
  estimate allowed for. Expected counts rise by the number of
  casters (~2-4 in a typical game), so the efficiency thresholds get
  slightly — and correctly — stricter. Applies on the next parse or
  macro-breakdown recompute; no re-sync needed.

## 0.15.5

### Added — unit deaths carry killer attribution (payload v4)
- **What.** The engine now records each tracked unit death's
  ``killer_pid`` from the tracker's death event, and the playback
  payload marks killer-less deaths with ``sd: true`` (spent death) —
  a Drone morphing into a structure, Templar merging into an Archon.
  Payloads produced without attribution stay v3 so consumers know
  the difference.
- **Effect.** The cloud replayer's units-lost ledger becomes exact:
  the ~1 phantom "lost drone" per Zerg structure (a real death event
  the tracker emits at every morph) is excluded by attribution
  instead of a time/place heuristic, matching the workers-killed
  numbers other replay sites report. Applies at parse time — re-sync
  older games to upgrade them; until then the web pairs deaths with
  building starts on the same tracker tick as a fallback.

## 0.15.4

### Fixed — map-replay worker counts stop reading 0
- **What.** The bundled replay engine's playback stats read the worker
  count from ``food_workers`` on the raw sc2reader
  ``PlayerStatsEvent`` — that name is only this project's downstream
  JSON alias; the raw event calls it ``workers_active_count`` — so
  every stats row uploaded ``workers: 0`` and the cloud replayer's HUD
  showed "0 workers" for both players all game.
- **Effect.** Playback stats now carry the real per-sample worker
  count. Applies at parse time — re-sync older games (Settings → Full
  resync) to repopulate their stats; until then the web replayer
  falls back to counting the live worker units in the payload, so the
  HUD reads correctly either way.

## 0.15.3

### Fixed — playback timeline runs on real seconds
- **What.** The playback payload's ``gameLength`` came from
  sc2reader's ``game_length`` (Blizzard "game time", frames/16) and
  the per-side stats rows from ``e.second`` (same game-time base),
  while every unit/building/battle timestamp used real seconds — so
  the viewer's timeline ran ~40% long on Faster (a 16:04 game
  scrubbed to 22:29) and the HUD stats lagged the units.
- **Effect.** Timeline length and stats now share the events'
  real-second timebase; the scrubber's total matches the actual game.

### Added — buildings carry lift/land moves and death times (payload v3)
- **What.** Buildings in the playback payload are now tracker-derived
  lifecycles: exact born time, lift-off LANDING points captured from
  Land commands against the live selection (rally clicks never
  qualify), morph renames (Command Center → Orbital), and the
  game-second a structure died.
- **Effect.** A floated Command Center shows up at the expansion it
  actually landed on — and the workers there mine again instead of
  floating — while destroyed buildings disappear at the recorded
  moment. Applies at parse time; re-sync older games to pick it up.

## 0.15.2

### Added — map-playback carries the map's resource nodes (payload v2)
- **What.** The playback payload now includes every neutral resource
  node the replay records: mineral patches (regular + gold), vespene
  geysers, destructible rocks, and Xel'Naga towers, each with its
  exact position and — for patches that mine out and rocks that get
  broken — the game-second it left play.
- **Effect.** The cloud replayer draws real mineral lines, geysers,
  rocks, and towers on the map, snaps mining workers to their actual
  patches, and builds its fog-of-war reveals around true base
  geometry. Applies at parse time — games synced by older versions
  show the arc-based worker presentation until re-synced (Settings →
  Full resync).

## 0.15.1

### Fixed — map-playback unit tracks pinned to real positions
- **What.** The bundled replay engine's track extractor dropped every
  `UnitPositionsEvent` snapshot (rows carry the tracker unit INDEX,
  not the full unit id it keyed records by) and divided coordinates
  by 4 — a misreading of sc2reader's pre-2014 "4 point resolution"
  note (those are rounded, not scaled, and sc2reader rescales them on
  load). It also ignored the exact death coordinates every
  `UnitDiedEvent` carries.
- **Effect.** Playback tracks now anchor to the game's true position
  data: the 15-second combat snapshots resolve through a
  unit-index map (mirroring sc2reader's own engine), coordinates stay
  at full scale, and each unit's final waypoint is where it actually
  died. Armies stop drifting between spawn and command clicks and pin
  to the fights. Applies at parse time — replays synced by older
  versions keep their old tracks until re-synced (Settings → Full
  resync).

## 0.15.0

### Added — map-playback upload for the cloud replayer
- **What.** Each replay upload now includes a compact playback payload:
  per-unit movement tracks (downsampled waypoints in world
  coordinates), building placements, battle markers, spawn locations,
  playable map bounds, and per-side army/worker/supply series —
  extracted by the bundled replay engine's `map_playback_data` module
  via a new package-aware loader that pins the engine's copy (its
  package-relative imports were unreachable through the single-file
  loader) and calls it with the documented two-argument signature.
- **Effect.** Games synced with 0.15.0 gain a vespene.gg-style map
  replay on sc2tools.com (game page and macro-breakdown drilldown):
  scrubbable playback of unit movements, buildings, and battles on the
  real map. Caps bound the payload (500 units/side, 240 waypoints/unit
  at ≥2 s spacing, 400 buildings/side, 10 s stats cadence) so a
  worst-case hour-long game stays around a megabyte. Older uploads are
  unaffected and show a re-sync hint instead of a replay. Best-effort:
  any extraction failure skips the payload without blocking the
  upload.

## 0.14.3

### Changed — 8-worker Zerg pool labels
- **What.** The bundled replay engine still called the earliest Zerg pool
  openers `12 Pool`, including the ZvP rush and ZvZ speedling/baneling
  variants, after the starting economy moved to eight workers.
- **Effect.** New and reprocessed replays now use `8 Pool` consistently in
  detector output, matchup labels, build catalogs, and overlay samples.
  Existing uploaded games keep their stored `12 Pool` label until they are
  re-synced or reclassified with agent 0.14.3.

## 0.14.2

### Changed — StarCraft II 5.0.16b replay timings
- **What.** The bundled replay engine still reconstructed Warp Gate morphs and
  several unit starts with pre-hotfix durations after StarCraft II 5.0.16b.
- **Effect.** Replay timelines now use the four-second Gateway-to-Warp Gate
  morph plus the current Adept, High Templar, Dark Templar, and Reaper build
  times. This keeps uploaded build-order timing aligned with the live patch.

## 0.14.1

### Fixed — replay MMR and selected ladder race reach history charts
- **What.** Pinned sc2reader 1.8 stores each player's game-time rating in
  `init_data.scaled_rating`, while the replay adapters only inspected
  top-level attributes. Replays were therefore marked MMR-unavailable.
  Random games also exposed only the concrete spawned race to the cloud.
- **Effect.** Both replay adapters read the native nested rating with schema
  bounds, and uploads preserve the selected ladder race separately from the
  spawned race. A re-sync can now rebuild verified per-account, per-race MMR
  progression and matchup deltas.

## 0.14.0

### Added — reload-safe Ghost matchup races
- **What.** Live-game envelopes exposed the opponent race but omitted the
  streamer's own race. A Random selection could also be replaced by the
  concrete race SC2 reveals later, so a reloaded Ghost Build Coach could
  select the wrong 3×3 matchup.
- **Effect.** The agent now derives both players from one deterministic 1v1
  identity decision, emits `user.race`, and latches an explicit Random
  selection for either side until the `gameKey` changes. Missing and `?`
  values remain unknown and can resolve normally on a later poll. Known
  SC2 abbreviations (`Prot`, `Terr`, `Rand`) and leading clan tags are
  normalized without fuzzy player-name matching.

## 0.13.9

### Fixed — newly finished games upload promptly during history sync
- **What.** Fresh replay parses and uploads shared the same unbounded
  work lanes as historical re-syncs. A just-finished game could sit
  behind thousands of old files for 15 minutes or more, while each
  periodic folder sweep queued the same replay again before the first
  upload was acknowledged.
- **Effect.** Live replays now use dedicated priority lanes with bounded
  history parse-ahead. Queue reservations remain active through upload
  and retry, duplicate game IDs resolve as one job, and retries use a
  retained lane that cannot be dropped when the main queue is full.
  The dashboard's Queued count now reports real pending work instead of
  remaining stuck at zero.

### Fixed — concurrent uploads cannot roll current MMR backward
- **What.** Two upload workers could finish out of order, allowing an
  older replay/profile snapshot to overwrite the newer current-MMR
  value used by session widgets.
- **Effect.** MMR snapshots carry their capture time through ingestion,
  and the cloud applies them monotonically so stale work cannot replace
  a newer rating.

## 0.13.8

### Fixed — one agent owns uploads and live-game widget events
- **What.** A manual launch could race the Windows autostart entry and
  leave two complete agents running. Each spawned its own replay-parser
  pool, uploaded the same backlog, and generated a different live
  `gameKey` for the same SC2 match. The overlay therefore treated one
  match as multiple starts and repeatedly fired Build Randomizer and
  Scouting Tells.
- **Effect.** The agent now takes a crash-safe, state-directory-scoped
  Windows mutex before configuring logs or starting any service. A
  second launch exits cleanly; development instances using separate
  state directories remain independent.

### Fixed — transient SC2 API misses do not restart live widgets
- **What.** One brief failure from SC2's localhost `/ui` or `/game`
  endpoint emitted `idle`/`menu`, unmounted start-of-game widgets, and
  let the recovery poll mount them again. Missing `/game` data on a
  definite score/menu screen also retained the previous match key.
- **Effect.** Active matches survive two transient poll misses without
  changing phase or identity. Definite menu, score, replay, and ended
  transitions atomically retire the old key so the next real match gets
  exactly one fresh start.

### Fixed — MMR history keeps game-time ratings instead of today's rating
- **What.** When a replay did not expose its at-game MMR, the cloud
  ingest route filled the gap from SC2Pulse's current regional rating.
  A history resync therefore stamped the same current value onto months
  of old games, producing flat 5,400/5,220 progression lines.
- **Effect.** Every upload now identifies its own-MMR provenance as
  either `replay` or `unavailable`. The API no longer invents a
  historical value from current SC2Pulse data, and a 0.13.8 resync
  clears legacy synthetic values on replays whose real game-time MMR
  is unavailable. Real replay ratings remain untouched. Current MMR
  still reaches the session overlay through its separate live/profile
  fallback.

## 0.13.7

### Fixed — import progress stops counting upload-retry noise as errors
- **What.** During a large history import the progress card counted a
  file as "couldn't be imported" every time a whole batch hit a
  *transient* upload error (read timeout, 5xx, connection reset) — even
  though the agent re-enqueues and retries those files. The same replay
  then also counted as completed once the retry landed, so one file
  could tally as both an error and a success, and read-timeout noise
  surfaced as "N files couldn't be imported".
- **Effect.** The import controller now counts only TERMINAL outcomes.
  The two final cases — a server-side per-game rejection (a real error)
  and a sync-window filter drop — carry a `TerminalUploadError` marker;
  transient batch failures (bare exceptions that get retried) no longer
  touch the tally. A replay counts exactly once, when it actually
  finishes. (Distinct from the 0.13.6 count-guard: that stopped the
  total seesawing after a restart; this stops retry noise inflating it.)

### Fixed — replays outside the sync window count as skips, not failures
- **What.** When the user narrowed their date-range filter mid-import,
  already-queued replays that fell outside the new window were dropped
  and counted as `rejected_by_server` errors — borrowing the misleading
  "the server rejected the upload" copy for files the user had
  intentionally excluded.
- **Effect.** A filter drop now counts as a benign completion under its
  own `filtered` bucket (same treatment as a vs-AI skip), so it no
  longer inflates the error tally or shows a rejection message.

### Fixed — import "time left" no longer reads hundreds of hours
- **What.** The dashboard card divided games-processed by
  elapsed-since-job-start. When the agent restarted mid-import the
  in-memory processed count reset toward zero while the job's start time
  stayed put, so a tiny numerator over a huge elapsed span produced
  absurd estimates (~339h observed).
- **Effect.** The web card derives the ETA from a rolling
  recent-throughput rate (the last ~minute of reports) and drops its
  window when the counter resets — immune to the restart the 0.13.6
  count-guard already addressed for the numbers themselves.

## 0.13.6

### Fixed — backfill progress counter no longer seesaws after a restart
- **What.** When the agent restarted mid-backfill (exactly what the
  0.13.5 auto-update did to every installed agent), it re-registered
  with the cloud, was handed back its still-running import job, and
  began re-reporting absolute counters from near zero — so the
  dashboard's "games uploaded" number ran backwards, then forwards
  again as the new run caught up.
- **Effect.** `agentStart` now returns the running job's prior
  progress, and `ImportController` seeds its counters from it (and
  sets the job total to prior-processed + what's still on disk) so the
  reported numbers continue the count instead of restarting it. Paired
  server-side with a monotonic (`$max`) counter guard, so even a stale
  or concurrent reporter can't drag the number down.

## 0.13.5

### Fixed — chrono counter self-calibrates across SC2 data patches
- **What.** The Mechanics card read "0 / N chronos · 0%" on new-patch
  Protoss games. The extractor classifies macro casts by numeric
  ability link with a hardcoded per-build table (722 pre-5.0.14, 723
  after), and every time Blizzard shifts the ability table the chrono
  link moves and the counter silently zeroes until a new cutoff is
  hand-derived from a fresh replay — this had already happened once
  (the 722→723 saga) and was happening again.
- **Effect.** The bundled replay-engine (1.5.1) now self-calibrates
  instead of trusting the table blindly: when a Protoss game counts
  zero chronos (or the table's chrono link is out-cast 3:1 by a better
  candidate — a shifted neighbor like mass recall inheriting chrono's
  old slot), it finds the real link structurally. Chrono boost is the
  only Protoss ability repeatedly cast on the player's OWN buildings;
  Battery Overcharge, the sole other own-building-targeted cast, can
  only hit a Shield Battery, which chrono never can — so the
  distinction is exact. Verified against the build-96883 reference
  replay: with the table deliberately mis-pointed, the engine recovers
  the identical 6 casts and per-building target breakdown. Future
  ability-table shifts no longer need a code change.

### Fixed — uploads now carry the opponent's league (Ladder Meta Radar unblocked)
- **What.** The upload payload has always had a slot for
  `opponent.leagueId`, and `replay_pipeline` has always tried to fill
  it from `opp.league_id` — but the bundled parser's `PlayerInfo`
  never had a `league_id` field, so the `getattr` silently returned
  `None` for every replay ever synced. No upload from any agent
  version has ever carried a league.
- **Effect.** The cloud bands its two corpus-wide aggregations — the
  public Ladder Meta Radar (`/meta`, "which openers actually win") and
  the league-percentile benchmarks — on `opponent.leagueId`. With the
  field missing corpus-wide, every (league, matchup) bucket sat at
  zero games, below the k-anonymity serve floor, and the /meta page
  showed "Not enough games yet" no matter how many replays users
  synced. The parser (replay-engine 1.5.1) now reads sc2reader's
  `highest_league` from the replay's initData (1=Bronze..7=Grandmaster,
  0/8 = unranked) and normalizes it onto the ladder enum the cloud and
  SC2Pulse use (0=Bronze..6=Grandmaster). The pipeline stamps it for
  ladder games only — matchmaking is what makes the opponent's league
  a valid proxy for the game's bracket; custom lobbies don't get one.
  Re-syncing existing replays backfills the field (game upserts
  overwrite slim rows), after which the next nightly recompute
  populates the radar.

## 0.13.4

### Changed — desktop window & tray polish (every control audited)
- **What.** A full pass over the agent's window and tray: several
  controls were broken or silent. The window was UNREACHABLE after a
  hide-to-tray close (no tray item brought it back); Settings →
  Auto-detect crashed on a brand-new SC2 install (undefined variable
  on the no-Multiplayer-folders path); "Check for updates" froze the
  window during the HTTP round-trip and gave no feedback at all;
  double-clicking a recent upload only ever opened the FIRST watched
  folder; the Settings form clipped its bottom rows (and the Save
  button) off-screen at small window sizes; and the tray's "synced"
  tooltip reset to 0 every launch (the 0.13.0 stat fix never reached
  the tray). The updater's auto-update opt-out (added in this
  release) also had no UI — the only way to disable installs was
  hand-editing `agent.json`.
- **Effect.** The tray menu gains "Open agent window" as its default
  item (double-clicking the tray icon opens the window). Auto-detect
  falls back to the detected Accounts roots instead of crashing.
  "Check for updates" runs off-thread with live feedback on the
  status card — "Checking…", then "You're up to date — v0.13.4" or a
  branch-accurate update notice ("downloading — the agent will
  restart itself", "automatic install is turned off", installer
  failure). Settings gains an "Install agent updates automatically"
  checkbox that hot-applies (no restart). The Settings tab scrolls,
  reveal-in-Explorer probes every watched folder, the Recent tab
  explains itself when empty, "Copy code" confirms on the button,
  and the tray tooltip seeds its synced count from the same
  restart-proof source as the window's stat card.

### Changed — build classifier single-sourced (mirror tree collapsed)
- **What.** The bundled replay-engine carried two hand-synced copies of
  the build classifier: the canonical `core/strategy_detector_*` tree
  (agent deep-parse path) and a fork under `detectors/` (bulk-import
  path). The fork had drifted: it was missing the two
  `PvZ - Adept Glaives` labels, its `PvZ - 7 Gate Glaive/Immortal
  All-in` guard matched an upgrade-name spelling sc2reader never emits
  (dead rule), it never produced the `… - Game Too Short` bucket, and
  its opponent tree stopped at generic race labels instead of the
  matchup-specific ones.
- **Effect.** `detectors/` is now a thin re-export of the canonical
  tree, so every rule fix lands exactly once. Bulk-imported replays
  gain the missing labels, matchup-prefixed opponent strategies
  (`Zerg - …` → e.g. `ZvT - Ling Bane Bust`) and the Game-Too-Short
  bucket — an intentional relabel that aligns bulk imports with what
  live parses have produced all along. The bulk importer also now
  honours v3 (SPA-authored) custom builds like the live path does.

### Security — auto-updater hardening
- **What.** The updater installed any release the version feed offered:
  the download host was unrestricted, `minSupportedVersion` was parsed
  but never enforced, installs were unconditional, and the NSIS
  installer `taskkill /F`'d the running agent mid-parse.
- **Effect.** `install_release` now refuses download URLs outside a
  trusted-host allowlist (github.com / *.githubusercontent.com over
  https, plus the configured API host) — a compromised or spoofed feed
  can no longer point agents at an arbitrary executable. A new
  `auto_update_enabled` state flag (default on) turns the updater into
  notify-only when disabled, except when the running version is below
  the feed's `minSupportedVersion` compatibility floor, which now
  actually forces the update. After launching the installer the agent
  requests its own graceful shutdown during the installer's launch
  delay, so in-flight parses/uploads finish and the NSIS taskkill
  backstop is a no-op; silent (auto-update) installs relaunch the agent
  minimized instead of popping the main window mid-session.

### Fixed — "Synced" stat no longer inflated by updater bookkeeping
- **What.** The updater stored a `_release_seen_<channel>` marker inside
  `state.uploaded`, which `count_synced` counted as one synced replay
  per channel.
- **Effect.** Release bookkeeping moved to a dedicated `release_seen`
  state field; legacy markers are migrated out of `uploaded` at load
  time, and `count_synced` additionally ignores underscore-prefixed
  internal keys.

### Fixed — state save no longer races the watcher's markers
- **What.** Watcher threads write `filtered`/`skipped` markers into
  `state.uploaded` without the upload queue's lock, so `save_state`'s
  `asdict()` could hit `RuntimeError: dictionary changed size during
  iteration` under backfill load and fail a batch's state commit.
- **Effect.** `save_state` snapshots with the same bounded-retry
  pattern `count_synced` already used; a marker landing mid-copy is
  picked up by the next save.

### Fixed — main log can always rotate during heavy backfills
- **What.** Parse-pool workers appended to the parent's `agent.log`
  with long-lived handles; on Windows `RotatingFileHandler.doRollover`
  fails (`PermissionError`, silently swallowed by logging) while any
  handle is open, so during a big backfill the log never rotated and
  grew without bound.
- **Effect.** Each worker now writes a small self-rotating
  `agent-worker-<pid>.log` (2 MB × 2), keeping the parent's rotation
  single-process and reliable; stale worker logs from previous sessions
  are pruned at startup.

## 0.13.3

### Fixed — destroyed buildings now drop off the Macro Breakdown rosters
- **What.** The Macro Breakdown's Buildings roster showed the
  cumulative count of every structure ever built ("36 Pylons",
  "43 Spine Crawlers" late-game) with a "BUILD ORDER" badge, because
  uploads carried no per-structure death data. The bundled replay
  engine now records a lifetime (`born_time` / `died_time` / explicit
  `destroyed` result) for **both players'** structures — including
  buildings killed or cancelled while still under construction, e.g. a
  cannon sniped mid-warp-in or a spine killed while morphing — and the
  agent ships those records (`production_buildings`,
  `opp_production_buildings`, `bases`, `opp_bases`) on every
  `macroBreakdown` upload.
- **Effect.** Both Buildings rosters remove destroyed structures at
  the hovered timeline moment, exactly like the Units row; the
  "BUILD ORDER" badge disappears once death-aware data is stored.
  **Games uploaded by older agent builds keep their cumulative counts
  until re-parsed** — after updating, click Recompute on that game's
  Macro Breakdown panel, or run a full Resync from the agent app.
- **Why a dedicated release for this.** The fix itself merged in two
  earlier PRs (#502, #505), but both landed after the 0.13.2 installer
  was built and the agent version was never bumped — so no installer
  ever carried them, and Recompute couldn't help because it re-parses
  with the same outdated installed agent. 0.13.3 exists to actually
  deliver the pipeline. (The cloud API now also reads the GitHub
  Releases feed directly, so future tag pushes reach installed agents
  without a separate publish step.)

## 0.13.2

### Fixed — PvZ 2 Stargate Void Ray no longer mislabeled "Stargate into Robo" on a late support Robo
- **What.** The bundled replay-engine classifier
  (`core/strategy_detector_pvz.py`, frozen into the agent build) tagged
  a real 2-Stargate Void Ray opener (Stargate-first, 2 bases, 4+ Void
  Rays by 10:00) as `PvZ - Stargate into Robo` whenever it added a
  support Robotics Facility (Observer / Immortal) before 10:00. The
  Void Ray rule rejected ANY Robo before 10:00, so the build failed it
  and the next rule -- Stargate into Robo, which fires on "Robo present
  + one Stargate unit" -- grabbed it instead.
- **Effect.** The Void Ray rule's Robo guard now rejects only an EARLY
  Robo (before 6:00). A later support Robo behind a 4+ Void Ray
  commitment keeps the `PvZ - 2 Stargate Void Ray` label; genuine
  Stargate-into-Robo builds (an early Robo, or fewer than 4 Void Rays)
  are unchanged, as are the Phoenix rules (they keep the full 10:00
  window). Fixed in both the canonical detector and the
  `detectors/user.py` mirror, with a regression test covering both
  entry points. The agent computes this label locally before upload,
  so the corrected label ships only with this build and installed
  agents auto-update; previously-uploaded games keep their old label
  until the updated agent re-parses them.

## 0.13.1

### Fixed — PvZ Glaives-first Stargate openers no longer mislabeled "Stargate into Robo"
- **What.** The bundled replay-engine classifier
  (`core/strategy_detector_pvz.py`, frozen into the agent build) tagged
  a Stargate-first PvZ build that researched Resonating Glaives as the
  FIRST Twilight upgrade and only later added a Robotics Facility
  (Observer / Immortal support behind a Glaive Adept timing) as
  `PvZ - Stargate into Robo`. That rule fired on "Robo present + one
  Stargate unit" and ran BEFORE `PvZ - Stargate into Glaives`, so a
  build whose Robo came after the Twilight got pulled onto the Robo
  label even though Glaives was the defining tech choice.
- **Effect.** The `Stargate into Robo` rule now carries the same
  `not glaive_first_off_twilight` guard its sibling Stargate rules
  (2/3 SG Phoenix, 2 SG Void Ray) already had, so Glaives-first builds
  fall through to `PvZ - Stargate into Glaives` while genuine
  Stargate-into-Robo builds (no Glaives-first signal) are unchanged.
  Fixed in both the canonical detector and the `detectors/user.py`
  mirror, with a regression test covering both entry points. The agent
  computes this label locally before upload, so the corrected label
  ships only once this build is released and installed agents
  auto-update; previously-uploaded games keep their old label until the
  updated agent re-parses them.

## 0.13.0

### Fixed — dashboard "Synced" stat now shows the real total
- **What.** The stat card counted uploads with a session-local
  `+= 1` counter: it reset to 0 on every launch and double-counted
  re-uploads after a mid-session Re-sync. It now reads the dated
  entries in `state.uploaded` via `state.count_synced()` (sentinel
  markers — `filtered` / `rejected` / `skipped[:reason]` — are
  excluded), seeded at boot and re-queried on every repaint.
- **Effect.** The number survives restarts, matches what actually
  reached the cloud, and drops back honestly when a Re-sync wipes the
  cursor.

### Fixed — import job cards no longer heartbeat forever
- **What.** `total` is a point-in-time estimate from
  `count_pending()`; settle-failures, backpressure drops, and a
  wedged upload worker never invoke a counted callback, so
  `processed >= total` could NEVER become true and the reporter
  posted `import:progress` every 10 s until the agent was restarted —
  the web app refreshed continuously even with nothing left to sync
  (observed 2026-06-10/11: job `total=12661` outlived its session).
- **Effect.** After 10 minutes with zero counter movement the
  reporter re-checks the disk and closes the job card — as
  `import_complete` when nothing is pending, otherwise as
  `import_stalled_card_closed` (logged with a WARNING). Background
  sync itself is unaffected; only the narration stops.

### Added — full ZvP and TvP build coverage (engine)
- **What.** The bundled engine's per-matchup trees now cover ZvP with
  10 builds (12 Pool Rush, Ling Bane Bust, Roach/Ravager All-in,
  Nydus, Hydra Timing, Lurker Contain, Ling Bane Muta, Muta Harass,
  Speedling Flood, Hatch First Macro) and TvP with 11 (proxy rax /
  Marauder, Cyclone, 1-1-1 Banshee, 3 Rax, BC Rush, Tank/Thor Mech,
  Widow Mine Drop, 2-1-1 Reaper Expand, 2 Base Tank Push, Fast 3 CC
  Bio) — parity with the other four matchups. Thresholds are cloned
  from the proven sibling-matchup rules.
- **What, part 2.** The legacy `detectors/` stack (bulk-import CLI,
  macro/apm CLIs, local SPA) no longer returns
  `Unclassified - Zerg/Terran`: it delegates to the same shared
  classifier the agent and opponent detector use, so the last
  "Stub - TODO Stage 8" placeholders are gone.
- **Effect.** Zerg and Terran players get precise matchup labels in
  every matchup from every parse path. The Builds page offers a
  one-click "Reclassify my games" for stored games still carrying the
  old sentinel. `scripts/benchmark_builds_cli.py` (new) measures
  specific-label share per matchup against a real replay folder.

## 0.12.0

### Added — bulk imports are finally visible (and web-triggerable)
- **What.** The agent now listens to the cloud's `import:*` socket
  events (`scan`, `start`, `cancel`, `pick_folder`) and reports live
  progress to `/v1/import/progress` while a job runs. The cloud has
  emitted these events since the SaaS cutover; until now the agent
  never subscribed, so the web app's "Start full import" created a job
  that sat **running forever** with no progress.
- **Effect.** Starting an import from the dashboard or Settings now
  drives the agent for real: the web shows "980 / 4,200 replays ·
  ~6 min left" with a live bar, per-file failure reasons, and a Cancel
  button. (`ImportController` in `import_controller.py` — a thin
  reporting layer over the existing watcher/uploader, not a second
  parse pipeline.)

### Added — the first-run history backfill announces itself
- **What.** When the startup sweep finds 25+ un-uploaded replays (first
  run, or a long offline stretch), the agent registers the backlog as a
  visible job via `POST /v1/import/agent-start` before working through
  it.
- **Effect.** A new user who installs + pairs sees their entire ladder
  history streaming into the dashboard with a progress card — the work
  always happened; now it's visible.

### Added — per-file skip reasons
- **What.** `parse_replay_for_cloud_ex` distinguishes WHY a replay was
  unusable (`ai_game`, `player_unresolved`, `no_result`,
  `parse_failed`), the watcher persists the code
  (`state.uploaded = "skipped:<reason>"`, prefix-compatible with old
  entries), and import progress carries a breakdown + capped samples.
- **Effect.** The web's import card can say "3 files: couldn't tell
  which player is you — set your BattleTag in Settings" instead of a
  bare failure count. vs-AI replays count as skipped, not failed.

## 0.11.0

### Changed — parsing now resolves entirely from `apps/replay-engine`
- **What.** The replay-parsing engine moved from the legacy repo-root
  `SC2Replay-Analyzer/` folder to `apps/replay-engine/`, and the agent's
  parse closure (`core.sc2_replay_parser`, `core.pulse_resolver`,
  `core.event_extractor`, the build-definition and strategy-detector
  modules) is now sourced from that single engine. The retired
  `reveal-sc2-opponent-main/` local product the agent used to fall back to
  has been deleted; the agent no longer probes it.
- **Effect.** No change to which games parse or upload. The bundled `.exe`
  ships `apps/replay-engine/` (see `packaging/sc2tools_agent.spec`).

### Added — your own build now classifies in every matchup
- **What.** The user-side and opponent-side build detectors now share one
  perspective-agnostic race classifier built from the same
  `build_definitions` catalog. Previously only Protoss user builds were
  classified; a user who played Terran or Zerg got `Unclassified - <race>`.
- **Effect.** Your own Terran/Zerg builds now get real labels (e.g. a fast
  three-Command-Center Terran uploads as `Terran - Fast 3 CC` instead of
  `Unclassified - Terran`), matching how the opponent's build is labelled.
  Protoss keeps its richer matchup-specific labels. Re-ingest (Resync) to
  re-label previously analysed games.

### Added — detailed per-matchup build orders for Terran & Zerg
- **What.** New matchup-specific detectors (`core.strategy_detector_matchups`)
  add ~10 recognizable pro build orders each for TvT, TvZ, ZvT and ZvZ
  (plus the proxy-reaper all-in for TvP and a ling/bane/muta for ZvP),
  mirroring the detailed Protoss matchup trees — e.g. `TvZ - 3 CC Bio`,
  `TvT - Tank/Thor Mech`, `ZvT - 3 Hatch Ling Bane Muta`,
  `ZvZ - Mutalisk vs Mutalisk`, and a `Proxy 4 Rax Reaper` shared by all
  three Terran matchups. They run for BOTH the player's and the opponent's
  events, so a build classifies the same way whoever executed it.
- **Effect.** Both your own and your opponent's Terran/Zerg games now carry
  precise matchup labels when a known build is detected; anything else falls
  back to the generic race label (no existing labels changed). All 45 builds
  also appear on the Build & Strategy Definitions page, and custom builds can
  be authored for these matchups exactly like Protoss.

### Fixed — build-log unit names use the canonical engine extractor
- **What.** The build log is now produced by the engine's
  `event_extractor`, the same one the cloud API uses, instead of the older
  divergent copy the agent carried.
- **Effect.** Fixes the name-cleaning bug that corrupted
  `SupplyDepotLowered` into `SupplyDepoted` and `Zergling` into `ling`,
  drops the transient Reaper `KD8Charge` effect from build logs, and
  includes Overlords — so the agent's build log now matches the cloud.

## 0.10.1

### Fixed — opponent build classification under-counted bases (pre-placed main)
- **Symptom.** Opponent builds were mislabelled because the pre-placed
  main town hall (Command Center / Nexus / Hatchery) was not being
  counted. The reported case: a Terran fast 3 CC was tagged
  `Terran - Standard Bio Tank`.
- **Root cause.** Real replays emit only a `born` event (no `init`)
  for the game-start town hall, but the classifier counted bases from
  construction-START (`init`/`morph`) events only, so the main was
  invisible. A true fast-3-CC (main + 2 expansions = 2 init events) read
  as 2 and failed the `>= 3` test; the same gap skewed every
  "second base" / "Nth base" heuristic across all three races (e.g. a
  Zerg Hatch-First opening read as Pool-First, Protoss "Standard Expand"
  / "Standard Macro" thresholds shifted by one base). Unit-test fixtures
  modelled the main as a t=0 `init`, so the bug never surfaced in CI.
- **Fix.** Base counting now goes through the shared
  `base_count_at` / `nth_base_start` / `start_times_excluding_main`
  helpers, which count the pre-placed main as base #1 and work for both
  real-replay (`born`) and fixture (`init`) event shapes. Applied across
  the Terran, Protoss, and Zerg opponent-classification branches.
- **Effect.** Re-ingested games (via a Resync) classify the opponent's
  build correctly; previously analysed games are unaffected until
  re-ingested.

## 0.10.0

### Added — authoritative ladder/custom signal (`isLadderGame`)
- **Emit `isLadderGame`** on every uploaded game, read from the replay's
  matchmaking category (sc2reader `replay.category` == "Ladder", with an
  `amm`/`ranked`/`competitive` boolean fallback). `true` = ranked ladder
  game, `false` = custom/unranked, omitted when the replay doesn't
  expose it.
- **Why.** The cloud's ladder / Custom map filter has been classifying
  games by matching the map name against the ladder pool — a proxy that
  mislabels a custom game played on a ladder map (or a ladder game on a
  since-retired map). The cloud now prefers this authoritative flag when
  present and falls back to the map-name proxy otherwise, so re-ingested
  games (via a Resync) classify with 100% accuracy.
- **Backwards-compatible.** Optional on the wire and in the cloud
  schema; games uploaded by older agents simply keep using the proxy.

## 0.9.1

### Fixed — live opponent Pulse/MMR misses at game start (region hint + clan-tag strip)
- **Symptom.** During a real game the overlay frequently showed no
  opponent MMR / Pulse profile, even though the on-demand diagnostics
  "Retry" resolved the same opponent instantly. Root cause: the two
  paths resolve by different keys. The diagnostics/post-game paths key
  off the replay's **toon handle** (`region-realm-bnid`) and confirm the
  exact account, while the live game-start path only has the **display
  name** (Blizzard's local `/game` API never exposes the opponent's toon
  handle or MMR), so it ran a fuzzy, region-blind name search that
  missed on cross-region name collisions and clan-tagged names.
- **Region hint.** `LiveBridge` now forwards the streamer's own region
  (derived from their toon handle) to `PulseClient.resolve`. In 1v1 the
  opponent shares the streamer's server, so this disambiguates
  same-name accounts across regions and lifts the candidate score. The
  hint is omitted (not guessed) until the streamer's handle is known.
- **`NA` region alias.** `pulse_lookup` previously only knew SC2Pulse's
  `US` label for region code 1, so a hint derived from a toon handle
  (`NA`) wouldn't have matched. Added `NA → 1` so the hint actually
  applies. `SEA` (byte 6) intentionally stays unmapped and degrades to
  "no region constraint".
- **Clan-tag strip.** Live name lookups now strip a leading clan tag
  (`[oM]Cure` → `Cure`) before hitting `/character/search`, mirroring
  the post-game pipeline — SC2Pulse indexes the bare account name, so
  the tagged term was missing.
- **Hard limit unchanged.** Pure barcodes (`IIIIIIII`) still cannot be
  resolved by name at game start — only the post-game toon-handle path
  can identify them — because the local SC2 API exposes no toon handle
  mid-game.
- **Tests.** 4 new cases (`test_live_pulse_lookup.py`,
  `test_live_bridge.py`): clan-tag search-term strip, `NA` alias wins
  the region tiebreak, region hint propagates from the streamer's
  handle, and region stays `None` without a handle. Live + bridge
  suites: 36/36 passing.

## 0.9.0

### Added — per-replay `playerCount` for the cloud's 1v1 / team filter
- **Emit `playerCount`** on every uploaded game, derived from the
  parsed replay's player list (`len(ctx.all_players)` — humans + AI,
  observers excluded; AI games are already dropped upstream). It is 2
  for a 1v1 and 4/6/8 for 2v2/3v3/4v4.
- **Why.** The cloud's new global FilterBar control (Players · 1v1 /
  Team) `$match`es on this field across every analyzer tab (Opponents,
  Strategies, Trends, Maps, Builds). Without it the team/1v1 buckets
  have nothing to filter on.
- **Backwards-compatible.** The field is optional on the wire and in
  the cloud schema; games uploaded by older agents carry no count and
  the cloud records them as size-unknown.
- **Tests**: `to_payload` emits/omits `playerCount`; the
  `parse_replay_for_cloud` end-to-end case asserts `playerCount == 2`
  for a two-player replay.

## 0.8.8

### Added — PvP Glaive Adept classification (`Robo into Glaives` + `Adept Glaives`)
- **User-reported gap.** PvP had no Glaive Adept label at all, so two
  common builds were mis-tagged by the Blink-keyed rules: a Robo-first
  Glaive build (Robo → Twilight → Glaives) fell into
  `PvP - Rail's Blink Stalker (Robo 1st)` (which checks no upgrade at
  all), and a Twilight-first Glaive build that later picked up Blink
  fell into `PvP - Blink Stalker Style` (which keys on Blink merely
  existing).
- **Added `PvP - Robo into Glaives`**: Robotics Facility built BEFORE
  the Twilight Council AND Glaives is the FIRST upgrade off that
  Twilight (before Blink AND Charge). Sits above `Rail's Blink Stalker
  (Robo 1st)` so the Glaives-first signal wins.
- **Added `PvP - Adept Glaives`**: Twilight Council is the FIRST tech
  building (before any Robotics Facility AND any Stargate, pure
  ordering) AND Glaives is the first upgrade off it. Sits above
  `Blink Stalker Style`.
- **Order-based, no Gateway window** — same principle as the PvZ / PvT
  Glaive rules. The generic `PvP - 1 Gate Expand` / `PvP - 2 Gate
  Expand` opener labels now fall through on a Glaives-first transition
  so these labels are reachable for builds that opened with a standard
  expand.
- **Mirror** `SC2Replay-Analyzer/detectors/user.py` updated in lockstep
  with the canonical `core/strategy_detector_pvp.py`.
- **Catalog**: two new entries in both `data/build_definitions.json`
  and `apps/web/lib/build-definitions/pvp.ts` (which powers the
  `/definitions` page); `Rail's Blink Stalker (Robo 1st)` description
  updated to point at the new label.
- **Tests**: 8 new cases in `test_strategy_detector_pvp_glaives.py`
  (both labels classify, Glaives-first wins over a later Blink,
  Blink-first negatives, Robo-vs-Twilight-first split, catalog
  presence). Full self-contained strategy-detector suite: 135/135
  passing.

## 0.8.7

### Fixed — PvZ Stargate into Glaives is order-based; drop the Gateway-count cap
- **User-reported misclassification.** A `Stargate → Twilight →
  Glaives-first → Blink-later` build (a Phoenix/Oracle into Glaive
  Adept timing that warps a heavy Gateway count) was being labelled
  `PvZ - Standard Blink Macro` instead of `PvZ - Stargate into
  Glaives`. The user upgraded Glaives FIRST off the Twilight — Blink
  only came later — so the build is unambiguously a Glaives build.
- **Root cause**: the `PvZ - Stargate into Glaives` rule required
  `4 <= gate_count_6min <= 8`. A real Glaive Adept timing routinely
  warps 9+ Gateways (mass Adepts ARE the build), so it failed the
  upper bound, skipped the Glaives label, and fell through to the
  `Standard Blink Macro` rule once Blink was researched second and a
  3rd Nexus was taken. The sibling `PvT - Stargate into Glaives` rule
  has never had a Gateway-count window — it classifies purely on
  ordering, which is correct.
- **Fix**: removed the `4 <= gate_count_6min <= 8` window from
  `PvZ - Stargate into Glaives` in
  `reveal-sc2-opponent-main/core/strategy_detector_pvz.py`.
  Classification is now purely order-based: Stargate built before
  Twilight + Glaives is the FIRST upgrade off the Twilight (before
  Blink AND Charge) ⇒ Stargate into Glaives, regardless of Gateway
  count or a later Blink.
- **Mirror brought back in sync**: the
  `SC2Replay-Analyzer/detectors/user.py` copy was further out of date
  — it still used a loose `has_upgrade_substr("Glaive", 600)`
  *existence* check (any Glaives, even AFTER Blink) plus an even
  tighter `4 <= gate_count_6min <= 6` cap. It now uses the same
  `glaive_first_off_twilight` ordering signal as the canonical
  detector with no Gateway window.
- **Catalog**: the `PvZ - Stargate into Glaives` description was
  refreshed in both `data/build_definitions.json` (canonical Python
  catalog) AND `apps/web/lib/build-definitions/pvz.ts` (TS catalog
  behind the `/definitions` page) to drop the "4-8 Gateways by 6:00"
  qualifier and state the order-based, no-Gateway-window rule.
- **Tests**: 2 new regression cases in
  `test_strategy_detector_pvz_adept_glaives.py`:
  - `test_stargate_into_glaives_classifies_with_heavy_gateway_count`
    pins the reported shape (9 Gateways, 3 bases, Glaives-then-Blink →
    Stargate into Glaives).
  - `test_stargate_into_glaives_classifies_with_few_gateways`
    confirms a low Gateway count still classifies on ordering.
  Existing Blink-first negative tests still pass (Blink-first builds
  must NOT tag as Glaives). Full self-contained strategy-detector
  suite: 127/127 passing.

## 0.8.6

### Changed — Cosmetic version bump, no behavioural change
Identical detector behaviour to 0.8.5; bumped solely to give the
renamed `PvZ - Stargate into Robo` label (formerly drafted as
`PvZ - Phoenix into Robo` in the 0.8.5 PR review) its own release
tag. The rename happened pre-release based on user feedback that
"Stargate into Robo" better describes the tech-transition intent
than "Phoenix into Robo" -- the rule's unit-acceptance set is
Phoenix / Oracle / Void Ray, so "Phoenix" was a misnomer.

The PvT - Phoenix into Robo label is unchanged -- the PvT rule has
always required a real Phoenix specifically (no Oracle / VR
acceptance) so the "Phoenix" in its name is accurate. Only the PvZ
counterpart is renamed.

Full strategy-detector test suite: 142/142 still passing (no
behaviour change).

## 0.8.5

### Fixed — PvZ Stargate-into-Robo no longer mis-fires as 2 Stargate Phoenix + new PvZ - Stargate into Robo + new PvZ - Stargate Opener catch-all
- **User-reported regression (Ruby Rock LE 2026-04-01 10:39:06).** A
  Stargate-FIRST opener that produced Phoenix and added a Robotics
  Facility for Immortal / Observer / Disruptor support was labelled
  `PvZ - 2 Stargate Phoenix`. The user opened "Stargate into Robo" --
  a classic transition style that the PvZ tree had no dedicated label
  for, so the count-by-10:00 signature (`>=2 Stargates, >=2 Nexus,
  >=4 Phoenix`) of 2 SG Phoenix won by default.
- **Audit finding**: the PvT classifier already has the parallel
  rules (`PvT - Phoenix into Robo`, `PvT - Stargate Opener`,
  `PvT - Stargate into Charge / Glaives / Blink`) -- they were just
  never mirrored into PvZ. The 0.8.4 Glaives-disqualifier work
  introduced the pattern of "headline rules disqualify themselves
  when a tech-switch signal is present"; the Robo case is the
  natural symmetric companion.
- **Fix**:
  1. **Added `not has_building("RoboticsFacility", 600)`** to the
     three pure-Phoenix / pure-VR Stargate-rush rules:
     `PvZ - 2 Stargate Phoenix`, `PvZ - 3 Stargate Phoenix`,
     `PvZ - 2 Stargate Void Ray`. A Stargate opener that adds a Robo
     is committing to a tech-switch and shouldn't claim the "pure
     Phoenix / pure VR" label.
  2. **Added `PvZ - Stargate into Robo`** -- PvZ counterpart of
     PvT's `Phoenix into Robo`, renamed for the PvZ-side rule to use
     the generic "Stargate into" phrasing because the rule accepts
     any Stargate unit, not just Phoenix. Fires for
     `stargate_first_tech AND has_building("RoboticsFacility", 600)
     AND >=1 real Phoenix / Oracle / Void Ray by 10:00`. Sits after
     AlphaStar Style (which has its own more specific Oracle + Forge
     + 3-base signature) so AlphaStar wins on hybrid builds that fit
     its shape.
  3. **Added `PvZ - Stargate Opener`** catch-all -- mirror of PvT's.
     Fires for any `stargate_first_tech` build that didn't match a
     more specific Stargate-prefixed rule. Examples that land here:
     a Stargate that got harassed off before producing a real unit,
     a Stargate-into-Templar build without 2 Archons by 9:00, or any
     Stargate opener with an unusual midgame composition the
     analyzer doesn't have a named bucket for. Previously these all
     fell through to `PvZ - Macro Transition (Unclassified)`.
- **Catalog**: two new entries shipped in both
  `data/build_definitions.json` (canonical Python catalog) AND
  `apps/web/lib/build-definitions/pvz.ts` (TS catalog that powers
  the `/definitions` page). The descriptions for 2/3 SG Phoenix and
  2 SG VR were rewritten to call out the new Robo-disqualifier.
- **Mirror** in `SC2Replay-Analyzer/detectors/user.py` in sync --
  same Robo guard on the three pure-Phoenix / pure-VR rules, same
  new Stargate-into-Robo rule, same Stargate-Opener catch-all.
- **Tests**: 5 new regression cases in
  `test_strategy_detector_opener_guards.py`:
  - `test_stargate_first_into_robo_classifies_as_stargate_into_robo`
    pins the reported replay shape (now resolves to Stargate into Robo).
  - `test_stargate_into_robo_accepts_oracle_or_voidray_as_stargate_unit`
    confirms the rule fires on Oracle-into-Robo and VR-into-Robo too.
  - `test_pure_2_stargate_phoenix_without_robo_still_classifies`
    positive control -- the new Robo guard doesn't over-fire on pure
    2 SG Phoenix.
  - `test_stargate_opener_catch_all_when_no_specific_rule_matches`
    confirms the new catch-all label.
  - `test_stargate_opener_present_in_catalog`
    catalog-presence check for both new entries. Full strategy-detector
  test suite: 142/142 passing.

## 0.8.4

### Fixed — PvZ 2/3 SG Phoenix + 2 SG Void Ray now key on pure tech-ordering (no time threshold) AND disqualify on Glaives-first opener
Two refinements to the 0.8.3 Stargate-opener guard, shipped together
in the same release because they fix the same underlying anti-pattern
(`headline count by 10:00` running before more-specific tech-ordering
rules in the decision tree).

#### (1) Glaives-disqualifier on the Stargate-rush rules
- **User-reported regression (Taito Citadel LE 2026-05-25 10:05:36).**
  A Stargate-FIRST opener that added a Twilight Council after the
  Stargate and researched Glaives FIRST off the Twilight Council was
  labelled `PvZ - 2 Stargate Phoenix`. The replay's actual shape was a
  Stargate-into-Glaives Adept timing: heavy Adept production from 6:18
  onwards, Ground Weapons +1 at 6:23, 2 Phoenix visible off a Stargate
  at 6:43-6:44, Glaives research kicked off at 6:46.
- **Root cause**: the 0.8.3 `stargate_first_tech` guard correctly
  identified the build as a Stargate opener, but the 2 SG Phoenix
  headline rule (`>=2 Stargates, >=2 Nexus, >=4 Phoenix by 10:00`)
  ran BEFORE `PvZ - Stargate into Glaives` in the decision tree, with
  no signal that distinguished "pure 2 SG Phoenix" from "Stargate
  opener that committed to Glaives and runs Phoenix as harass /
  scouting support". The Glaives upgrade itself is the discriminator.
- **Fix**: hoisted `glaive_first_off_twilight` to the top of
  `detect_pvz` (alongside `stargate_first_tech`) and added
  `AND not glaive_first_off_twilight` to all three Phoenix-/VR-count
  Stargate-rush rules: `PvZ - 2 Stargate Phoenix`,
  `PvZ - 3 Stargate Phoenix`, and `PvZ - 2 Stargate Void Ray`. A
  Stargate-FIRST opener with Glaives as the first Twilight upgrade
  now falls through to `PvZ - Stargate into Glaives` regardless of
  late Phoenix / Void Ray count. The Carrier / Tempest / AlphaStar
  rules are NOT guarded -- their Fleet Beacon + capital-ship timing
  window is too tight for a Glaives-into-capital-ship transition to
  fit inside 10:00.

#### (2) Pure tech-ordering on EVERY opener guard -- no time thresholds
- **User feedback**: an opener is defined by what tech building was
  committed FIRST, period -- not by an arbitrary time threshold. If
  Twilight / Robo / DarkShrine went down before Stargate, it's a
  transition INTO Stargate; conversely a Stargate with nothing else
  before it IS a Stargate opener even at 7:00 (just a slow one). A
  slow opener is still an opener. Applied symmetrically to every
  opener rule in `detect_pvz`:
  - `stargate_first_tech` was `sg_time < 360 AND <ordering>`; now
    `sg_time < 9999 AND <ordering>`.
  - `twilight_first_tech` was `twilight_time < 480 AND <ordering>`;
    now `twilight_time < 9999 AND <ordering>`.
  - DT Opener rule was `dark_shrine_time < 480 AND <ordering> AND
    >=1 DT by 9:00`; now `dark_shrine_time < 9999 AND <ordering> AND
    >=1 DT by 9:00`.
  - Robo Opener rule was `has_building("RoboticsFacility", 420) AND
    <ordering>`; now `robo_time < 9999 AND <ordering>` (also added
    the previously-missing `robo_time < dark_shrine_time` check for
    symmetry).
  - Stargate-into-Glaives rule was `sg_time < 420 AND <ordering> AND
    Glaives-first AND 4-8 gates by 6:00`; now `sg_time < 9999 AND
    <ordering> AND Glaives-first AND 4-8 gates by 6:00`.
- **Symptoms under the old guards**: slow-but-pure openers fell
  through to `PvZ - Macro Transition (Unclassified)` because the time
  thresholds refused to call them openers. Tech-ordering already
  excludes transitions; the time threshold was double-counting and
  only ever excluding the slow-pure case. Downstream constraints
  (gate count, unit count, upgrade research, base count) already
  filter inappropriate matches.
- **Catalog prose**: all six Stargate-rush rules (Carrier Rush,
  Tempest Rush, 2 SG Void Ray, 3 SG Phoenix, 2 SG Phoenix, AlphaStar
  Style) drop the "(built before 6:00 ...)" qualifier. The DT
  Opener, Robo Opener, Stargate-into-Glaives, Adept Glaives (Robo),
  and Adept Glaives (No Robo) descriptions drop their "before 8:00" /
  "before 7:00" / "by 9:00" qualifiers (the Adept Glaives rules
  actually use `gate_count_6min`, so the "by 9:00" Gateway-count
  wording was always stale) and call out the pure-ordering principle.
  Catalog files touched: `data/build_definitions.json` (canonical
  Python catalog) AND `apps/web/lib/build-definitions/pvz.ts` (the
  TS catalog that powers the `/definitions` page in the web app).

#### Shared infrastructure
- Mirror in `SC2Replay-Analyzer/detectors/user.py` in sync.
- Catalog prose (`data/build_definitions.json`,
  `apps/web/lib/build-definitions/pvz.ts`) updated for all six
  affected rules (Carrier Rush, Tempest Rush, 2 SG Void Ray, 3 SG
  Phoenix, 2 SG Phoenix, AlphaStar Style).
- Tests: 7 new regression cases in
  `test_strategy_detector_opener_guards.py`:
  - `test_stargate_first_into_glaives_does_not_mis_fire_as_2_stargate_phoenix`
    pins the reported replay shape (now resolves to Stargate into
    Glaives).
  - `test_pure_2_stargate_phoenix_without_glaives_still_classifies`
    positive control -- pure Phoenix (no Twilight, no Glaives) still
    matches.
  - `test_slow_2_stargate_phoenix_with_no_earlier_tech_still_classifies`
    locks in the pure-ordering refinement on Stargate -- a slow
    Stargate opener (7:00 first SG) with no other tech still
    classifies as 2 SG Phoenix.
  - `test_slow_dt_opener_with_no_earlier_tech_still_classifies`
    vice-versa: a slow Dark Shrine (7:30) with no earlier Stargate /
    Robo still classifies as DT Opener.
  - `test_slow_robo_opener_with_no_earlier_tech_still_classifies`
    vice-versa: a slow Robotics Facility (7:30) with no earlier
    Stargate / Twilight / Dark Shrine still classifies as Robo
    Opener.
  - `test_slow_twilight_first_glaives_still_classifies`
    vice-versa: a slow Twilight Council (8:10) with no earlier
    Stargate / Robo / DT plus Glaives first plus 4-8 Gateways by
    6:00 still classifies as Adept Glaives (No Robo).
  - `test_stargate_first_into_blink_still_classifies_as_blink_macro`
    pins the Glaives discriminator -- Blink-first Stargate opener
    still matches 2 SG Phoenix (the guard is keyed on Glaives, not
    Twilight-existence).
  Full strategy-detector test suite: 137/137 passing.

## 0.8.3

### Fixed — PvZ Stargate-rush labels require Stargate to be the FIRST tech building + new PvZ - DT Opener path + Zerg Nydus check runs before Muta Rush
- **Three user-reported mis-classifications in the same session, all
  rooted in count-by-10:00 rules with no opener-ordering check.**
- **User-visible symptom**:
  - A PvZ DT build that transitioned into Carriers/Mothership was
    labelled `PvZ - Carrier Rush`.
  - A PvZ Glaive Adept opener (Twilight first) that added 2 Stargates
    around 7:00 to counter Lurkers was labelled
    `PvZ - 2 Stargate Phoenix`.
  - A Zerg opponent Nydus build was labelled
    `Zerg - 2 Base Muta Rush` (the opponent had also added a Spire
    for late air follow-up).
- **Fix #1 — PvZ Stargate-opener guard.** Every Stargate-rush rule
  in `core/strategy_detector_pvz.py` now requires
  `sg_time < 360 AND sg_time < twilight_time AND sg_time <
  dark_shrine_time AND sg_time < robo_time` so the label means what
  it says: Stargate was the first tech building. Affects
  `PvZ - Carrier Rush`, `PvZ - Tempest Rush`,
  `PvZ - 2 Stargate Void Ray`, `PvZ - 3 Stargate Phoenix`,
  `PvZ - 2 Stargate Phoenix`, and `PvZ - AlphaStar Style
  (Oracle/Robo)`. A DT-into-Carrier transition or a Glaives-into-
  late-Stargate transition now falls through to the correct DT /
  Glaives bucket further down the tree. Mirror of the same OPENER-
  ordering principle applied across PvT in 0.8.1.
- **Fix #2 — new `PvZ - DT Opener` label.** A clean DT opener
  (Dark Shrine first, real Dark Templar lands, no Warp Prism) had
  no home in the PvZ tree — the only DT-related rule was
  `PvZ - DT drop into Archon Drop` which requires a Warp Prism, so
  plain DT builds fell through to `PvZ - Macro Transition
  (Unclassified)` (or, before fix #1, mis-fired as Carrier Rush
  when they added Stargate tech later). New rule fires when
  `DarkShrine` is built before 8:00 AND before any Stargate /
  Robotics Facility, with ≥1 real Dark Templar by 9:00. Catalog
  entry shipped in `data/build_definitions.json` and
  `apps/web/lib/build-definitions/pvz.ts`; the public catalog
  count goes from 101 to 102 entries.
- **Fix #3 — Zerg Nydus check now runs BEFORE Muta-rush check.**
  In `core/strategy_detector_opponent.py` the Muta rule fired on
  any Spire by 7:00 with `<45` drones; a Nydus opener that also
  added a Spire (late air follow-up, Brood Lord prep) mis-fired
  as 2 Base Muta Rush because the Muta check ran first and the
  Nydus check below it was dead code. The Pool-First branch had
  NO Nydus check at all — a Pool-First Nydus opener silently fell
  through to "Zerg - Pool First Opener", a macro-flavored catch-
  all that hid the all-in. Both branches now check `NydusNetwork`
  first, and the Pool-First branch has a real Nydus check.
- **Mirrors**: `SC2Replay-Analyzer/detectors/user.py` and
  `SC2Replay-Analyzer/detectors/opponent.py` in sync. Public
  catalogs (`data/build_definitions.json`,
  `apps/web/lib/build-definitions/pvz.ts`) updated to call out the
  "FIRST tech building" requirement on all six affected Stargate
  rules and to add the new DT Opener entry. The
  `DEFINITIONS_TOTAL` doc comment and the two arcade-test
  copy-paste references bumped from 101 to 102.
- **Tests**: 9 new regression cases in
  `tests/core/test_strategy_detector_opener_guards.py` cover all
  three mis-classifications plus positive controls (true Carrier
  Rush / true 2 Stargate Phoenix / true Muta Rush still match)
  plus the clean DT Opener path plus catalog presence. Full
  strategy-detector test suite: 128/128 passing.

## 0.8.2

### Fixed — PvT DT Drop and fast-3rd macro Blink no longer mis-tagged "7 Gate Blink All-in"
- **Two PvT replays were both labelled "7 Gate Blink All-in" when
  they were not:** a DT Drop opener that macroed into a multi-Gate
  Blink composition, and a fast-expand macro Blink that took a quick
  3rd Nexus before adding the extra Gateways.
- **DT Drop precedence.** The DT Drop rule sat BELOW the 7 Gate Blink
  All-in rule. A DT drop is a Twilight-first opener (the Dark Shrine
  requires a Twilight Council) that often researches Blink and keeps
  adding Gateways as the game goes long, so by 9:00 a DT-drop macro
  game satisfies the all-in signature (6+ Gateways + Blink +
  Twilight-first) and the all-in rule fired first. The DT Drop
  signature (Dark Shrine by 4:15, Robo by 4:30, real DT by 5:00, Warp
  Prism by 5:15) is now checked BEFORE the Gateway-count Blink rules.
  No genuine Blink all-in builds Dark Shrine + Robo + DT + Warp Prism
  inside 5:15, so the reorder cannot steal a real all-in.
- **Fast-3rd-Nexus guard on 7 Gate Blink All-in.** The
  `fifth_gateway_started < third_nexus_time` discriminator leaks when
  extra Gateways warp in around an already-fast 3rd Nexus. A 3rd Nexus
  STARTED before 6:00 is a macro commitment, never an all-in, so it is
  now excluded (`total_nexuses < 3 or third_nexus_time >= 360`). Those
  builds fall through to the 3 / 4 Gate Blink (Macro) labels. A LATE
  3rd Nexus (6:00 or later) after a 2-base Gateway commitment still
  classifies as the all-in, so the canonical case is unaffected.
- Mirror in `SC2Replay-Analyzer/detectors/user.py` in sync.
- Catalog prose updated for the new criteria
  (`core/build_definitions.py`, `data/build_definitions.json`,
  `apps/web/lib/build-definitions/pvt.ts`).
- Tests: 2 new regression cases in
  `test_strategy_detector_pvt_gateway_opener_variants.py` reproduce
  the reported replays — both classify as "7 Gate Blink All-in" on the
  old code and as the correct DT Drop / macro Blink label after the
  fix. All 121 strategy-detector tests pass.

## 0.8.1

### Fixed — Every PvT OPENER label now requires its labelled tech to be the FIRST tech building (full sweep)
- **Same OPENER ordering principle from 0.8.0 (Robo First) and the
  initial 0.8.1 Standard Charge Macro fix, now applied to every PvT
  rule that names a specific opener.** A label that calls itself
  "Phoenix into Robo" or "7 Gate Blink All-in" should fire only on
  builds where the named tech was the FIRST tech building -- a
  Robo-first opener that ADDS a Stargate / Twilight / TA later in
  the midgame is still a Robo First opener, not a Phoenix / Blink /
  Templar build. Without the ordering guards each of these labels
  would steal Robo-first replays from the Robo First branch below.
- **Phoenix into Robo + Phoenix Opener** (Stargate-first openers):
  added `sg_time < robo_time AND sg_time < twilight_time`. Robo-
  first openers that add a midgame Stargate + real Phoenix harass
  no longer mis-fire these labels.
- **7 Gate Blink All-in** (Twilight-first all-in): added
  `twilight_time < robo_time AND twilight_time < sg_time`. Robo-
  first openers that end up with 6+ Gateways and research Blink
  late no longer mis-fire this label.
- **8 Gate Charge All-in** (Twilight-first all-in): same Twilight-
  first guard. Robo-first openers with 7+ Gateways + late Charge
  no longer mis-fire this label.
- **2 Base Templar (Reactive/Delayed 3rd)** (Twilight-first
  Storm timing): same Twilight-first guard. Robo-first openers
  that add a late Templar Archives for Storm support no longer
  mis-fire this label.
- **2 Gate Blink (Fast 3rd Nexus)** (Twilight-first with Robo
  follow-up): same Twilight-first guard. Robo-first openers with
  a midgame Blink tech-switch no longer mis-fire this label.
- Rules that ALREADY had the OPENER guards in place (and continue
  to work as-is): `4 Gate Blink`, `3 Gate Blink (Macro)`,
  `3 Gate Charge Opener` (`twilight_time < robo_time AND
  twilight_time < sg_time`), `Stargate-into-Charge/Glaives/Blink`
  (`sg_time < twilight_time AND not pvt_robo_tech_before_twilight`),
  `Stargate Opener` (`sg_time < twilight_time AND sg_time <
  robo_time`), `Standard Charge Macro` (`twilight_time < robo_time
  AND twilight_time < sg_time` -- added earlier this version),
  `Robo First` (`robo_time < sg_time AND robo_time < twilight_time`
  -- 0.8.0). DT Drop and Proxy Stargate are time-window / location
  rules and don't need the opener ordering.
- All sentinel defaults (`9999` for "structure was never built")
  keep pure builds classifying correctly: e.g. a Stargate-first
  build with no Twilight has `twilight_time = 9999`, so `sg_time <
  9999` is trivially satisfied.
- Mirror in `SC2Replay-Analyzer/detectors/user.py` in sync.
- Catalog prose (`core/build_definitions.py`,
  `data/build_definitions.json`,
  `apps/web/lib/build-definitions/pvt.ts`) updated for all six
  rules to call out the "FIRST tech building" requirement and
  explain that Robo-first openers fall through to Robo First.
- Tests: 7 new regression cases in
  `test_strategy_detector_pvt_gateway_opener_variants.py` -- one
  per affected rule -- pin that Robo-first opener + the rule's
  trigger conditions classifies as Robo First, NOT the named
  label. Plus a positive
  `test_stargate_first_phoenix_into_robo_still_classifies` that
  asserts canonical Stargate-first Phoenix into Robo still
  classifies under the tightened guards. Full PvT detector test
  suite: 49/49 passing.

### Fixed — PvT Standard Charge Macro requires Twilight to be the FIRST tech building (not just before Stargate)
- **User-visible symptom**: the same Tourmaline LE 2026-05-20 16:48
  replay that 0.8.0 fixed (was: `PvT - Macro Transition
  (Unclassified)`, became: `PvT - Robo First`) flipped to a NEW
  wrong label after the 0.8.0 ship — `PvT - Standard Charge Macro`.
  The build: Gateway → Cyber → Robo at 2:43 (textbook Robo First
  OPENER), Twilight Council added later in the midgame for Charge
  support, 3+ bases by 7:30.
- **Root cause**: the 0.8.0 Standard Charge Macro fix replaced the
  strict `not has_building("Stargate", 9999)` guard with
  `twilight_time < sg_time`, intending to let Twilight-opener
  Charge macros with a midgame Stargate transition classify here.
  But that check is satisfied by *any* build where Twilight exists
  and no Stargate exists earlier — including Robo-first openers
  that add a Twilight Council later (`sg_time` defaults to 9999
  when no Stargate exists; `twilight_time` is well below 9999 for
  any build that researched Charge). The rule's COMMENT said
  "Standard Charge Macro only sees Twilight-first builds" but the
  code never enforced it. So Standard Charge Macro mis-fired on
  Robo-first openers before the Robo First branch below could
  claim the replay.
- **Fix**: add the missing ordering check
  `twilight_time < robo_time` to Standard Charge Macro, mirroring
  the symmetric Robo First rule which has BOTH
  `robo_time < sg_time` AND `robo_time < twilight_time`. The
  combined check now means what the label says: Twilight is the
  FIRST tech building (before both Robo and Stargate). Robo-first
  openers correctly fall through to Robo First. The legacy
  `SC2Replay-Analyzer/detectors/user.py` mirror carries the same
  guard.
- Build-definition catalogs (`core/build_definitions.py`,
  `data/build_definitions.json`,
  `apps/web/lib/build-definitions/pvt.ts`) updated: the rule
  description now spells out "Twilight Council is the FIRST tech
  building -- before any Robotics Facility AND before any
  Stargate" and notes that Robo-first openers go to Robo First
  instead.
- Tests: new regression
  `test_robo_first_opener_with_later_twilight_and_charge_is_robo_first_not_standard_charge_macro`
  locks in the Tourmaline LE shape — Robo at 2:43, Twilight at
  6:00, Charge at 7:00, 3rd Nexus at 7:30, no Stargate. The
  existing Twilight-opener positive tests
  (`test_standard_charge_macro_still_fires_with_no_stargate`,
  `test_standard_charge_macro_fires_with_twilight_opener_and_late_stargate`)
  still pass because they never had a Robo in the events list, so
  `robo_time = 9999` and `twilight_time < robo_time` is trivially
  satisfied. Full
  `reveal-sc2-opponent-main/tests/core/test_strategy_detector_pvt_*`
  suite: 42/42 passing.

## 0.8.0

### Fixed — PvT Robo First AND PvT Standard Charge Macro describe the OPENER, not the entire composition
- **The same anti-pattern was hiding in TWO rules.** After fixing
  Robo First, an audit (`grep "not has_building\\(.*9999\\)"`)
  found a sibling bug in PvT Standard Charge Macro: it carried
  the same strict `not has_building("Stargate", 9999)` guard,
  which excluded any Twilight-opener Charge macro that later
  added a Stargate. The fix is the parallel one: replace the
  "ever" guard with an opener-ordering check
  (`twilight_time < sg_time`), so Twilight-first Charge macro
  with a midgame Stargate tech-switch still classifies as
  Standard Charge Macro. Stargate-first builds remain caught
  by Stargate-into-Charge earlier in the chain.
- Audit scope: scanned every PvT / PvZ / PvP / opponent rule
  for the same anti-pattern. Findings:
  - `strategy_detector_pvt.py:195` — Standard Charge Macro
    `not has_building("Stargate", 9999)`. **Fixed**.
  - `SC2Replay-Analyzer/detectors/user.py:333` — legacy mirror
    of the same rule. **Fixed**.
  - `strategy_detector_pvz.py:99, :166` — time-windowed
    (`...480`, `...600`), not "ever". OK.
  - `strategy_detector_pvp.py` — uses `b["time"] < second_nexus`
    style time-bounded checks. OK.
  - `strategy_detector_opponent.py` — no `9999` literals in
    rule conditions (only as default function args). OK.
  - `strategy_detector_pvt.py:169` — `has_building("TemplarArchive", 9999)`
    is a POSITIVE existence check (rule requires the structure
    to exist + then orders against `third_nexus_time`). OK.

### Fixed — PvT Robo First describes the OPENER, not the entire composition
- **User-visible symptom**: a Robo First opener on Tourmaline LE
  (2026-05-20, 16:48 game) was getting tagged as
  `PvT - Macro Transition (Unclassified)`. The player opened
  Gateway → Cyber → Robo at 2:43 — a textbook Robo First opener — but
  later in the midgame added a Stargate (for Skytoss tech-switch /
  end-game Tempests / late Phoenix harass). The previous strict rule
  excluded any build with ANY Stargate from the Robo First bucket and
  shunted these replays into the catch-all.
- **Root cause**: `core/strategy_detector_pvt.py` carried a
  `not has_building("Stargate", 9999)` guard on Robo First. That
  guard was added on the premise that "a Stargate at any point makes
  the build a Robo+Sg hybrid, not the canonical pure-Robo opener" —
  but the catch-all rules below it (Phoenix into Robo / Stargate
  Opener) only fire on Stargate-led openers (Stargate before Robo),
  not on Robo-first openers with a later Stargate transition. The
  result: a Robo-first opener with a midgame Stargate had nowhere to
  land and fell through to Macro Transition (Unclassified).
- **Fix**: drop the strict guard. The Robo First label now describes
  the OPENER (Robo is the first tech building — before any Twilight
  Council AND before any Stargate), not the entire composition. The
  remaining ordering checks (`robo_time < sg_time`,
  `robo_time < twilight_time`) keep Stargate-led hybrids out:
  ```
  if (has_building("RoboticsFacility", 390)
          and robo_time < sg_time
          and robo_time < twilight_time):
      return "PvT - Robo First"
  ```
  Stargate-first builds are caught earlier by Phoenix into Robo (when
  a real Phoenix is on the field) or Stargate Opener (the catch-all
  for Stargate-first with no Phoenix), so Robo First only sees
  Robo-first openers.
- Build-definition catalogs (`core/build_definitions.py`,
  `data/build_definitions.json`, `apps/web/lib/build-definitions/pvt.ts`)
  updated to describe Robo First as an opener label, including the
  fact that midgame Stargate transitions don't reclassify the opener.
- Tests:
  - `test_strategy_detector_pvt_stargate_variants.py`: the
    `test_robo_first_does_not_fire_when_stargate_exists` regression
    that pinned the old "any Stargate disqualifies" behaviour is
    rewritten to assert the opposite — Robo-first opener + later
    Stargate transition IS Robo First. A companion
    `test_stargate_first_then_robo_is_not_robo_first` keeps the
    Stargate-first case routed to Stargate Opener.
  - `test_strategy_detector_pvt_gateway_opener_variants.py`: two new
    regression cases lock in the Tourmaline LE replay shape
    (Gateway → Cyber → Robo at 2:43, Stargate at 9:00) and a
    sibling early-midgame Stargate variant (Robo 3:20, Stargate
    5:30, no Phoenix on the field).
  - Full reveal-sc2-opponent-main detector suite: 225/225 passing
    (the pre-existing `test_integrity_sweep` failure is unrelated
    to detection).

## 0.7.9

### Changed — Widen PvT DT Drop buffer to +60s; tighten DT/Ghost/BC Rush opponent labels
- **PvT DT Drop buffer widened from +30s to +60s.** 0.7.8 calibrated
  the DT Drop rule against the Peruano replay (Shrine 3:13, Robo 3:32,
  DT 3:51, Prism 4:11) with a +30s buffer. That window was tight to
  the reference and dropped slightly-slower legitimate DT Drops. New
  cutoffs (observed + ~60s):
  ```
  has_building("DarkShrine", 255)         # 3:45 -> 4:15
  has_building("RoboticsFacility", 270)   # 4:00 -> 4:30
  count_units("DarkTemplar", 300) >= 1    # 4:30 -> 5:00
  count_units("WarpPrism", 315) >= 1      # 4:45 -> 5:15
  ```
  Mid-game DT-tech additions (Shrine going down after 4:15) still
  don't match. New regression test
  `test_slower_dt_drop_still_classifies_within_60s_buffer` pins a DT
  Drop landing ~30s behind Peruano.
- **DT Rush / Ghost Rush / BC Rush opponent labels tightened.** The
  same too-loose-cutoff pattern that caught DT Drop was hiding in
  three opponent-side rules: each fired on a SINGLE building existing
  by a generous cutoff, with no follow-up unit check. They now require
  the build's signature unit to actually be on the field within a
  realistic harass / attack window:
  ```
  Protoss - DT Rush:  Dark Shrine by 5:00 + real DT by 6:00
                      (was: Dark Shrine by 7:30 alone)
  Terran - Ghost Rush: Ghost Academy by 5:30
                      (was: Ghost Academy by 6:30 -- standard Bio macro
                      adds the Academy after 6:00 for snipes/EMPs)
  Terran - BC Rush:    Fusion Core by 5:30 + real Battlecruiser by 7:30
                      (was: Fusion Core by 6:30 alone -- any mech-into-
                      late-game-BC macro built FC for end-game)
  ```
  Same fix mirrored in both `core/strategy_detector_opponent.py` and
  the legacy `SC2Replay-Analyzer/detectors/opponent.py`.
- Build-definition catalogs (`core/build_definitions.py`,
  `data/build_definitions.json`, `apps/web/lib/build-definitions/pvt.ts`)
  updated to document the new windows and unit-presence requirements.

## 0.7.8

### Changed — PvT DT Drop windows calibrated against a real replay; Blink rules count Gateways before the 3rd Nexus
- **DT Drop calibrated to a real reference replay.** The 0.7.8 first
  pass tightened the DT Drop rule to require an actual DarkTemplar
  (no more Robo First mistagging) but kept loose 8-10 minute windows
  on Dark Shrine / Robo / Warp Prism. A reviewer provided a real PvT
  DT Drop replay (Peruano, Taito Citadel LE, 2026-05-11) whose
  observed timings are MUCH faster than that:
  ```
  Dark Shrine started   3:13
  RoboticsFacility      3:32
  First DarkTemplar     3:51
  WarpPrism on field    4:11
  ```
  The rule is now calibrated to each observed signal + ~30 seconds
  of buffer:
  ```
  has_building("DarkShrine", 225)         # was 480 (8:00)
  has_building("RoboticsFacility", 240)   # was 540 (9:00)
  count_units("DarkTemplar", 270) >= 1    # was 600 (10:00)
  count_units("WarpPrism", 285) >= 1      # was 540 (9:00)
  ```
  Slower-tech builds that pick up DT tech later in the midgame don't
  fit the fast-tactical DT Drop signature and now fall through to
  `PvT - Robo First` / `Macro Transition (Unclassified)` instead.
- **Blink rules count Gateways STARTED before the 3rd Nexus**, not
  Gateways by a fixed 7:30 timer. The "X Gate Blink" label names
  itself after the player's macro-vs-aggression commitment — how
  many Gateways went down BEFORE the 3rd Nexus broke ground. A fast
  3rd Nexus that's followed by more Gateways post-expansion is a
  3 Gate Blink macro game (only 3 Gates pre-3rd), not a 4 Gate Blink.
  A delayed 3rd Nexus with 4+ Gateways pushed out pre-expansion IS a
  4 Gate Blink even if no further Gateways follow.
  ```
  gates_before_third_nexus = count_started_before(
      buildings, "Gateway", third_nexus_time,
  )
  # 4 Gate Blink:           gates_before_third_nexus >= 4
  # 3 Gate Blink (Macro):   gates_before_third_nexus == 3
  # 2 Gate Blink (Fast 3rd): gates_before_third_nexus == 2 (+ Robo + 3+ Nexuses)
  ```
  `third_nexus_time` defaults to 9999 when no 3rd Nexus is ever
  taken, so 2-base Blink builds still classify against their total
  Gateway count — and the 7 Gate Blink All-in rule above keeps
  catching mass-gate 2-base aggression first.
- Both the modular `core/strategy_detector_pvt.py` detector and the
  legacy `SC2Replay-Analyzer/detectors/user.py` mirror carry the
  new cutoffs.
- Build-definition catalogs (`core/build_definitions.py`,
  `data/build_definitions.json`, `apps/web/lib/build-definitions/pvt.ts`)
  updated with the new timing thresholds and the gates-before-3rd-Nexus
  wording.
- Tests: three new Blink-gate-counting regression cases pin (a) fast
  3rd Nexus + 3 gates pre-expansion + 5 gates total → 3 Gate Blink,
  (b) delayed 3rd + 4 gates pre-expansion → 4 Gate Blink, (c) 2 gates
  pre-expansion + Robo + 3 Nexuses + Blink → 2 Gate Blink (Fast 3rd
  Nexus). The canonical DT Drop test is rebuilt against the Peruano
  reference replay's actual timings. Full PvT suite: 213/213 passing.

### Fixed — PvT DT Drop requires an actual Dark Templar on the field
- **User-visible symptom**: a normal Robo First game on Tourmaline LE
  (2026-05-20, 16:48 game) was getting tagged as `PvT - DT Drop`. The
  player opened Robotics Facility first, made Warp Prisms for Immortal
  drops, and added a Dark Shrine later in the game for late-game DT
  support — but never actually warped in a Dark Templar to drop.
- **Root cause**: the PvT - DT Drop rule fired on three signals alone
  (`has_building("DarkShrine", 540) AND has_building("RoboticsFacility", 600)
  AND count_units("WarpPrism", 600) >= 1`) and never asked "did any
  actual DarkTemplar exist?" Warp Prisms are heavily used for Immortal
  drops in Robo First builds, and a Dark Shrine added in the late
  midgame still satisfied the 9-minute window. So any Robo First with
  a late Dark Shrine got mistagged.
- **Fix** in `core/strategy_detector_pvt.py` (and the legacy
  `SC2Replay-Analyzer/detectors/user.py` mirror — both kept in sync):
  - Dark Shrine must be STARTED by 8:00 (was 9:00). A real DT-drop
    opener commits to the Shrine early so the first DT pops by ~8:30
    and the drop lands by 8:30-9:30.
  - Robotics Facility must be up by 9:00 (was 10:00).
  - Warp Prism on the field by 9:00 (was 10:00).
  - **NEW**: at least one real (non-hallucinated) DarkTemplar by 10:00.
    `count_units` is prereq-aware so Sentry hallucinations cannot
    satisfy this — the actual unit has to have a Dark Shrine in the
    buildings list at its appearance time.
  - This mirrors the PvZ "DT drop into Archon Drop" rule which has
    required `count_units("DarkTemplar", 540) >= 3` since the matchup
    rules first landed.
- Build-definition catalogs (`core/build_definitions.py`,
  `data/build_definitions.json`, `apps/web/lib/build-definitions/pvt.ts`)
  updated to spell out the new conditions in the user-facing rule
  description.
- Tests: four new regression cases in
  `test_strategy_detector_pvt_gateway_opener_variants.py`:
  - User's reported scenario (Robo First + late Dark Shrine + Warp
    Prism + 0 DTs) → `PvT - Robo First`, not DT Drop
  - Early-Shrine + Warp Prism but still 0 DTs → not DT Drop
  - Canonical DT Drop opener (Shrine 6:00, Robo 5:20, Prism 8:00, DTs
    by 8:20) → still classifies as DT Drop (positive case)
  - Sentry-hallucinated DarkTemplar event before the Shrine exists →
    doesn't satisfy the unit-count guard
- Full PvT detector suite: 210/210 passing.

## 0.7.7

### Fixed — PvT build classification keys on which Twilight upgrade was FIRST, not just "exists by 9:00"
- **User-visible symptom**: a 3-base PvT macro game where the player
  researched Blink FIRST and Charge later (both before 9:00, no
  Stargate) was getting tagged `PvT - Standard Charge Macro`.
  Reported on the Taito Citadel LE / Ruby Rock LE replays from
  2026-05-19 — the Macro Breakdown showed Blink in the upgrade
  roster but the matchup label said "Standard Charge Macro." The
  build is a Blink macro game that happens to add Charge late; the
  label has to reflect which upgrade the player committed to first.
- **Root cause**: three PvT rules in
  `core/strategy_detector_pvt.py` keyed only on
  `has_upgrade_substr("Charge"|"Blink", 540)` ("does upgrade X exist
  by 9:00?") without checking which upgrade was the FIRST one
  researched out of the Twilight Council. A Blink-first /
  Charge-later replay matched the Standard Charge Macro signature
  (Charge exists + 3+ Nexuses + no Stargate) and the rule fired
  before the Blink rule below it ever got a chance.
- **Fix** mirrors the first-upgrade ordering pattern the
  `Stargate-into-Charge / Glaives / Blink` rules and the
  `3 Gate Charge Opener` rule already use. The PvT detector now
  hoists the first-Twilight-upgrade calculation up to the top of the
  matchup block (it was previously only computed for 3 Gate Charge
  Opener) and three rules consume it:
  - **PvT - Standard Charge Macro** now requires Charge to be the
    FIRST Twilight upgrade. A Blink-first build correctly falls
    through to `3 Gate Blink (Macro)` / `4 Gate Blink` instead.
  - **PvT - 7 Gate Blink All-in** now requires Blink to be the FIRST
    Twilight upgrade. A Charge-first / Glaives-first build that
    later adds Blink with 6+ Gateways on 2 bases is a hybrid timing
    push, not a Blink all-in.
  - **PvT - 8 Gate Charge All-in** now requires Charge to be the
    FIRST Twilight upgrade. A Blink-first build with 7+ Gates on 2
    bases is not a Chargelot all-in.
- The legacy parallel detector
  (`SC2Replay-Analyzer/detectors/user.py`) carries the same three
  guards now — both implementations agree.
- Tests: three new regression cases added to
  `test_strategy_detector_pvt_gateway_opener_variants.py`. The
  user's specific scenario (Blink first, Charge later, 3 Nexuses,
  no Stargate, Twilight-first) now classifies as
  `PvT - 3 Gate Blink (Macro)`; the inverse (Charge first, Blink
  later, same shape) still classifies as `PvT - Standard Charge
  Macro`. Full PvT detector suite: 206/206 passing.

## 0.7.6

### Fixed — Build classification uses building START times, not finish times
- `event_extractor.py` emits TWO events per Protoss / Terran building
  the player constructs: `subtype="init"` when construction starts
  (UnitInitEvent) and `subtype="born"` when construction completes
  (UnitBornEvent ~build_time later). Plus `subtype="morph"` for
  in-place morphs (Gateway → WarpGate, Lair, Hive, …). Every strategy
  rule that counted "N+ Gateways by 9:00" or indexed into the sorted
  Nexus list to find "the 3rd Nexus" was reading BOTH events
  unfiltered, which caused two symptoms:
  - **Over-counting** in `sum(1 for b in buildings ...)` patterns. A
    Gateway that finished by 9:00 contributed two events (init + born),
    so 3 actual Gateways registered as 6 — and the `gate_count_6min
    >= 6` threshold fired on as little as 3 real Gateways.
  - **Finish-time leakage on indexed access**. A naive
    `sorted([b["time"] ...])[2]` for the 3rd Nexus could resolve to
    the 2nd Nexus's BORN time (~370s) instead of the 3rd Nexus's
    INIT time (~500s) when the 3rd was taken late, so a rule
    comparing "5th Gateway started < 3rd Nexus taken" would compare
    against the wrong moment entirely.
- Centralized start-time helpers in
  `core/strategy_detector_helpers.py` (and a mirror in
  `SC2Replay-Analyzer/detectors/base.py`):
  `start_times(buildings, name)`,
  `start_times_excluding_main(buildings, name)`,
  `count_started_before(buildings, name, t)`,
  `nth_base_start(buildings, name, n)`,
  `base_count_at(buildings, name, t)`. All filter to subtype `init`
  or `morph` (morph = the only event for Lair / Hive / WarpGate /
  Orbital / Planetary, and IS the start of the new building).
- `DetectionContext.gate_count_6min` / `gate_count_530` and every
  inline `sum(...)` / `sorted([...])` pattern across the PvT, PvZ,
  PvP, and opponent detectors (both the modular `core/` set and the
  legacy `SC2Replay-Analyzer/detectors/` mirrors) now routes through
  the helpers, so the entire classifier reads start times
  consistently.
- **Direct user-visible consequence**: PvT "7 Gate Blink All-in" now
  excludes any replay where the 3rd Nexus was STARTED before the 5th
  Gateway was started -- a player can drop the 3rd Nexus and keep
  adding Gateways while it is still building (~100s Nexus build
  time) and those Gateways are still macro reinforcement, not
  all-in production. Build-definition catalogs (Python +
  `apps/web/lib/build-definitions/pvt.ts`) updated to spell out
  "STARTED" in the description.
- Tests: two new regression cases in
  `test_strategy_detector_pvt_gateway_opener_variants.py` model the
  full production event flow (init + born per building) and pin the
  start-time semantic -- a late-3rd 7-Gate all-in must still
  classify, and Gateways added DURING the 3rd Nexus's construction
  must NOT promote a macro build into the all-in bucket.

## 0.7.5

### Changed — Macro Breakdown emits per-window supply blocks
- `macro_score.detect_supply_block_windows` replaces the aggregate-only
  `_supply_block_seconds` view with a list of `{start, end, blocked_sec}`
  windows. The Active Army & Workers chart binds its translucent
  vertical bands to these so users see WHEN each block happened, not
  just the total seconds. The "you blocks" / "opp blocks" legend
  entries now match what's actually plotted.
- The aggregate `supply_blocked_seconds` is derived from the windows so
  the headline "Supply blocked" stat below the chart and the per-window
  bands can never disagree.
- The dead `raw.leak_windows` / `raw.opp_leak_windows` keys (economic
  SQ-leak periods that nothing consumed and the chart legend never
  actually described) are no longer shipped on the wire. Recompute on
  any earlier replay to pick up the new field.

## 0.7.4

### Changed — Macro Breakdown samples at 10 s cadence
- `_downsample_stats_events` now buckets at 10 s instead of 30 s,
  matching sc2reader's native PlayerStatsEvent cadence. The Active
  Army & Workers chart in the web SPA's Macro Breakdown drilldown
  scrubs at 3× the previous resolution — every hover lands on a
  real sample.
- `unit_timeline` is filtered to the same 10 s sample times so the
  chart line, the hover tooltip, and the unit composition roster
  beneath the chart still agree at every tick.
- Wire payload grows ~4 kB per side on a 30 min game (still well
  within the 5000-entry validator cap → ~13 h headroom).
- macro_score is still computed on the FULL native stream first, so
  leak detection / SQ / penalty calculations are unaffected.

## 0.7.2

### Fixed — Opponent Protoss "Robo Opener" no longer fires on Twilight-first builds
- The opponent-side Protoss classifier tagged any build with a
  Robotics Facility before 6:30 as `Protoss - Robo Opener`,
  regardless of whether a Twilight Council had already gone down.
  A standard 2-Gate Expand Blink build with a follow-up Robo
  (Twilight first, Robo later) was being mis-labelled, hiding the
  Blink/Twilight context the user needs to react.
- The Robo Opener branch now requires the earliest Robotics
  Facility to predate the earliest Twilight Council, matching the
  user-side PvZ / PvT definitions ("FIRST tech building"). A
  Twilight-first build with a later Robo falls through to the
  Blink All-In / Standard Expand / Standard Macro branches
  instead.
- Both detector copies the agent ships
  (`reveal-sc2-opponent-main/core/strategy_detector_opponent.py`
  and `SC2Replay-Analyzer/detectors/opponent.py`) carry the same
  guard, and the build-definition catalogs (Python + the web
  `apps/web/lib/build-definitions/protoss.ts`) document the
  "FIRST tech building" requirement.
- New regression suite
  `test_strategy_detector_protoss_robo_opener_opponent.py` pins
  three scenarios: the user-reported Twilight-first 2-Gate Expand
  Blink with a later Robo (must NOT classify as Robo Opener), a
  true Robo-first opener with no Twilight (must still classify as
  Robo Opener), and a Robo-before-Twilight build with both present
  (must still classify as Robo Opener), so the discrimination
  can't silently regress.

## 0.6.10

### Fixed — PvT "3 Gate Charge Opener" no longer steals Blink-first openers
- The `PvT - 3 Gate Charge Opener` classifier fired on a boolean
  "did Charge get researched by 9:00?" check together with
  Twilight-first ordering, but never compared Charge timing against
  Blink. A replay where the player opened Blink first and added
  Charge later matched both the Charge rule and the `3 Gate Blink
  (Macro)` / `4 Gate Blink` rules directly below it, and the Charge
  rule won by file order — mistagging Blink openers as Charge.
- The fix mirrors the existing Stargate-into-X ordering pattern:
  gate the label on Charge being the FIRST Twilight upgrade
  (vs Blink / Glaives). Both detector copies the agent ships
  (`reveal-sc2-opponent-main/core/strategy_detector_pvt.py` and
  `SC2Replay-Analyzer/detectors/user.py`) carry the same guard now.
- New regression suite `test_strategy_detector_pvt_gateway_opener_variants.py`
  covers Charge-first, Blink-first / Charge-after (the reported bug),
  Blink-only, Blink-first with 4+ Gateways, and the Standard Charge
  Macro promotion path so the discrimination can't silently regress.

## 0.6.5

### Fixed — Fresh `game_key` on every match start, including fast back-to-back queues
- `LiveClientPoller` now clears `_current_game_key` (and
  `_match_started_at_ms`, `_last_in_progress_display_time`) the moment
  it transitions into `MATCH_ENDED`. Previously the per-match identity
  lingered until the next `IDLE` / `MENU` event or until the next
  `MATCH_LOADING` branch ran. When SC2's loading screen for the NEXT
  match flipped by inside one poll window (default 1 s) the poller
  skipped `MATCH_LOADING` entirely, landed straight on
  `MATCH_STARTED`, and the `if self._current_game_key is None` guard
  in that branch kept the just-finished match's key on the new
  match's envelope.
- The downstream consequence streamers reported: the OBS opponent
  widget kept showing the previous opponent through the entire next
  match (the cloud + overlay correctly treated game N+1 as a
  continuation of game N because gameKeys matched), and the scouting
  widget never appeared for game N+1 because the post-game
  `live.result` was still set so `ScoutingWidget` short-circuited
  via its `isRealPostGame` check.
- Regression test `test_fast_back_to_back_match_synthesises_fresh_game_key`
  pins the new identity-reset semantics so any future refactor of the
  state machine can't quietly resurrect the bug.
- The web client also gained a defense-in-depth fallback: the
  `useClearStalePostGameOnGameKeyChange` hook now drops stale `live`
  when the envelope's opponent name differs from `live.oppName`, so
  streamers still running an old agent build self-heal on the
  client side.

## 0.6.4

### Fixed — Live bridge resets and re-announces match identity on server / region switch
- `LiveBridge` now tracks the streamer's own toon-handle region byte
  via the new `set_user_toon_handle()` setter. Whenever the leading
  byte changes (NA → EU, EU → KR, etc.) the bridge:
  - drops `_current` so the prior server's per-match context can't
    bleed into the new server (a still-in-flight Pulse callback for
    the old match would otherwise merge into the new one and
    poison its `streamerHistory`);
  - prepends a synthetic `MENU` + `MATCH_LOADING` envelope pair to
    the next active-phase event so cloud overlay clients clear stale
    state and the new gameKey-change effect fires on the
    Browser-Source side, even when the SC2 client jumps from
    `MATCH_ENDED` straight to `MATCH_IN_PROGRESS`.
- The synthetic prelude carries `synthetic: true` for telemetry.
  Both envelopes are tagged with the new match's `gameKey` so the
  cloud's enrichment cache and the overlay widget renderer treat
  the post-switch match as a brand-new identity.
- A real `IDLE` / `MENU` event still serves as a transition
  boundary — the bridge clears the pending-transition flag so a
  natural main-menu return doesn't double-fire the prelude.
- Region detection lives in a new shared
  `sc2tools_agent.live.region.region_from_toon_handle` helper so
  the live bridge and the existing uploader agree on the byte →
  label mapping (NA / EU / KR / CN / SEA).

User-visible effect: streamers who switch SC2 servers mid-stream
no longer see the prior server's opponent dossier (Opponent +
Scouting widgets) frozen on their OBS scene through the next
match. Widgets refresh automatically on the new server's first
queue, matching the behaviour the cloud-side fix in
[apps#185](https://github.com/ReSpOnSeSC2/sc2tools/pull/185)
already implemented for the post-game `overlay:live` payload.

## 0.6.3

### Fixed — opponents stuck on `1-S2-1-XXXXX TOON` instead of upgrading to a Pulse character id
- The in-process SC2Pulse resolver used to cache misses **forever**.
  An opponent whose first replay landed during a transient
  sc2pulse.nephest.com outage (or hit the agent's tight 4 s
  backfill timeout) was permanently blackholed for the rest of
  the agent process — every subsequent replay against the same
  opponent short-circuited on the cached miss, so the cloud
  never received a `pulseCharacterId` and the Opponents tab kept
  rendering them as the raw toon handle with the dim "TOON"
  badge. Negative-cache entries now expire after 10 minutes
  (env override `SC2TOOLS_PULSE_NEG_CACHE_SEC`); the next replay
  past the TTL re-probes Pulse from cold.
- The backfill (older-replays) wall-clock cap was bumped from
  4 s to 10 s. Pulse routinely answers in 6–8 s under load; the
  old budget was tight enough that legitimate-but-slow responses
  registered as misses on every catch-up scan, which combined
  with the now-fixed unbounded negative cache to permanently
  prevent resolution. New env override
  `SC2TOOLS_PULSE_BACKFILL_TIMEOUT_SEC` for operators who want
  to tune the cap without touching the live-game budget.
- Every replay with a parsed `opp.handle` now emits an explicit
  `pulseLookupAttempted: true` bit on the opponent payload, so
  the cloud can distinguish "agent didn't try" from "agent tried
  and Pulse said no" — feeds the new cloud-side backfill cron's
  freshness window.
- Resolver gained a `force_refresh` keyword the cloud-side
  recovery path uses to bypass both caches; agent paths default
  to `force_refresh=False` so the local positive cache still
  short-circuits the common case.

User-visible effect: opponents that previously rendered as
`1-S2-1-437579 TOON` on sc2tools.com/app eventually flip to a
clickable nephest character link, either on the next replay
upload or within one cloud backfill cycle (whichever comes
first), without the user needing to take any action.

## 0.6.2

### Fixed — SC2Pulse search response parsing
- **The Live Game Bridge was reporting `confidence=0.0 mmr=None` for
  every opponent** because the agent only looked for the
  `character` sub-object at one location in the SC2Pulse
  `/character/search` response. Modern Pulse responses nest the
  character under `hit.members[0].character` (newer servers) or
  `hit.members.character` (older), so `ch.get("name")` returned None,
  no candidate scored above zero, and every lookup fell into the
  low-confidence stub branch.
  Mirroring the legacy `stream-overlay-backend` `pickHitCharacter`
  helper, we now check all four locations — `hit.character`,
  `hit.members[0].character`, `hit.members.character`, and the hit
  itself — so the agent picks the candidate from whichever shape
  Pulse returns. Race counts are sourced from the analogous member
  object so the race tiebreaker also fires correctly.
- The race normalizer now accepts the truncated forms (`Terr`,
  `Prot`, `Rand`, `Zerg`) the SC2 client occasionally reports in
  some locales. Previously these silently dropped the race-bonus
  score during candidate disambiguation.

User-visible effect: opponents who play ranked 1v1 now resolve to a
real MMR + league pre-game in the OBS overlay, instead of every
match showing "Profile lookup unavailable". Streamers who sit on
unranked or fresh accounts that genuinely don't have ladder rows
still see the honest "Profile lookup unavailable" — that case is
unchanged.

## 0.6.1

### Changed — Cloud-only default transport (PR #165)
- The Live Game Bridge now ships **cloud-only by default**. The
  `OverlayBackendTransport` (HTTP POST to `localhost:3000`) is no
  longer constructed at boot — fresh installs send zero traffic to
  the legacy local overlay backend.
- New `SC2TOOLS_LOCAL_OVERLAY_URL` env var re-enables the legacy
  transport for users running the self-hosted
  `reveal-sc2-opponent-main/stream-overlay-backend` product. Set it
  to e.g. `http://localhost:3000` to wire both transports.
- Boot logs now report `live_transport_cloud_only=true` (default) or
  `live_transport_local_overlay_enabled url=...` (opt-in) so you can
  tell at a glance which path your install is using.
.

## 0.6.0

### Added — Live Game Bridge (PR #163)
- New `sc2tools_agent.live` module: polls Blizzard's localhost SC2
  client API at 1 Hz, fuses with SC2Pulse for opponent profile data,
  and pushes outbound to both the local overlay backend (HTTP) and
  the cloud (HTTP). The opponent and scouting widgets now populate
  BEFORE the game starts and persist throughout the match — no more
  "widgets only appear after the replay uploads" gap. See
  `docs/live-game-bridge.md` for the architecture reference.
- New `--no-live` flag to disable the bridge for diagnostics. Replay
  watcher / uploader / heartbeat / GUI all keep working unchanged.
- Voice readout reliability fixes: persisted browser-unlock so the
  user only gestures once per profile; silent-failure detection +
  retry; structured diagnostics POSTs to a new
  `/api/voice/diagnostics` endpoint on the overlay backend.
- New `LiveMetrics` singleton + 5-minute periodic dump to agent.log
  for per-source success rates and EWMA latencies.
## 0.5.13

### Note on the version jump (0.5.10 → 0.5.13)
- `agent-v0.5.11` and `agent-v0.5.12` were tagged but the on-disk
  ``__version__`` bump never landed. The installer filename came from
  the tag (correct) but the binary inside reported itself as 0.5.10
  in heartbeats / crash reports / the updater, putting users in a
  soft update loop. v0.5.13 is the first release where the on-disk
  ``__version__`` matches the tag again.

### Fixed (originally targeted at v0.5.11; PR #157)
- **Active Army chart no longer renders a phantom late-game opponent
  spike.** A streamer's PvZ replay showed the opponent army line
  stay near zero for ~13 minutes and then jump vertically to ~9 200
  in seconds — caused by the SPA reconstructing the army value via
  a fragile cascade (``unit_timeline`` → build-order cumulative +
  timeline-derived deaths → food-supply heuristic) that fell through
  to the cumulative count without applying any deaths whenever the
  timeline was sparse for one side. The agent now ships
  ``army_value`` per ``PlayerStatsEvent`` row (sc2reader's
  authoritative ``minerals_used_active_forces +
  vespene_used_active_forces``) and the SPA chart binds to it
  directly. The derived/heuristic paths are now hard-clamped to
  ``ARMY_FALLBACK_CAP`` so neither can synthesise a vertical spike
  even on legacy uploads.

### Fixed (originally targeted at v0.5.12; PR #159)
- **WarpGate-warped units no longer dropped from the SPA's roster.**
  ``extract_macro_events`` populated ``unit_lifetimes`` only on
  ``UnitBornEvent``, but WarpGate-warped units (Adept, Stalker,
  Sentry, Zealot, Templar) emit ``UnitInitEvent`` + ``UnitDoneEvent``
  and never fire ``UnitBornEvent``. The reference replay had 41
  Adepts warped via WarpGate — every one was missing from the
  composition snapshot. The extractor now accepts EITHER
  ``UnitBornEvent`` OR ``UnitDoneEvent`` as the canonical "alive"
  tick for non-building units, deduped by uid.
- **``_clean_building_name`` no longer corrupts ``"Zergling"``.**
  The helper used a global ``raw_name.replace("Zerg", "")`` —
  ``"Zergling"`` literally starts with the substring ``"Zerg"`` so
  the prefix was eaten and the name became ``"ling"``, falling
  out of every downstream lookup. Same bug corrupted
  ``"SprayZerg"`` → ``"Spray"`` and ``"SupplyDepotLowered"`` →
  ``"SupplyDepoted"``. The prefix-strip now requires a CamelCase
  boundary; ``"Zergling"`` and ``"SprayZerg"`` preserved while
  legacy ``"ZergHatchery"`` still folds to ``"Hatchery"``.

### Fixed (PR #160)
- **Overlords are now counted in the alive roster.** sc2reader's
  ``army_value`` (which the SPA chart binds to) includes Overlord
  supply cost and so does sc2replaystats's Army Value chart.
  Pre-fix, ``Overlord`` was in ``SKIP_UNITS`` so the roster's
  Σ(unit_cost × count) drifted ~100/Overlord below the chart's
  army number for every Zerg game. Removing the skip makes chart
  and roster agree.
- **Overseer (and any morph-from-supply unit) now appears.** With
  Overlord tracked, the existing UnitTypeChange rename path handles
  Overlord → OverlordCocoon → Overseer automatically. A
  defence-in-depth ``elif`` was added so any future morph chain
  whose parent is in SKIP_UNITS but whose target is army-relevant
  surfaces in the timeline.
- **Ability/projectile "units" skipped from the roster.** Reaper
  ``KD8Charge``, Sentry ``ForceField``, Oracle ``OracleStasisTrap``,
  and Disruptor ``DisruptorPhased`` (Purification Nova projectile)
  all fire ``UnitBornEvent`` with a player pid but have no
  meaningful cost-catalog entry. Added all four to ``SKIP_UNITS``
  so they no longer pollute the Macro Breakdown roster as
  broken-icon chips.
- **Building stance forms (``SporeCrawlerUprooted``,
  ``CommandCenterFlying``, etc.) can't leak in via morph creation.**
  The new morph-creation handler in the UnitTypeChange branch now
  rejects names ending in ``Uprooted`` / ``Flying`` / ``Lowered``
  AND any uid already in the building-lifetimes tracker, so the
  airborne/uprooted form of a building can't show up as a "unit".

### Re-import note
- Re-import (or click Recompute on the Macro Breakdown panel) on any
  replay extracted by an earlier agent to pick up the new
  ``army_value`` field, the alive-Adept tracking, and the corrected
  Zergling / Overlord / Overseer roster contents. Legacy uploads
  keep rendering through the SPA's clamped derived path — no
  vertical spike, but the absolute army number stays an
  approximation until re-uploaded.

## 0.5.10

### Fixed
- **Build classification no longer flips on Sentry hallucinations.** A
  Sentry's Hallucination ability spawns Phoenix / VoidRay / HighTemplar
  / Archon / Immortal / Colossus / WarpPrism events that look identical
  to real production in the replay event log. The classifier was
  therefore mis-tagging 2-base Charge / Templar PvT games as
  `PvT - Phoenix Opener` or `PvT - Phoenix into Robo` whenever the
  opponent's Sentry tossed a single hallucinated Phoenix.
  Every pre-built build now requires its tech-structure prerequisite
  (Phoenix → Stargate, HighTemplar → Templar Archives,
  Carrier/Tempest/Mothership → Stargate + Fleet Beacon,
  Colossus/Disruptor → Robotics Facility + Robotics Bay, etc.). A unit
  only counts toward classification when at least one prerequisite
  alternative was *started* before the unit appeared. The structure
  does not need to still be standing — a Stargate killed at 5:00 still
  qualifies a Phoenix at 7:00, since the construction event lives in
  the event log permanently.
  Re-process affected replays after upgrading: re-import via the agent
  to overwrite the stored `myBuild` value with the freshly-computed
  classification.

## 0.5.9

### Fixed
- **Sync date range filter now takes effect IMMEDIATELY on Save.**
  Previously, already-queued uploads continued to fly out for up to
  ~30 seconds after a filter change, and watchdog FS events could slip
  through during the watcher's 10-second poll window. The runner now
  (a) drops queued uploads outside the new window via the new
  `UploadQueue.drain_outside_filter()`, (b) triggers an immediate
  watcher sweep via `ReplayWatcher.request_immediate_sweep()`,
  (c) re-evaluates previously-filtered replays against the new window,
  all before `save_state()` commits to disk so the on-disk state never
  diverges from the in-memory state on a partial-Save crash. The
  upload queue itself now re-checks the filter at the moment of the
  network call as defense-in-depth, so a job that beat the runner's
  drain (worker had already pulled it off the queue mid-batch) is
  still skipped before paying the HTTPS round-trip.
- The runner used to gate its post-Save `request_full_resync()` call
  on `cleared_filtered > 0`. A user transitioning from "All time" to
  "Current season" on a fresh-ish state has zero "filtered" entries
  to clear, so the resync ping never fired and the watcher only
  noticed the new filter ~10 seconds later on its next periodic
  sweep. Now resync + immediate-sweep are unconditional on every
  filter change.
- `save_state` previously ran BEFORE the filtered-entries cleanup
  loop, so the in-memory state and the disk state diverged for the
  rest of the runner's lifetime. On agent restart the stale
  "filtered" entries reloaded from disk and were never re-evaluated.
  Now `save_state` runs ONCE per Save click, after every in-memory
  mutation completes.

### Added
- `UploadQueue.drain_outside_filter() -> int` walks the queue and
  drops every job whose `game.date_iso` falls outside the active
  sync filter, returning the count dropped. Re-enqueues survivors in
  their original submission order. Persists `state.uploaded` once
  atomically if anything was dropped. Surfaces drops via the
  existing `_on_failure` callback (with a new `_FilteredOutError`
  sentinel exception) so the GUI's Recent uploads feed shows
  filter-drops alongside transport / rejection failures.
- `ReplayWatcher.request_immediate_sweep()` runs one extra sweep on
  a daemon thread without waiting for the periodic poll. Spawns a
  fresh thread per call; safe to call repeatedly because the
  watcher's `_inflight` set + `state.uploaded` dedupe prevent
  doubled work, and the new `_roots_lock` serialises concurrent
  rediscovery passes.
- `GuiUI.show_settings_status(msg)` lets the runner surface a
  post-Save toast in the Settings tab. The runner uses it to show
  the filter apply summary (active filter label, queued uploads
  dropped, previously-filtered replays re-eligible). Auto-clears
  after 5 seconds via a Qt single-shot timer.
- The dashboard status card now displays the active filter chip
  (e.g. "Watching for replays · Filter: Season 67"). Reads from a
  tracked `_active_filter_label` set on Save (not the live combo
  widget) so an in-progress edit never briefly mislabels the chip.

## 0.5.8

### Added
- **Batch upload + multi-worker upload pipeline.** The watcher's parse
  output now feeds into the cloud's batch endpoint
  (`POST /v1/games {games: [...]}`) instead of one HTTP request per
  game. Default batch size 25, default concurrency 1. With the
  cloud's 120 req/min rate limit that's `1 worker × 2 req/sec ×
  25 games/req = 50 games/sec sustained` — about 25× the v0.5.7
  ceiling on the same rate-limit budget. Configurable via
  `SC2TOOLS_UPLOAD_BATCH_SIZE` and `SC2TOOLS_UPLOAD_CONCURRENCY`
  env vars. Per-game `accepted` / `rejected` arrays in the response
  are mirrored back into `state.uploaded` independently, so a
  partial-success batch (e.g. 23 accept + 2 schema-reject) marks
  each game correctly.
- **Backpressure on `UploadQueue.submit`.** Pre-v0.5.8 the bounded
  queue silently dropped jobs when full. Process-mode parsers
  produce 5–10× faster than the upload thread can drain, so
  ~80% of replays were getting dropped + re-parsed on the next
  sweep, looping indefinitely. The new behaviour blocks the parse
  done-callback thread until the queue has space (5-min safety
  timeout). No data loss.
- **`Retry-After` honored on 429.** When the cloud rate-limits an
  upload, the API client reads the `Retry-After` header (RFC 7231
  integer-seconds form, with HTTP-date fallback) and sleeps that
  long instead of falling through to the 0.5/1/2-second exponential
  backoff. Clamped at 60 s so a buggy / hostile server can't hang
  the agent indefinitely.
- **`Pause` now stops the parser, not just uploads.** Pre-v0.5.8 the
  watcher kept submitting parses in the background while paused;
  process mode made that flood the log even after the user clicked
  Pause expecting silence. Pause now short-circuits both the
  periodic sweep and live watchdog file-create events.
- **Process-pool parse mode is back, default-on, with three guardrails.**
  The watcher's parse executor now picks `ProcessPoolExecutor` by default,
  giving the user's `parse_concurrency` slider real CPU parallelism (≈5×
  wall-clock speedup measured on a 12k-replay backfill — see
  `README.md#parse-pool-modes` for the table). The v0.3.9 attempt at
  this shipped enabled and crashed every PyInstaller-frozen child during
  spawn with `BrokenProcessPool`; v0.3.10 disabled the feature entirely.
  v0.5.8 re-enables it with:
  1. `_parse_in_worker` calls `bootstrap_analyzer_path()` as the FIRST
     thing it does on the child side, unconditionally re-bootstrapping
     the analyzer roots onto the child's `sys.path`. This fixes the
     direct cause of the v0.3.9 incident: the child importing
     `core.sc2_replay_parser` before the parent's `sys.path` mutations
     reached it.
  2. A boot-time synthetic probe in `_probe_process_pool()` spawns one
     child, asks it to import `core.sc2_replay_parser`, and waits 30 s
     for an answer. On any failure the agent logs
     `parse_pool_probe_failed err=<reason>` and falls back to
     `ThreadPoolExecutor` for the rest of the session — no crash, no
     stuck queue.
  3. A runtime catch in `_submit_parse` swaps the live process pool for
     a thread pool if `BrokenProcessPool` ever surfaces mid-session
     (e.g., a worker OOM during an unusually long replay). The replay
     re-submits transparently and the rest of the session continues
     in threading mode.
- New env var `SC2TOOLS_PARSE_USE_PROCESSES`: set to `0`, `false`,
  `off`, or `no` (case-insensitive, whitespace-tolerant) to force
  threading mode and skip the boot probe entirely. Anything else —
  including unset — keeps process mode enabled.
- New log line `parse_pool_mode=process|thread workers=N reason=…`
  emitted exactly once at boot, plus a second one if the runtime
  fallback triggers. Greppable triage signal for support.

### Changed
- `_on_worker_done` now takes the submitted path string as an explicit
  second argument (captured in the `add_done_callback` closure) so the
  inflight set is cleared even when `future.result()` raises. Without
  this a worker crash would orphan the inflight entry and the replay
  would never re-submit on a subsequent sweep. Threading-mode behaviour
  is unchanged.
- `ReplayWatcher.stop()` reads the live executor under `_executor_lock`
  before shutting it down — the runtime fallback can swap it
  mid-session and the previous read would have raced.

### Fixed
- Inflight-set leak when a parse worker raises before producing a
  result tuple. Previously the `finally:` block in `_on_worker_done`
  was unreachable because the early `return` in the `except`
  branch ran first. Now the `finally:` runs unconditionally and uses
  the captured submission path.

### Migration notes
- No state-file schema changes. State written by 0.5.7 loads
  unchanged in 0.5.8.
- The Settings tab's parse-concurrency slider now caps at
  `min(cpu_count, 12)` instead of `cpu_count`. Beyond ~8-12
  parse workers, additional workers just queue up parsed games
  in memory while the upload pipeline drains at its rate-limited
  ceiling — the cap keeps the slider honest. Users with a saved
  `parse_concurrency_override > 12` (e.g. 32 from running the old
  uncapped slider) get auto-clamped to 12 on next agent boot with
  a `parse_concurrency_clamped from=N to=12` log line. Power
  users on a self-hosted cloud API with a higher rate limit can
  bypass the cap entirely via the `SC2TOOLS_PARSE_CONCURRENCY`
  env var.
- If you experience instability on the new default, set
  `SC2TOOLS_PARSE_USE_PROCESSES=0` and please open an issue with the
  `parse_pool_probe_failed` line from `agent.log` so we can debug
  the underlying spawn issue on your install.

