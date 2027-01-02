# Changelog

All notable changes to SC2 Tools are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Windows Agent releases are tagged `agent-vMAJOR.MINOR.PATCH`. The
`agent installer` GitHub Actions workflow builds the Windows installer
from those tags and attaches the `.exe` and `.sha256` to the
corresponding GitHub Release.

## [Unreleased]

### Barcode fingerprints

- A barcode opponent's dossier, and the page of a game against one, now
  have an **Account record from SC2Pulse** card. One line names the best
  fact on record and where it comes from. It opens to everything SC2Pulse
  lists for that exact Battle.net character: a linked pro profile, the
  character's current name, the account's name without its number and the
  account's other characters. It also lists names the character carried in
  uploaded replays. The Opponents page shows the best fact as a small
  chip, in the list, on rival cards, in Rivalries and in the MMR leaders.
  Only you see the card and the chips, and no overlay, chat message or
  export has them. A linked pro's nickname can still appear there as
  **Revealed as**, as before. These are account records, not proof of who
  played, and they do not change the gameplay comparison. For such a
  barcode, the **Ladder context** card leaves the account's other
  characters to this card.

- Live scouting can show **Possible rematch** for a barcode opponent. It
  appears when the name and race are exactly those of your last 1v1
  opponent, and that game ended at most five minutes before this one
  started. In the replays this was measured on, that was the same account
  about 94 times in 100. It is a hint, not an identification, and the
  replay settles it. Otherwise the same line says that it is checking,
  that there is no sign of a rematch, or that it could not check. Only
  your signed-in Today and second-screen pages show it; it never reaches
  an overlay, the Dock, chat or a stream title.

- The website now looks a barcode up by its exact Battle.net character and
  never by name. The old name search could settle on another player with
  the same spelling. Barcodes already in your list are checked about once
  a day, or less often in a very long list. A very old one without an
  SC2Pulse profile is checked when you meet that player again, or when you
  choose **Retry SC2Pulse**. A wrong SC2Pulse profile is replaced, its
  rating and **Revealed as** name go with it, and an older desktop app can
  no longer bring it back. Ratings SC2Pulse gave for the wrong profile are
  taken off your stored games too. A rating that may be the replay's own
  stays. While SC2Pulse is down or busy, this lookup leaves it alone for a
  minute at a time, and **Retry SC2Pulse** says so.

- Fixed rare cases in which a barcode could lose a right rating, or keep
  another character's, because something else changed it at the same
  moment: while **Retry SC2Pulse** or the background check waited for an
  answer, and when a game was hidden, restored or deleted.

- The desktop app's replay lookup asks for the exact character first as
  well. Its older name search now runs only when SC2Pulse's answer cannot
  be read, accepts only the profile with exactly that handle, and stops
  rather than read more than 10 same-named profiles. When SC2Pulse is
  down, busy or refuses, the app waits a minute before it asks again.

- **Revealed as** is no longer taken from an account SC2Pulse hides or a
  character it restricts.

- Once a barcode has been checked, the **Player identity** search offers it
  under its own names and SC2Pulse ID, no longer under another player's.
  Players it had turned into "Unnamed player" get their name back.

- An opponent without a rank this season no longer holds up the ratings of
  the players you met after them.

- **Group same player** no longer puts the name of another account next to
  a barcode on the overlay, the Dock or in live scouting, and never lists a
  barcode there as one of the names. The combined record still shows, and
  your own opponent pages still list every account.

- One rule now decides what counts as a barcode on the website, in the
  API and in the desktop app. Names with a clan tag, an invisible
  character or look-alike letters from another alphabet are recognised
  everywhere.

- The overlay no longer shows the previous game's result on the current
  game when that replay uploads late. A result is attached to the live
  game only when the opponent's name is the same, letter for letter, and
  the replay ended after that game began. Back-to-back barcode opponents
  often share one name, so this happened most with them. A late replay
  also no longer decides the chat prediction of the game after it.

- In the barcode comparison, a suggested profile now carries a **Same
  account** or **Same player record** mark when the link records SC2
  Tools already holds tie it to the barcode. The mark is added after
  ranking. It changes no score, rank or verdict, and a profile without
  it may still be linked.

- The barcode comparison normally no longer suggests a character that an
  uploaded replay shows playing against that barcode, whatever race either
  side played, or one of your own, as seen in your recent desktop uploads.
  Another character of the same player can still appear. A suggested
  profile that has since been removed or hidden no longer counts as
  compared, so it can no longer hold back **No close match in the replay
  database**.

- When a profile is removed after a report, the barcode comparison no
  longer shows earlier or linked names for any character known to be on
  the same Battle.net account. Channel links that only the account leads
  to are left out too, and so are recordings found through SC2Pulse and
  every recording of a barcode's side of a game. The same goes for an
  account SC2Pulse hides or that has a character it restricts, except that
  names from the barcode's own replays still show. A shared replay page
  never shows a recording of a barcode's side.

- Only signed-in players get a channel that is listed for another character
  of an opponent's account. Without a sign-in, a channel is given only for
  the exact character it is listed for.

- Arcade quizzes that ask you to pick or rank opponents no longer offer
  barcodes you could not tell apart. A barcode with a **Revealed as** or
  **Confirmed as** name takes part under that name.

- Opening an Identity link keeps the search running while other dossier
  panels load. If the browser reconnects during a search, it can rejoin
  that comparison. Large searches also reuse shared gameplay calculations.

- Opening a barcode from the opponent list or following an Identity link
  now starts the comparison while the dossier loads. The server prepares
  the scoring data in advance and checks name history alongside gameplay.
  Every eligible same-race profile still participates in the search.

- SC2 Tools prepares fingerprints for all three races in the background
  and saves them across server restarts. New or changed replays update
  the affected characters. Repeat comparisons reuse unchanged gameplay
  scores and recheck the current evidence before showing names.

- Site-wide searches show when a race is queued and how many profiles
  are ready. The server reuses unchanged profiles on refresh and gives
  the page time to collect completed results before the next race builds.

- Verified regional profiles share one place in the ranking. If the two
  leading profiles may belong to one player, the comparison shows the
  control groups they share and the gap to the next alternative.

- The Identity tab and Live scouting show all readable names recorded for
  a barcode, with UTC replay dates and game counts. Names on linked characters
  appear separately. Fingerprinting still runs, and shared names are highlighted
  without changing the gameplay ranking.
- **Compare evidence** now opens and closes all candidate details together,
  including the shortlist similarities and behavioral contrasts. Play style
  explains how the player divided actions during minutes 2–5 and 5–10.
- Close barcode matches can gain up to one ranking point when historical
  ladder MMR and replay dates line up in the same region. Expand the
  evidence to see the bonus. This uses existing replays.

- Barcode searches show the number of eligible same-race profiles across
  SC2 Tools. If every match is weak, you can still review the five nearest
  profiles. The Identity tab explains when another account is unlikely to
  be recognizable in the replay database.
- Reduced server memory use during replay comparisons. While the database
  index is being prepared, barcode searches wait and retry automatically.
  An interrupted search no longer produces a ranking from personal history
  alone. These changes use existing replay data and need no agent update.

- Open an unresolved named opponent and select **Possible aliases** to
  compare their gameplay with same-race profiles. The dossier separates
  names recorded on that character from close matches on other characters.
  The check runs on demand and never links accounts or changes Live.
- The database search now ranks mechanics first, then compares close
  candidates by opening build order and timing against the same race,
  play style after two minutes, command choices and hotkey preset.
  The dossier shows these similarities and the matchup sample counts.
- Profiles with a median speed difference of at least 200 APM are
  excluded before ranking when both sides have comparable measurements
  from at least two minutes of play. The search reports the exclusion count.
- Nearly idle games no longer affect fingerprint comparisons. Short games
  with active group use or camera saves still count. When only inactive
  games are available, the dossier asks for more gameplay.
- A player who changes group numbers can still stand out. The comparison
  shows how quickly they assigned the same unit to three groups and which
  camera locations they saved first. A unique match can bring a player
  into the shortlist. Live withholds a name when this evidence appears.
- Opponent scouting checks for a previous name on the exact character,
  then builds a gameplay fingerprint for unresolved barcodes. It compares
  that fingerprint with every eligible named profile of the same race.
- Compare unit and building assignments, first assignment times, camera
  saves and changes in control groups. See which assignments are unusual
  for the race. A [background job](docs/barcode-backfill.md) recovers later
  changes from existing backups. No Agent update or library re-sync is required.
- Improved spacing in narrow panels. Screens per minute, selections per
  minute, queued command share and camera hotkey saves now have distinct
  labels and sample counts.
- Barcode routines show which assignments, camera saves and group changes
  happened together, and how many same-race profiles share them. Existing
  backups can verify one unit in several groups simultaneously.
- Rare, recurring setups now contribute to the full ranking before the
  shortlist is selected. The comparison shows the hotkey preset category
  when recorded. A custom preset does not reveal individual key bindings.
- Scouting leads require agreement between full-history and recent
  gameplay comparisons. [Cross-account tests](docs/barcode-identity-review.md)
  found 35 first-place matches and 37 top-five matches in 41 ranked
  barcodes. One additional case had too little activity to rank.
- For a single short game with a verified opening, compare the first
  actions and camera timing. This additional evidence can change the
  candidate list but cannot trigger a live lead.

### Replay library

- A connected desktop Agent can finish a library re-sync even if it takes
  several days. The 24-hour wait applies to starting another run. Only one
  run can be active per account.

### Humdingers

- Humdingers, the browser RPG the site's creator is making as a spiritual
  successor to EarthBound and Mother 3, is playable with a free account at
  `/play/humdingers`, on phones (with touch controls) and
  on desktops. The home page features it right after the hero, the Arcade
  tab links to it above its sections, and What's New has an entry that
  sends each signed-in user one notification about it. The game is one
  static file of about 10 MB. See ADR 0101.
- Humdingers saves follow the player's account. `/play/humdingers` is now a
  signed-in page that runs the game full screen and copies each save to the
  account, so players can carry on from another device; account export and
  deletion include the saves. Admins see anonymous daily plays and play time
  under Admin → Insights → Humdingers. The home-page and Arcade cards show two
  gameplay screenshots. See ADR 0102.
- Admin → Insights → Humdingers now lists the players by name (profile display
  name, BattleTag and email), with each player's sessions, active play time,
  last play, furthest chapter and in-game play time from their saves; a
  player's session count opens their individual sessions. The game page keeps
  each visit with the account as a play session for 90 days, exported and
  deleted with the account, and the privacy policy says so; a What's New
  entry links to the policy's Humdingers section. The home-page Humdingers
  card moved down, after "Everything included". See ADR 0103.

### Agent release notes

- The changelog page and the Agent RSS feed now show a new desktop agent
  release within about 20 minutes of it being published on GitHub, without a
  website update. Notes for a version still being prepared stay hidden,
  including while GitHub can't be reached. See ADR 0100.

### Replay and stream tools

- Between-game ad breaks: after a game you played is uploaded, SC2 Tools can
  ask Twitch to run one ad break, so ads land between games instead of in the
  middle of one. The Stream Dock shows a countdown while a break is starting
  or running, then says when you are clear to queue. You choose the length,
  the wait after the game and the shortest gap between breaks in Settings.
  Twitch authorization and server enablement (`TWITCH_ADS_ENABLED`) are
  required, and Twitch runs ad breaks only for Affiliate and Partner channels.
- Unit Tier Lists adds recorded matchup rankings, shareable personal rankings
  and image export.
- The Fight Calculator has been retired. Its old link opens the Tools directory.
- Stream Dock can show and download automatic Twitch clips, and streamers can
  opt in to the public Clip Wall. Twitch authorization and server enablement
  are required.
- Kick reward actions share the Twitch mapping workflow, with a separate Kick
  connection and server switch.
- The landing page marks the Twitch and Kick Live directory as available.
- The Clip Wall can check availability while signed out, and the Stream Dock
  can list and download clips with its own token.
- The Tools menu, mobile navigation, footer and search link to Unit Tier Lists,
  Live streams and Clip Wall. The Tools directory guides players to
  the desktop replay tools, and Stream Dock links to the Clip Wall.

### Design

- The website and the desktop agent have a new look, Command Glass: deep tonal
  surfaces with a faint top light, thin hairline edges instead of heavy
  outlines, soft layered shadows, frosted-glass navigation, dialogs and
  menus, and a cyan-to-violet accent reserved for highlights. One typeface
  is used throughout, corners are softer, and motion is quicker and calmer
  (it still follows the reduced-motion setting). Every page, control and
  shortcut works as before.
- Text fields, selects and switches keep a clearly visible edge (3:1), while
  dividers and card edges are now subtle. The phone tab bar now spans tablets
  properly, and the More sheet shows the analysis sections as a grid.
- Pages load one font file instead of two.

### Trends

- Verified MMR (Net MMR by matchup and its opponent table) works again for
  long histories. On Atlas Flex an in-memory sort is capped at 32 MB with no
  disk spill, and pairing each game with the next one sorted the player's
  whole history in memory, which failed at about 14,000 games. A new games
  index (`net_mmr_window`) now supplies that order. The opponent table and
  MMR progression no longer sort a whole history at all. Results are
  unchanged. See ADR 0096.
- Session momentum (post-win and post-loss win rates and win rate by game
  number) works again for long histories. It sorted the whole history four
  times by a large composite key and needed 70 MB for the largest one. A new
  games index (`momentum_order`) now supplies its order, and two windows
  replace the four sorts. Results are unchanged.
- Admin Global Trends' Net MMR opponent table again names an opponent from
  the greater account's row when two kept games of one replay tie. A stored
  account handle equal to the literal `__missing_account__` no longer pairs
  with games that have no handle.

### Hosting costs

- The database now runs on MongoDB Atlas Flex instead of a dedicated M10, so
  the landing page, donate page and admin infrastructure view show Flex
  pricing: the live run rate measured from the cluster's first billed hour to
  its last, kept within Flex's range for the billing cycle (and the page says
  when the base price or cap set it), an $8 Flex base price while new charges
  are still posting, and SC2 Tools data plus indexes against Flex's 5 GB
  allowance. The admin view totals storage over every database on the
  cluster, because Flex counts them all, and flags charges still posting for
  the project's other clusters. The admin backup card and the privacy page's
  retention line read Flex's daily snapshots (last 8 kept) once
  `ATLAS_CLUSTER_NAME` names the Flex cluster, which happens only after the
  old M10 and its snapshots are deleted. See ADR 0095.
- Admin Global Trends loads on Atlas Flex. Flex caps an in-memory sort at
  32 MB and cannot spill to disk, and building the shared player history
  sorted every game (about 225 MB). The build now inserts each eligible game
  once and removes duplicate uploads in two index-ordered passes, keeping the
  same rows as before. MMR progression no longer sorts every eligible game,
  and no Global Trends query asks for disk use.
- Admin Global Trends' Momentum and Net MMR (by matchup and by opponent)
  cards work again for the whole platform on Atlas Flex. Each sorted the
  whole player history in memory, momentum about 530 MB per sort. The
  history now stores momentum's session keys and has two indexes that supply
  every window's order, so no card sorts the history. The opponent table
  also holds about 40% less in memory per opponent. Results are unchanged.
  See ADR 0098.

### Device sign-in during database outages

- Keep the desktop app linked when the API can't reach its database. A device
  token that can't be checked because the database read failed now gets 503
  with `Retry-After: 5` instead of 401, so the app retries instead of treating
  the token as revoked and asking you to link your PC again. Unknown and
  revoked tokens still get 401. Website sign-ins get the same 503 when their
  account lookup fails, and the error log records only the database failure's
  type, never the token or its hash.
- Stop live connections from passing raw errors back when sign-in fails. The
  desktop app, overlays and the website's live updates now get a fixed code
  (`auth_unavailable` while the database is unreachable, `auth_failed` for a
  rejected website sign-in, `internal_error` for anything unexpected) instead
  of the database or Clerk error text, which could name the database host.
  Unexpected handshake failures are reported to error tracking instead.

### Website navigation

- Find SC2 Daily, Match Rooms, the balance tools, Wrapped, and Replay Career
  from Tools on the homepage and site menu, and Explore tools in the dashboard.
- Daily Scout has been retired. Its old link opens the Arcade.

### Coaching Content Studio

- Create guided notes, voice memos, videos, annotated screenshots, replay
  feedback, and practice PDFs on student shelves. Content Studio keeps its
  own revision-checked backup and restore history.

### Coaching Locker shelf

- Open the React Locker Shelf to review student feedback, manage reusable
  resources and restore the previous Shelf version. Classic remains
  available during the staged rollout.

### Replay camera and mechanics

- Choose Add camera data in Re-analysis to backfill older games, and open
  whole-replay attention from a section without camera samples.

- Follow either player's recorded camera and open Camera attention to see
  where that player looked in the loaded replay section.
- Open Units for recorded losses, credited kills, trades and lifespans. The
  Mechanics card shows control-group and camera habits, with trends in Macro.
- Build orders show measured supply where the replay captured it at the step.
  Re-analyze older games from Settings → Backups & data after updating the
  desktop app.

### Admin dashboard triage

- See queues that need attention, open the relevant review or activity page,
  and compare recent signups, download clicks and first agent connections.
  Inspect sortable database storage details in Infrastructure.

### Admin analysis

- Compare two players' build orders, armies and buildings at the same
  point in a replay. Team games show both lineups and let you choose any
  two players. Older uploads that combined several players' steps need
  the updated desktop agent to reprocess the original replay.

- Apply Global Trends game and player filters together, remove individual
  filters from the chart header, and save private cohorts or copy a link
  for another administrator.

### Overlay layout

- Arrange, scale and layer All-in-one widgets on separate landscape and vertical
  canvases. The live overlay profile updates connected sources when you save.
  Dedicated widget sources keep their own OBS positioning.

### Randomizer challenge

- Opt in to a desktop draw for eligible one-on-one games without a connected
  randomizer source. Declare the saved pick, reroll once, or dismiss the card.
- See private rolls, matching check-ins and pool completion in Settings and
  Practice. Reset challenge progress while keeping your replays and builds.

### Twitch Channel Points rewards

- Map Twitch rewards to Studio actions with per-viewer cooldowns and an activity log. Rewards created through SC2 Tools can opt into automatic fulfillment or refunds.

### Practice targets and reports

- Edit checkpoints for a private Ghost target and count a graded game toward
  the daily practice quest.
- Use a saved timezone for the weekly report and share an aggregate image.
  Notification settings let you choose which events reach each channel.
- Account exports can include the active coaching calendar secret after you
  sign in and create a link with encrypted recovery available.
- View finished streams and open game moments in the VOD when timestamps are
  available. Public stream pages require a separate sharing choice.

### Public replay discovery

- The landing page shows recent public activity when data is available.
  Guide pages can compare openers and Instant Analysis includes more of the
  replay report.
- Public player pages show overview, archive and share controls. Shared replay
  previews show a short card before sign-in, and original replay downloads
  honor the player's current sharing preference.
- Shared replay segments keep private storage identifiers out of their URLs
  and recheck access before a segment is returned.

### Replay and account fixes

- Keep the opponent scouting brief and replay history aligned with dossier
  selections, and count legacy win and loss labels consistently.
- Include personal goals in account exports and measure edited goals against
  the latest criteria before announcing completion.
- Keep re-analysis progress tied to the desktop and batch that received
  the work. Reject late outcomes once a batch is sent again.
- Record map replay clips on more browsers and keep Cancel available while
  a video finishes encoding.
- Find the most recent game in the selected matchup when comparing games.
- Accept either opponent identity used in Map Intel and keep opponent IDs
  out of the heatmap request logs.
- Keep game-note counts, public build save totals and library import limits
  accurate when requests overlap.
- Post a reviewed battle-report excerpt and link to a configured Discord
  channel. Pending posts respect updated sharing and channel settings.
- The desktop agent knows which Battle.net server you play on, from your own
  handle in your newest game. A live opponent whose name exists on several
  servers is now looked up on yours instead of being skipped. The running
  game does not say which server it is on, so your first game after a switch
  is still looked up on the old server. Once that game is uploaded, the agent
  uses the new one. Ships with the next desktop release.

### Settings and donations

- Set motion, text size, density, number and date formats, and the first day
  of the week in Settings. Appearance follows your account across browsers.
- Use one Save bar for each Settings tab. Retry failed settings and keep
  successfully saved changes. Instant controls apply when you change them.
- Compare recent donation totals with the site's monthly running costs.
  Supporters can choose to appear publicly after review.

### Coaching notifications

- Read booking notices in Sessions or the shared notifications inbox to clear
  the same alert. A newer cancellation remains unread until you see it.

### Trends and arcade fixes

- Put performance ratings on the matchup chart's vertical scale, label game order horizontally, and inspect rolling windows by mouse, touch or keyboard.
- Start each newly generated arcade question with fresh answer state, including Streak Hunter and Closer's Eye. Hide old answers while the next question loads, prevent sticky touch hover colors, and improve Next round button contrast.
- Run the Arcade depth lint in web CI, as the Arcade README already said it did. It now checks only mode files (those that call `registerMode` or export a `Mode`), so the helper files beside Bingo and Two Truths and a Lie no longer fail it. A mode with a missing or unknown `depthTag` still fails it.

### Re-analysis

- Add **Re-analyze games** to Settings → Backups & data. It lists the games an
  older analysis engine labelled (each label-changing release says what
  changed), games missing a macro score and games with no engine version, then
  re-analyzes the chosen group through the desktop agent 100 games at a time,
  with progress, time left, Pause, Resume and Cancel. Games come from the PC
  when the replay is still there, otherwise from your Cloud Replay Archive.
  Requires the next desktop agent release. See
  [Re-analyze old games after an update](https://sc2tools.com/help/reanalyze).
- Show which engine analyzed a game on its page, with a **Re-analyze** link.
- Keep the engine and agent versions the desktop agent reports for each upload.

### Goals

- Set personal goals on the new Goals page: games played, win rate, MMR, macro
  score, SQ, APM or a build to practise, each day, week, month, ladder season
  or one date range in your timezone. Progress fills in from your replays,
  a win rate or average waits for its minimum number of games, and you get one
  notification when a goal is reached. Pin up to three goals to Today.

### League targets

- See where your last 20 ranked games in a matchup sit against your league and
  the next one: SQ, macro score, APM and game length as league bars, natural,
  third, first upgrade and key tech timing gaps, and a season goal estimate,
  at the top of the Macro tab with a short summary on Today. Choose your league
  if your MMR is missing, and open the games below each target.
- A game's SQ now shows its percentile for its league and matchup, such as
  "p38 · Diamond PvZ", where that table has enough games.

### Map replay studio

- Choose whose vision reveals the map replay: both players, you, the opponent
  or no fog (display settings, or press V). One side's view hides enemy units
  outside its sight and keeps scouted enemy structures as dimmed last-seen
  outlines, labelled approximate vision.
- Tap a unit or structure for its details: owner, birth, death, lifetime and
  recorded attacks, with Jump to birth, Jump to death and Follow. Tap again to
  cycle through overlapping units; Esc stops following.
- Make a clip of up to 60 seconds, starting on the nearest fight: WebM (MP4
  where that is what the browser records) or a GIF where video recording is
  unavailable, with speed, size, scoreboard and watermark options. Clips are
  made in your browser and never uploaded. Clips can cross replay section
  boundaries without jumping the live replay clock.

### Compare two games

- Compare two of your games side by side at `/app/compare`: synced workers,
  army, income and supply timelines, a step-by-step build-order diff and
  mechanics. Start from Compare… on a game page, or select two replays in
  Replays.

### Notes and review queue

- Opponent notes are now private unless you turn on **Show on stream**; only
  those notes reach your OBS scouting widget. Notes written before this change
  keep showing on stream, with a one-time explainer, until you change them.
- Tag opponent notes (Cheeser, Proxy, All-in, Macro, Smurf, Off-race, Rival,
  Toxic or your own). Toxic notes are always private. Cheeser is suggested from
  your games, never added for you.
- Let a note follow the player's other linked accounts with **All their
  accounts**; the dossier and your live brief show notes from linked accounts.
- Add private notes at a moment of a replay with **Note at 4:12** or the B key,
  pin them on the map, and jump back from the timeline markers and the notes
  list. Edit, tag, star or delete them, with Undo.
- Mark games **To review** or **Reviewed** with review tags, and filter the
  Replays page by review state, review tag or **Has notes**. Replay search also
  matches your note text.

### Map intel

- Add Map intel heatmaps: on each map in Maps, **Map intel** shows where
  opponents proxy, where your fights happen, where you lose units and where
  you build, over the map itself, with an opponent-race filter. Each
  opponent's dossier adds **Where they proxy / fight on this map** under each
  map. The heat says how many games it is based on (your latest 300 games
  with map positions at most), the top five hot zones are listed in words by
  their nearest base, and a map-wide layer waits for at least three games.
  Private to you.

### Practice log

- Grade every game you play in a matchup with an armed Ghost Build target when
  it uploads, and keep the grade. The new private **Practice log** under Build
  library shows your last 30 grades, a weekly goal, timing for each step, the
  step where you most often fall off and every graded game. **Grade my last 20
  games** grades recent games on request. A game page now shows the grade it
  received when it was played, against the target armed at the time.

### Reports and delivery

- Add a weekly report every Monday morning: games, record by matchup, MMR,
  best and worst map and build, opponents faced and macro, each next to the
  week before. Turn it off or set its time zone in Settings → Preferences →
  Reports.
- Add stream reports. Press **End stream** in the Stream Dock (or play nothing
  for four hours) and a recap of the stream appears in your notifications and
  under Stream reports, with a **Copy Discord summary** button.
- Add phone and browser notifications. Turn them on per device in Settings →
  Preferences, choose what to push, send a test and remove old devices.
- Add coaching session reminders 24 hours and 1 hour before a session, an
  **Add to calendar** button on each booking and a private calendar link you
  can subscribe to, regenerate or turn off.
- Weekly delivery retries interrupted reports without duplicating the bell
  entry or an already delivered Discord recap.
- Discord milestones include a promotion when two consecutive ranked
  replays record a higher league on the same ladder account and race.
- Add **Post to Discord** in Settings → Integrations: ranked results, session
  summaries, the weekly recap and new MMR peaks in your own server's channel.
  Off until you preview the posts and turn a channel on; opponent names stay
  hidden unless you allow them.

### Build library

- Undo a delete for 10 seconds, or restore it from **Recently deleted** for 30
  days. Restored builds come back private; a nightly cleanup removes builds
  deleted more than 30 days ago.
- Keep the last 20 versions of each build. **History** on a build's page
  compares a version with the current one and restores it. Concurrent saves
  and imports record the version each write actually replaced.
- Pin builds to the top, tag them, and filter the library by Mine or Opponent
  captures, Published, race and tags.
- Select many builds to tag, add to the randomizer, publish, unpublish, export
  or delete them at once. Press **/** to search and **n** for a new build.
- Export the library to a .json file and import builds from a file, pasted JSON
  or a share code, choosing to skip, copy or overwrite builds you already have.
  **Copy share code** makes a link that keeps the build in the link's fragment.

### Community builds

- Show how many players saved a build (each account once) and when its author
  last changed it, and sort Community by **Most saved**.
- Mark saved copies with **Author updated** when the author publishes a change.
  **Review update** shows the rule changes; **Apply update** keeps your notes
  and skill level.
- Add **Show my record with this build publicly** to publishing, off by default.

### Game share links

- Share one game by link from its new Share menu, on the game page and on each
  game in Replays. Anyone with the link can open the game's analysis and map
  replay without an account. Opponents are never named, ratings are rounded to
  the nearest 100 and the game is dated to the day.
- Manage share links: copy a link, see how often it was opened, or turn it off,
  which ends access at once. Deleting the game or your account turns its links
  off. Links get a preview card when posted and are kept out of search engines.
- The Share menu also copies links only you can open, one at the replay's
  current moment, and the game's public replay page link. Turning public
  replays on from the menu shows the same explanation as Replays first.
- Share a battle report: a shared game shows its report, written without
  names or ratings, its link preview shows the headline and turning point, and
  Save as image downloads the report as a picture that names no one.
### Build check-ins

- Add **Confirm all suggested (N)** to the check-in queue. It confirms the
  suggested build of each waiting game one at a time with a result per game,
  pauses on sign-in or rate-limit errors and offers a retry of the rest.
- Keep decided games in the queue with **Undo** until it closes. Undo puts the
  game back to waiting with its suggestion and notes, and also reverts an
  opponent build change.
- Pick the opponent's build right in the queue, label the main action
  **Confirm** with the build's name (or **Pick build…** without a suggestion),
  show results as Win, Loss, Tie or Unknown, and link build names to the build
  page or its definition.
- Give the header's check-in chip a 44px touch target without changing its look.

### Admin console

- Guides separates Notes, Videos and Stats runs, restores unsaved notes in the
  browser tab, and shows per-note retry after a partial save. The Notes tab has
  a matchup coverage table and Videos can search and filter the channel list.
- Notifications: mark a single item read or unread from its row, see unread
  counts on each filter chip, mark only the selected type read, and open the
  linked user straight from a signup, install or message. A failed save shows
  Retry instead of failing silently.
- Opponent and global player games: ties and unrecorded results never show as
  losses, the opponent page opens with a head-to-head summary (record, decided
  win rate, average length, top maps, last 10), both pages filter by result and
  map (and by user on the global page), and j/k or the arrow keys move between
  games.
- New Classifier console: see where players' build check-ins disagree with the
  detected label, by matchup and engine version, with sample build orders that
  copy as test fixtures. Rules stay hand-edited.

### Build definitions

- Rules with enough build check-ins now show "Matches N of M player
  corrections" on the Build & Strategy Definitions page. Your corrections help
  improve labels for everyone.

### Coaching Locker roster

- Coaches and admins can open the Locker roster to manage linked accounts,
  display names and focus notes. Roster saves create a local JSON backup
  with a revision-checked restore action.

### Coaching Locker Worksheets

- Open Worksheets from the Locker to create and send drafts, reuse templates,
  annotate screenshots, or submit answers and replay files. Worksheets keeps a
  local backup for revision-checked restore. Classic Locker remains available.

### Coaching sessions and prep digest

- Add "Since last session" to each upcoming coaching session. Coaches see the
  student's ranked 1v1 record and replay details already shared in practice
  assignment evidence. Students see their own eligible 1v1 games and builds
  with links to their game pages. The digest requires active practice sharing.
- Coaches can download an archived assigned replay from its exact digest row.
- Students can separately share built-in check-in labels for future assigned games in session digests.
- Copy a day's hours to the weekdays or to every day, clear a day, and undo
  either for 10 seconds. Empty days offer evening, afternoon and weekend
  presets, and Add hours now continues after the day's last window.
- Add a Google Calendar link beside the .ics download on each upcoming session.
- List past sessions under the upcoming ones, newest first, with cancelled
  sessions marked and, for coaches, each student's session count. Sessions in
  progress stay listed until they end.

### Replay review links and navigation

- Open `#comment-…` links with that comment highlighted, the replay at its
  time and the comment in view, and `?t=5:12` links at that moment with a
  comment started there. Links to removed comments say so.
- Copy a link to any comment, to the moment in the comment box, or to the
  current replay time from Share. Moving through the replay never changes the
  address bar.
- Step through timed comments with Prev and Next, filter the thread by focus
  range, map pins and replies, and keep Top or Timeline order on this device.
- Press N or P for the next or previous comment and C to comment at the
  replay time; ? lists them. Scrolling to a comment respects reduced motion.

### Share cards

- Fix the link printed on every share card. `sc2tools.com/arcade` now leads to
  the no-install analyzer, or to the home page while that is hidden, instead of
  a missing page.
- Stop identifying opponents on Arcade, Season Recap and battle cards. Opponents
  appear as "Rival A" or by race, rating gaps are rounded to the nearest 100 and
  games are dated to the day. Names and exact figures stay in the app.
- Stop copying or downloading a card when the share sheet is dismissed, and say
  whether a card was shared, copied or saved.
- Count delivered share cards by card type and delivery path, with nothing from
  the card itself.

### Analytics privacy

- Stop reporting raw page addresses to Google Analytics as the page of an event,
  for visitors who accepted analytics. Custom events and the events Google's
  script raises on its own (time on page, outbound clicks, downloads, form use)
  now report the same generalized page that page views already did. A game page
  is `/app/game/:gameId` and an opponent page is `/app/opponents/:pulseId`,
  with no ids, names, tabs or filters. The referrer is generalized the same way.
- Pause analytics on admin screens, overlay and dock pages and shared replay
  archives. Moving there from another page used to skip the page view but keep
  measuring clicks and time spent.
- Known gap: two Google Analytics options, Form interactions and Site search,
  read the browser's address themselves. A form's destination and a `?q=` search
  term still reach Google until those two options are switched off in the Google
  Analytics stream settings.

### Agent 0.27.8

- Fixed inflated MMR on the desktop and in live scouting widgets when
  multiple accounts shared a barcode. The Agent skips name searches for
  barcodes and gives a rating from the current match priority.
- The dashboard, overlays and spoken reports withhold unconfirmed barcode
  history. An unknown record no longer appears as a first meeting.

### Agent 0.27.7

- The desktop Agent checks batches of file hashes against the account's
  replay history. It analyzes missing or outdated games and queues missing
  original files separately. The dashboard shows progress and cancellation.
- The API limits each account to one active re-sync and one start per
  24 hours. Interrupted runs can resume on the same device. Regular uploads
  of new games continue. Settings → Backups & data shows account status.
- Admin → Users → Replay library re-sync can authorize one early check
  or full reprocess for any account, including the administrator's own.
  Each approval requires a reason, expires in one hour and is audited.
- The desktop Help panel distinguishes pending checks from unavailable
  diagnostics and explains how to run the checks.

### Agent 0.27.6

- Barcode comparisons now search eligible same-race profiles across the
  replay database. Open an unresolved opponent's dossier to compare control
  groups, camera bookmarks, orders, action timing and opening builds.
  The evidence panel shows how many games support each comparison.
- Live scouting can suggest a player from previous games when the barcode
  account is available and the evidence points to one candidate. Close
  calls stay unnamed. A suggestion never links two accounts automatically.
- Desktop and browser imports collect measurements for both sides of a 1v1.
  Re-sync the desktop library or reimport original files in the browser to
  refresh eligible older games.

### Agent 0.27.5

- Build check-in waits for replay analysis before selecting a suggestion.
  Confirming too early could save a usual build or randomizer roll as a plan
  and hide the detected Blink or Charge opening. You can still choose a build
  or take notes while the replay uploads.
- Check-in suggestions for Stargate builds now require a Stargate in the
  replay. On mobile, replay cards show the detected opening below a different
  planned build.

### Agent 0.27.4

- Replay Librarian's automatic tidying retries a new replay that another
  program has open, such as StarCraft II showing it, for up to an hour instead
  of leaving it unsorted. The Activity log records any replay it skips.

### Agent 0.27.3

- Pro replays adds five 2026 tournament packs and lets you import browser-downloaded
  replay ZIPs into the Agent. Pack listings show when membership is required.

### Agent 0.27.2

- Replay Librarian keeps the newest season first and Short Games last in the
  StarCraft II Replay Browser. It retries temporary Windows sharing errors
  and logs why replays were skipped.

### Agent 0.27.1

- Windows setup replaces the Agent's Qt runtime as a unit during upgrades,
  so an older library cannot keep the main window from opening. Setup
  preserves settings, pairing, and replays.

### Agent 0.27.0

- Navigation is easier with nothing removed. Ctrl+K opens a search that
  jumps to any page, tab or settings section; the sidebar lists each page's
  tabs under it and collapses to a rail of icons; Dashboard has shortcuts to
  the deeper pages. Recent games is now named Replays and reopens on the tab
  used last, and Activity log sits under Help. See ADR 0120.
- Companion shows a row of chips, one for each previous game against the
  selected opponent, with the result, date and the opponent's opening, so a
  player can open any earlier game in one click. Alt+Left and Alt+Right step
  through the games; Alt+PgUp and Alt+PgDn change opponent.

### Agent 0.26.6

- Recent games opens the Watch later folder directly so players can find
  replays sent from the website.

### Agent 0.26.5

- Open in StarCraft now checks for the game executable in the matching
  version folder and reports incomplete installs as missing builds.
- The website uses the published Agent 0.26.4 release when it cannot read
  current release information.

### Agent 0.26.4

- New 1v1 replay analyses include compact fight summaries and timestamps for
  multi-kill moments.
- Open an available replay in StarCraft II from the website or send it to a
  paired PC's Watch later folder. Browse organizer-published tournament replays
  in Recent Games.
- Preview replay renames and folder changes in Replay Librarian. Apply and undo
  a run, or opt in to organizing new synced replays automatically.
- The Replay Librarian journal preserves full Windows file identifiers, and
  the new replay pages link to their help articles.
- Replay Librarian checks the contents before moving a replay and skips files
  that changed after preview even when size and modification time match.

### Agent 0.26.3

- Draft superseded before publishing.

### Agent 0.26.2

- Withdrawn from stable updates after Windows CI found a file-identifier
  overflow in Replay Librarian. Agent 0.26.4 supersedes this release.

### Agent 0.26.1

- Optional **Save an OBS replay-buffer clip** under **After each game** on the
  Streams page: when a game ends with its result known, the agent asks OBS to
  save its replay buffer, files the clip in a `Highlights` folder under a name
  built from the game, and lists it in the Stream Dock's Clips. It never
  starts a stopped buffer; a hint says so instead.

### Agent 0.26.0

- Optional **Set channel tags** and **Set category to StarCraft II** switches
  on the Streams page set your Twitch and Kick tags from the matchup, race and
  league at each game start, keep tags you set by hand, and move the channel
  to StarCraft II only when a game starts under another category.
- Optional **Add a chapter to the OBS recording** marks each game start in a
  Hybrid MP4 recording on OBS 30.2 or newer.
- **Stream Guardian** warns you off-stream, with a silent tray notice and a
  Stream Dock banner, when your microphone stays muted, frames drop, a game
  starts while OBS is neither streaming nor recording, or you stay on a break
  scene long after your last game. Each warning is off until you turn it on.
- The loading card shows the Randomizer's draw as a still: the build's first
  steps and its opening units for every race, or the units alone when only
  **Draw opening units** is on. It repeats the OBS widget's draw for the game.
- The Streams page groups its automatic switches by when they run.
- The check-in cards stop repainting and waking in game: the end card's busy
  bar no longer animates, and overlay click-through no longer checks focus
  while no overlay is open.

### Agent 0.25.11

- Choose **Session**, **Head-to-head**, or **Both** for automatic stream
  titles at game start and after the match syncs. Each record shows labeled
  wins, losses, and win percentage when decided games are available.
  Saved copies of the previous preset switch to **Session**.

### Agent 0.25.10

- The current-match title preset puts your MMR before your opponent, as in
  5321 MMR v Maru. Saved copies of the previous preset pick up the format.

### Agent 0.25.9

- Install now installs at once right after a match or a restart, instead of
  ignoring the click for two minutes. A running match, an OBS stream or
  recording, or a replay capture queues it: the button shows Queued, the card
  says what it is waiting for, and Later cancels it.
- One Install now on the Dashboard: the status checks no longer repeat the
  ready version with a second install button.
- After an update, the relaunched agent reads the settings saved since the
  previous copy started, not the values that copy loaded when it started.
  0.25.9 is itself started by 0.25.8's updater, so it can still carry those
  older values, through restarts and later updates, until the agent is fully
  quit and started again.
- `agent.log` keeps startup, update and warning lines again. A Log level of
  WARNING or ERROR saved in Settings had silently dropped them. Quieter levels
  now run as INFO, and Settings offers INFO and DEBUG.

### Agent 0.25.8

- Lighter saves and loads of `agent.json` on large histories: a save makes
  about a third fewer Windows file calls, and a load parses the file once
  instead of three times.
- Replay capture checks its setting without loading credentials and rereads
  the saved file only after it changes, so waiting for a captured replay's
  upload no longer holds up the uploader's saves.

### Agent 0.25.7

- A new look matching the website (Command Glass) with each race skin's
  identity kept, and a cleaner layout: the sidebar is the one navigation with
  live status on top, pages grouped by purpose, a title and one-line summary on
  every page, and a Dashboard that leads with a status card and its actions.
- The mouse wheel scrolls every page, panel and window, and never changes an
  unfocused dropdown, number box, date, slider or tab on the way.
- Replay folders in Settings show status, path and origin on separate lines
  instead of drawing them on top of each other.

### Agent 0.25.6

- Delete update installers once the new version runs: updates download into
  the agent's own `updates` folder, and the ~230 MB setups earlier versions
  left in `%TEMP%` (55 on one PC, 11.6 GB) are removed, along with partial
  downloads and interrupted-save temp files. Only agent-named files go.
- Closing first-time setup (Esc, the title-bar X or Finish later) no longer
  quits the agent; the status card offers Finish setup.
- Notify once when a health problem first appears (unlinked, startup,
  analyzer, update, OBS sign-in or folders), held while a match runs; the
  tray tooltip names the first problem.
- Retry replays skipped as unreadable once after each agent update, and give
  OneDrive placeholders and files in use three more tries over about 20
  minutes before skipping them.
- Capture crashes locally (`logs\crash.log`, exception hooks and Qt
  warnings), keep a failed save from leaving a timed pause on, and stop
  sc2reader's per-event errors (with player names) from filling the log.

### Agent 0.25.5

- Show your record and win rate against the current opponent on the agent's
  Compact bar and pinned opponent panel instead of dashes. Records matched only
  by display name are marked ≈; barcode names stay hidden (ADR 0097).
- Find the opponent's SC2Pulse account on your own server and send the exact
  account to the cloud when there is exactly one match.
- Keep the pinned opponent panel's text size after skin changes and fit long
  records at the smallest Compact width.

### Streaming reliability and Agent 0.25.4

- Retry stalled TikTok LIVE chat connections and surface relay errors in chat.
- Prevent the OBS build randomizer from drawing on stale snapshots or completed games.
- Show saved automatic title settings and pending changes in Streams.
- Update the replay parser's ability and unit data while preserving existing replay IDs.

### Agent 0.25.3

- Keep Orbital Command landings from appearing as extra upgrades in replay
  build orders. Macro Breakdown also corrects inflated town hall counts from
  older uploads.

### Agent 0.25.2

- Opt in to tray notifications for unread game milestones after playing.
- Turn on weekly report reminders in Agent Settings. The tray waits until play ends and points you to your private Notifications inbox.

### Agent 0.25.1

- Make the Standard Companion window taller so the Scouting report shows more
  of both build orders above the Ghost buttons.

### Agent 0.25.0

- Refresh Streams, menus and dialogs, keep Stream setup reachable at the smallest
  window size, and group native tray actions by purpose. See the
  [before-and-after gallery](docs/images/agent-0.25.0/interface-gallery/README.md).
- Apply the shared Agent theme to floating build check-ins and the Scouting
  report, including a race mark, clearer selected builds and a slimmer frame.
- List the builds from each player's last five games in the floating Scouting
  report and, in short form, on the loading-screen strip: your last five games
  in this matchup and the last five games in your library against the opponent,
  linked accounts included. Each row has your result, the map and how long ago
  it was; fewer than five says how many there are, and a row opens its build
  order. A first meeting says so instead of guessing, and an opponent whose
  account is not confirmed yet is never called one.
- Add **Keep scouting closed on a first meeting**, on by default: a pinned
  report opens only when there is an earlier game against the opponent. The
  Scouting button still opens it.
- The lists reach paired desktop agents only. OBS overlay sources and the spoken
  report receive nothing new.
- Give the main window and its Dashboard a flat, modern look: dark surfaces
  told apart by tone instead of a gradient bezel and nested borders, one type
  scale in the system font, and one style for every button, field, check box,
  tab, table, menu and tooltip.
- Give each skin one accent colour (violet, Protoss gold, Terran steel blue,
  Zerg orange) and a small race mark beside the name; the race border artwork
  stays. Text keeps at least 4.5:1 contrast in every skin.
- Shorten the border animation and skip it while Windows has animation effects
  turned off. Status lights keep their colour after a skin change.
- Say "and" in Help and support and three other labels that Windows drew with
  a gap, and line up the Dashboard's four counts.
- Give Recent games, Activity log, Settings and Help and troubleshooting the
  same flat look, with one page margin and the shared status colours. Activity
  log and Recent games scroll at the smallest window size instead of squeezing
  their controls over one another.
- Build check-in preview buttons wrap to keep Settings usable without
  horizontal scrolling at the smallest window size.
- Pressing Enter or F3 in the Activity log brings the selected match into view.
- Companion, its build selectors and Build Order Ghost share the desktop
  theme, with flat surfaces, clearer headings and each skin's mark and accent.
- Newly analyzed replays include recorded camera tracks, a fuller build log,
  unit trade details, and your own control-group and camera habits.
- Follow a build in the native Practice HUD with a countdown, optional voice,
  and a capture-hidden preview. Move mode supports dragging, resizing, and
  window controls.
- Choose replay folders, initial sync history, and Windows start-up during
  pairing. Settings adds keyboard shortcuts, a section index on wider windows,
  save and revert controls, and a rolling Last 30 days sync range.
- Report verified league changes in enabled Discord channels when ranked 1v1
  replays record the player's league.
- Opt in to desktop randomizer draws without opening an OBS source. Play a
  saved pick, reroll once, or dismiss the loading card.
- Re-analyze requested games from a local replay or a verified Cloud Replay
  Archive copy, and record the engine and agent versions for uploaded games.
- Show the packaged agent version in Windows file properties and reject a
  version mismatch before signing or packaging the executable.

### Agent 0.24.11

- Add an independent game-start title refresh with current opponent, known alias,
  race and head-to-head record/win-rate tokens. Include the map only when the
  live source supplies it. Keep account consent, platform selection and the
  existing post-sync refresh option independent, and cancel stale game work.
  Game-start updates are off by default; turn their Streams checkbox on or off
  and save to control automatic posting. Saving settings never publishes, and
  both options can be turned off even when the current title draft is invalid.
- Let the floating build-versus-build scouting panel receive mouse clicks and
  wheel scrolling over either build order while StarCraft II keeps focus.

### Agent 0.24.10

- Expand complete build names in floating check-ins and the agent's Build selectors,
  including replay-detected choices. Wrap long names above badges and records,
  scroll tall cards, and preserve selections and notes while expanding.
- Show known opponents as `Barcode (aka KnownPlayer)` at loading and after the
  game, including when the optional loading-screen scouting strip is hidden.

### Website hosting usage

- Fetch public activity counts directly from the API and stop polling when those counts are hidden on small app screens. Keep the existing update frequency, same-origin fallback, and same-site requests on local replay-demo surfaces.
- Share successful activity check-ins across open tabs, preserving immediate sign-in and sign-out updates and retries after failures.
- Serve website reachability checks as static responses and prevent the API keepalive worker from repeatedly requesting website or Vercel deployment URLs.

### Agent 0.24.9

- Protect the saved device token and OBS password with Windows CurrentUser storage. Migrate before starting sync, preserve unavailable saved credentials, and require explicit password replacement or removal in OBS Settings. Test connection leaves saved settings unchanged.
- Add Help system checks, Copy support info and reviewed local support bundles with redacted diagnostics and selected logs, separate from private account exports. Retire support results when the linked account or connection changes.
- Add identities and retry one sync skip reason on one linked PC from Settings, with exact owned-account perspective, owner/session fencing and the existing sync range/capture opt-in preserved. Keep explicit native player-name overrides bound to their account across restarts. This release remains unpublished and owner-gated.
- Report current sync queues, skip reasons, unmatched accounts and upload failures to the owner's Sync health card. Keep connection, StarCraft II, OBS, player-name and missing-folder health facts current.
- Explain desktop sync health with one dashboard card, a next step and help for each problem, and Restart agent for startup failures. The tray now matches the card's green, amber, red and paused grey states.
- Use the opponent's current regional season and active race for MMR, and announce one automatic scouting report per game across Companion and OBS, cancelling pending readouts when the match, account or voice permissions change.
- Open the import help article from the import card and skipped lines again, and explain why a Build check-in card preview cannot open. The install help article and download page now name the startup switch as the app does: Run SC2 Tools Agent on Windows startup.

The existing `agent-v0.24.8` tag is retained. Its installer run 41217171109
failed the required signing check; no 0.24.8 installer was published as of
2026-11-03. The unpublished changes are carried forward above. This is source
release preparation, not a signed or published 0.24.9 installer.

### Device credential write coordination

- Bound how often the inactive retained-authentication path checks its authority record: after a check finds no usable grant, it waits 1.8 seconds before checking again. Device authentication still reads the database on every request, and the retained path stays off.
- Keep ordinary account and agent requests usable while device-access changes wait for their coordination checks. The optional retained-authentication path remains inactive.
- Coordinate device pairing, revocation and account erasure through durable database gates. These controls can take a few seconds to finish; uncertain writes keep their reuse scope blocked. Device authentication still reads the database on every request, and the proposed 60-second credential cache remains off.

### Private home-page replay demo

- Retire the old anonymous server replay parser. The home-page demo keeps replay analysis in your browser; unavailable or unsupported configurations offer desktop recovery without an upload fallback.

### History write consistency

- Stamp opponent regions on new games and heal opponent identity links across past games together with the account statistics revision, preserving verified totals and latest-game values. Opponent repairs heal games only while their repair lock is still held.
- Save custom-build definitions and rename their linked game labels together with the account statistics revision, preserving verified totals and latest-game values.
- Commit fresh-ingest saved-build classification labels with the account statistics revision, preserving verified totals, latest-game values and explicit check-in choices.
- Publish completed saved-build reclassification together with the account statistics revision, preserving verified game totals and the latest-game value.
- Keep verified account totals and latest-game values consistent when missing opponent ladder MMR or league metadata is filled in. Existing replay ratings and historical dates stay intact.
- Commit build check-in labels, notes and pending-state changes together with their account statistics revision, preserving verified totals and latest-game values.
- Preserve verified account totals and latest-game values when recomputing macro scores, with the score change and statistics revision committed together. Older statistics keep the existing history-query fallback.
- Reuse verified, maintained game totals and latest-game values in account setup and diagnostics. Older or unsupported records keep the existing history queries, and account preferences share the same account read.
- Maintain game totals and the exact latest-game value during replay ingest, visibility changes, history wipes and restores.
- Keep replay membership changes and statistics invalidation in the same database transaction. History wipes and restores retire older in-flight upload batches, including after their request lease expires.

### Dashboard cache coverage

- Extend optional private revalidation to the matchup win-rate-over-time chart, keyed to the same benchmark snapshot that calculates its rating windows. The cache remains off; the chart keeps its normal behavior while it is off.
- Extend optional private revalidation to the opponent-MMR histogram and its games drill-down. Every in-app write to a player's opponent records, backup restores and account deletion included, now retires that player's cached charts. The cache remains off; both charts keep their normal behavior while it is off.
- Extend optional private revalidation to the random-race summary behind the matchup picker. With the cache on, the summary no longer keeps its own one-minute answer; reuse follows the same per-account revision checks as the other covered charts. The cache remains off; the summary keeps its normal behavior while it is off.
- Extend optional private revalidation to net MMR by matchup and its opponent drill-down. The cache remains off; these routes keep their normal behavior while it is off.
- Extend optional private revalidation to the dashboard's current streak and the Macro tab's report. The cache remains off; these routes keep their normal behavior while it is off.
- Prepare optional private revalidation for Matchups, Maps, Maps by matchup and Build versus strategy using the exact benchmark snapshot that calculates each response. Reuse respects the benchmark's existing one-minute memo. The cache remains off; other mixed-dependency responses remain outside this slice.
- Extend optional private revalidation to the dashboard summary, macro summary, MMR progression and build/strategy mix charts. The cache remains off; these routes keep their normal behavior while it is off.

### Personal chart cache monitoring

- Show whether the personal chart cache is off or enabled in Admin → Infrastructure. Enabled snapshots show process-lifetime observations and cache-accounting bytes; missing reporting stays distinct from Off. The card changes no setting.

### Fixed

- The Companion and OBS overlay now count wins and losses from synced replays across all races when you face a repeat opponent. A late profile lookup can no longer bring back the previous match's score. If the account is uncertain, the Companion marks a name-based record with ≈.
- Base Maps veto suggestions on all matchups by default, because ladder vetoes apply against every opponent race, and rank them by sample-adjusted win rate instead of the lower Wilson bound, which favored vetoing short winning runs. Only maps below your pool average are suggested, so a sparse sample can show fewer suggestions than the veto count and says why. The suggestion now names the matchup it was ranked on.
- Keep the Opponents quick-view selection and phone sort menu in sync. Lost to most highlights its loss ranking, All opponents restores newest first, and the phone menu includes Wins and Losses.
- Keep the mobile Macro timeline and both army compositions at a fixed 50% overview, with full-size timeline controls and a compact header. Remove zoom controls and keep metric choices on one horizontally scrollable row.
- Show ties and unrecorded results accurately in admin opponent and global player game lists and the selected-game detail. Keep result badges readable on selected rows.
- Let backup-health checks finish during API shutdown without calling a missing method, so the remaining cleanup can proceed.
- Wait for Unit Profile's detailed unit history before building its quiz, and offer a retry when that read fails instead of telling established accounts to play more games.
- Show small replay files in B or KB in the home-page demo, including analyzer loading and errors, while keeping the existing MB format for larger files.
- Respect device and page motion reduction in build randomizer reveals, and announce the selected build only after its reveal resolves. Guide legends now offer the likely-range definition, with publishing-floor and trend-arrow explanations in the glossary.
- Keep eliminated randomizer build labels readable while retaining their strike-through and faded icons.
- Stop remaining randomizer chip transitions when reduced motion is selected, including changes while a reveal is playing.
- Keep the full Bingo: Ladder Edition objectives inside their tiles on phones and with larger text. Rows grow to fit longer goals, and long unit names wrap without overlapping neighboring boxes.
- Clear the previous Opponent Bracket Pick highlight when the next round starts, including rounds with the same opponents or answer position.

### Strategies preferences

- Remember your vP, vT, vZ or All selection when you leave Strategies or reopen the site, separately for each signed-in account in the browser. Global opponent-race filters keep their priority without replacing this choice.

### Search and guide discovery

- Open Search from the header, mobile More menu or Ctrl/Cmd K to find pages, settings, Help and public guides. Search respects unsaved settings and keeps recent destinations separate for each signed-in account.
- Find public guides from the guide hub or matchup page, with clear availability and Retry when the guide list cannot load.
- Find your opponents and saved builds by the start of their names in Search. Private results clear when the search or account changes, with full-library links when quick search is unavailable.
- Keep private Search selections subject to unsaved Settings confirmation, and discard expired selections when another search or route opens.

### Today on phones

- Keep Win rate, Active streak, MMR and Games in range cards compact on phones, without stretching them to match the taller session card.

### Sessions and date filters

- Keep Auto-track current season selected when opening Sessions, paging history or returning to Today. Explicit custom dates, pinned seasons and saved views keep their selected ranges.
- Give the current-filter summary a supported accessible label for screen readers.

### Help and recovery shortcuts

- Read the changelog from What changed in the website update prompt or What's new in desktop and mobile Help & support.
- Open Overlay settings directly at Setup from the Stream Dock, including an invalid or replaced link.
- Show a replay-analysis loading layout on shared game pages, and keep the private home-page demo's selected filename, size and Choose another replay recovery visible.

### Build check-in shortcuts

- Add your own build directly beside the replay's classified label in the check-in list. Keep a clearly named Add opponent build action beside the opponent's build.

### Build editor saving

- Save reference build orders filled from replays whose IDs contain player names, map names or separators. Keep the source replay ID private when publishing.
- Identify the exact reference step and field blocking Save, with a Review build order action that brings the editor into view.

### Opponents on phones

- Keep long opponent names and ladder aliases inside the phone screen instead of widening the dossier or clipping the text.
- Fit identity comparison statistics to narrow screens while keeping the dossier sections and table scrolling in place.

### Replay Review reliability

- Keep unfinished reviews and pending actions tied to the signed-in account. Stop a delayed replay download after switching accounts, games or pages.
- Offer Retry when a saved comment's thread cannot refresh. Closing a request immediately removes playback, download and comment controls, and concurrent answer updates cannot reopen or relist a closed or hidden request.
- Keep admin-only Review previews out of browser and shared caches, and preserve origin-dependent CORS headers on public reads.

### Guided tours

- Add short tours of Today, a game breakdown and Overlay settings, with keyboard controls and a phone sheet. Saved completion and skips follow the tour version; Help can replay a tour without resetting progress.
- Wait for visible build check-in cards, open dialogs and fullscreen. Keep the game's sticky navigation and reading position in place, skip unavailable targets and retire interrupted tours safely.
- Keep tour progress separate from setup and suggestion dismissal, and merge each saved tour without overwriting another tour or other onboarding preferences.

### Stream Dock layout

- Put Chat first in the section navigation and default panel order, retaining saved pins and collapsed sections.
- Fit Series scores and correction buttons to narrow OBS docks. Keep long opponent names inside the scoreboard, separate action buttons, and explain the best-of controls with a direct Help link.

### Device liveness

- Reduce background activity writes from desktop app requests while keeping agent heartbeats working.
- Reuse agent status for up to 30 seconds so repeated dashboard loads do less database work. Pairing, new heartbeats and unpairing refresh the status.

### Smaller chart refresh responses

- Prepare conditional refreshes for six personal chart routes when the optional per-user cache is enabled. Unchanged results can reuse their retained browser body after fresh authentication and revision checks.
- Keep ordinary reads available while the optional browser helper loads or reaches its retention limit. The server cache remains disabled by default.

### Session history and reports

- Retire an older current-session response when you manually reset, including when the reset was saved but its response failed.

- Browse complete sessions across midnight, open a session report, and see your current or last session on Today. Activity days filter the output without splitting session membership.
- Review results, played-time/macro samples, build provenance and recorded MMR by account and queued race. Missing or incomparable rating evidence stays visible without an invented change.
- Keep session views and custom Game version filters in Saved Views, with clear stale/context/size recovery and stable chart/game paging.
- Use legible theme-aware race labels in replay tables while keeping unknown race labels distinct.

### One session definition

- Choose when a session ends in Settings → Profile. Your live record, session quizzes and personal Trends share the setting. Auto keeps four hours for overlay accounts and uses 90 minutes otherwise; an exact gap and play across midnight stay connected.

### Trends charts on demand

- Load charts below the first Trends row as they approach the viewport, with explicit Load buttons and usable fallbacks. Keep chart selections and unapplied Explorer controls while scrolling; collapsed groups retain their existing close-and-unmount behavior.
- Highlight the current Trends section during scrolling. Explicit section jumps open and load their destination, while passive scrolling keeps focus, filters and the URL in place.

### Suggested next steps after setup

- Add a Today checklist for your playing and streaming goals, with progress, direct feature links and Help for each suggestion. Keep it separate from the first-import setup checklist.
- Record the first successfully opened private game once per account. Save suggestion dismissal independently, and show a compact What's new link when the selected steps are complete.

### Find a setting

- Search setting names and synonyms above the Settings tabs, with keyboard results and `/` focus outside editable fields. Results use the existing unsaved-changes guard and only navigate; they never run the named action.
- Add stable section links and one On this page navigator to the remaining tabs with at least three available sections, including Notifications and the nested Randomizer controls. Conditional Import and Gateway sections follow the real admitted page.
- Keep drafts in place when a section navigator appears, and discover late sections with a bounded local readiness signal that does not restart a cancelled reveal or move focus.
- Keep disabled Randomizer and Build check-in explanations readable, with accessible labels and keyboard access in previews.

### Settings section navigation

- Keep Overlay setup, widgets, scenes, Build profile, Ghost Build coach and Theme on one page, with the shared Tokens controls addressable above the form.
- Reuse one On this page rail for Overlay and Chat & alerts, with a native section dropdown on phones. Scrolling only updates its highlight; explicit navigation keeps same-tab drafts and the existing guard when leaving a tab.
- Keep older section, Look and Ghost links working, and limit Overlay presence polling to the visible Setup/Widgets area.

### Macro Bank resources

- Compare Total, Minerals or Gas under Bank in the Macro timeline. Show both players' resource breakdown at the inspected time and in the hover card, keeping missing resources unknown.
- Remember the Bank view separately from the selected metric mix. Switching resource views keeps the selected game time and roster in place.
- Improve contrast of the roster Army caption with the same neutral text used by other roster labels.

### Optional personal chart cache

- Add a bounded, opt-in server cache for six personal Trends chart responses, with owner revisions and invalidation for replay, attribution, recompute and history changes. It stays off by default; full API CI and deployment checks remain before an operator enables it.
- Keep existing requests and writes unchanged while disabled. ETags, browser revalidation, broader dashboard caching and local history deltas remain separate work.

### Account activity writes

- Avoid rewriting recent account activity on every page load. Keep the first week-two return recorded even when another visit occurred within five minutes.

### Chat & alerts settings

- Give platforms, chat appearance, alerts, TTS, translation, commands, Stream Dock and the bot their own Chat & alerts tab. Keep OBS sources, widgets, scenes and look in Overlay.
- Share one selected streaming-token manager between the two tabs. Guard token changes while either tab has tracked unsaved edits, and check status before retrying an uncertain token creation.
- Keep older Chat and Dock links working through the unsaved-changes guard, including their destination section. Bound bot saves and retire delayed account or token requests when their owner changes.
- Keep the selected streaming tab's accessible panel present while token status is loading, unavailable or uncertain; private forms still wait for an admitted token.

### Read your stats and measured terms

- Expand the glossary from seven to 40 terms, with searchable formulas, sample limits and plain explanations of missing measurements and different win-rate denominators.
- Add contextual definitions beside the four Macro KPIs and six Opponents table headers, keeping help separate from sorting and saved preferences.
- Explain Today, opponent, macro and build scopes in Reading your stats, including detected versus planned labels and the difference between local today and an overlay session.

### Hosting resource usage

- Stop scheduled website warmups that consume Vercel's server allowance. Keep the existing Render API keepalive and visitor-triggered status checks.

### App and landing action links

- Use the shared action styles for the app's visitor sign-in controls and the landing page's download, browser, dashboard and support links, keeping their destinations and browser rollout choices.
- Let long landing action labels wrap on a phone while keeping the shared keyboard focus styles.

### Analyzer date range

- Default fresh analyzer views and Reset to defaults to Auto-track current season, following the current season catalog while retaining explicitly saved dates and views.

### Macro graph inspection

- Keep the Macro graph in place when selecting a time with a mouse or touch. The selected time and unit roster still update; explicit replay actions continue to open the player.
- Keep game statistics labels and values correctly associated for screen readers.

### Settings groups and compatible links

- Group Settings into Account, Gameplay and Streaming, with descriptions in the desktop sidebar and a Devices link in Account.
- Rename Foundation to Account and Misc to Preferences while keeping old tab and hash links working. Keep unsaved preference and notification edits guarded when switching tabs.
- Ask before the sidebar's Devices link leaves unsaved Settings edits; opening the link in a new tab keeps its normal behavior.

### Header action links

- Use the shared button styles for Sign in, Get started and Open app in the desktop header, retaining their compact size and return-to-page behavior.

### Connected-account confirmation

- Confirm the named Twitch, Kick or YouTube account before disconnecting its notifications and stream controls. Cancel or Escape keeps it connected.
- Retire earlier confirmations and delayed requests when the signed-in account or connection changes; uncertain results require checking status and explicit approval before another attempt.

### Glossary and contextual help foundation

- Browse and search the existing player-identity and verified-MMR definitions A to Z in Help's glossary, with stable term links and full contextual explanations.
- Open keyboard and touch-accessible explanations beside Group same player. Definitions load on explicit open, with bounded loading, retry and shared popover focus handling.

### Mobile site navigation

- Use the shared right Sheet for the site menu, with a consistent title and Close control, the existing home and destination links, and footer theme choices.
- Close and release the menu's scroll lock when the desktop navigation becomes available; shared focus handling respects newer dialogs and returns to the opener.

### Notification panel

- Keep the bell panel within the viewport using the shared nonmodal Popover. Escape returns to the bell, outside clicks preserve the clicked control's focus, and a newer dialog receives Escape first.
- Preserve fresh-list entry focus, unread styling, pagination and read acknowledgements while removing duplicate overlay handlers.
- Keep focus in a newer dialog when notification loading finishes, and focus cached error headings after the panel becomes visible on reopen.

### Replay sharing and copy recovery

- Keep replay links available in a selected-text dialog when automatic copying is unavailable. Cancelling a device's native share sheet stays a quiet cancellation.
- Check fresh sharing status before consent or copying, and offer a status check after an interrupted update. Retire delayed account, archive and player actions when their context changes.

### Build dialogs

- Use the shared dialog for build dossiers and saved-build loading or error states, with keyboard focus containment, a 44px Close control and focus return.
- Bound saved-build loads, offer Retry after failure, and retire earlier account, build and retry responses before showing private editor data.
- Keep the build menu in its parent dialog's focus domain so Escape closes the menu first and actions retain their editor handoff.
- Return to the build library after retrying an editor load, restore the Practice trigger after closing its choices, and keep empty composition tabs and rule controls accessible.

### Copy public build and definition links

- Keep a selected link available when clipboard permission is denied or takes too long: in a shared dialog for Community links, or below a definition's heading. Done or Escape returns to the copy control, and retry stays available.
- Retire delayed copy results when the public build address changes or its definition leaves the catalog view.

### Browser report sharing and examples

- Choose which aggregate report rows to share as a PNG or text, with player identities omitted. See a real anonymized sample before adding replays, and follow detected openers to published matchup guides.
- Recover from unavailable or delayed clipboard access with selected report text that can be copied manually.

### More navigation

- Use the shared bottom Sheet for phone More navigation, preserving theme choices, keyboard focus, report handoff and responsive dismissal.
- Keep focus in an underlying dialog when Appearance closes; ordinary account-menu dismissal still returns to the account control.

### Replay and Trends inspection

- Move Macro Breakdown's Change build control below the macro feedback, after What you did well.
- Highlight the selected rolling matchup-rating window and show its game range, ending date and rating coverage. The overall sample estimate remains visible while inspecting individual windows.

### Public player pages

- Choose an explicit public player page and optional recent form, MMR, channels, season and map sections in Settings → Profile. Turning the profile off hides it even when named Community builds remain published; replay sharing keeps its own switch.
- Use one player address for Overview, Builds, shared Replays and Reviews. Older profile and author links resolve directly to the canonical page, while private profiles stay private.
- Copy public channel-panel images in two sizes and themes. Disabled or unavailable profiles return a neutral image, and public pages and images check visibility on each request.

### Chart comparisons and data tables

- Bring the selected MMR, macro and head-to-head charts onto shared theme-aware colors and 12px axis labels. Tooltips follow Light, Dark and scoped replay colors.
- Compare MMR and macro-score bands on one percentage scale with separate game counts; preserve existing filters, rate denominators and game drilldowns.
- Add same-data table views, readable summaries and hollow/dim sample cues below 20 decided results, or 20 measured games for mechanics averages. Existing missing-data gaps and reduced-motion behavior remain explicit.

### Analyzer filters

- Use shared filter popovers with viewport bounds, keyboard dismissal and focus return. Phone filters stay in a bottom sheet; closing a date or length picker leaves that editor open.

### Appearance and accessibility

- Choose Light, Dark or System from appearance controls. System follows device changes and keeps the browser's colour in sync; existing saved choices remain supported.
- Improve shared text, control and selected-state contrast in both themes. Public-page checks cover serious accessibility findings across phone, tablet and desktop sizes; keyboard navigation and a public accessibility guide explain current support and limits.

### Agent 0.24.7

- Package the PvT DT Rush priority fix, seven-minute PvZ air-opening rules and in-game scouting close/minimize controls for desktop users.
- Include recorded scouting confidence and linked-account names, plus updated Ghost/OBS guidance. Existing replay labels can be refreshed with Recompute analysis after updating.

### Opponent list columns

- Choose latest replay download, map/result, your and the opponent's build, recorded build-order links/dates, game lengths, your macro breakdown/averages and scouting notes. Matching game filters and measured sample counts apply; incomplete build-order dates stay unknown or marked Latest known.
- Save opponent column and sort choices immediately in this browser so returning to the page or starting a later session keeps them. Selected details also appear in phone cards, and optional summary fields are available in CSV exports.
- Cancel replay downloads when the account or replay source changes, and allow retry after a bounded wait.

### Fixed

- Recognize early PvT ground Dark Templar openings as DT Rush before later Charge or Blink follow-ups. An early Dark Shrine excludes Charge-first labels, while a proven Robo and Warp Prism drop retains DT Drop priority.
- Replace the broken status link with a public website and API reachability page, with separate results, timestamps and manual refresh. The status page works without signing in.
- The desktop scouting report's X and minimize buttons now work while StarCraft II has focus, alongside the scouting icon. Other report content continues to pass game clicks through.

### Opponent page position

- Keep your reading position when recorded compositions finish loading. Active phase and section chips scroll only within their own horizontal strips; section links still navigate when selected.

### Reference build orders
- Write, paste or capture a bounded reference plan in the rich build editor,
  separately from the rules that classify replays. Supply-only steps keep an
  unknown clock; unknown action names stay visible and saveable.
- Reorder and edit steps, fold repeated army actions, copy text or Markdown,
  download .txt, and practise usable timed actions. Community copies retain the
  reference plan while private source replay IDs stay private.

### Agent 0.24.6 and Randomizer game-start performance
- Build scouting timelines and load their icons when the relevant view opens,
  avoiding full hidden-history hydration in Compact or hidden Companion windows.
- Bound the OBS Randomizer's motion simulations to 12 visual contenders and
  30 FPS, retaining the complete weighted selection pool, chosen result, reveal
  timing, sound and voice. Keep movement speed independent of refresh rate.
- Avoid repeated native overlay checks for unchanged windows and focus, with
  periodic and window-event recovery of click-through styles.
- Pause queued historical uploads during matches when game-time import pausing
  is enabled, while keeping fresh replay priority and queued history intact.
  Bound fresh-replay overflow to eight pending jobs during large backlogs.

### Added
- Signing in returns you to the public page you were viewing. Setup keeps that destination, and a recent Save, vote or Practice choice can finish when you return to the original page.
- Change or clear your planned build directly from Macro Breakdown, in both the score popup and the full game page. The game header and other check-in views stay in sync.
- Create builds from a replay, a detected label or a blank draft in one rich editor. The first-run library also links Community copies; searchable race-aware action pickers show friendly names, proxy eligibility and unknown-action errors.
- Configure optional Twitch Predictions and live-game stream markers with separate permissions, explicit opt-ins and confirmed Dock controls. A separate server gate defaults off; current desktop telemetry cannot prove ranked queue status, so automatic Predictions remain unavailable.
- When browser analysis is available, the home-page demo reads one replay locally, opens either player's real build order and offers recovery without uploading the replay. The analyzer warms up on intent, with the existing server demo retained during the rollout compatibility window.
- Opt in to nine recorded ladder achievements in Event alerts, with per-moment visuals and sounds, local tests, clip timestamps and optional posts through an already connected bot. Supporter alerts keep priority; replay starting MMR and confirmed league evidence remain explicit.
- Chat commands now share saved aliases, availability and cooldowns across the Twitch bot, Nightbot and on-stream answers. New commands show recorded daily and season stats, recent opponent meetings, prediction leaders and stream-session uptime; owners can add bounded plain-text custom replies with supported variables.
- Analyzer tables now support keyboard build opening, global matchup chips, a matchup-scoped heatmap and a Strategy games sheet that stays open as filters change. CSV exports save the displayed Builds, Strategy pairs, Matchups, Maps and pool cells with their scope and local date.
- Live scouting on Today and a large second-screen page reuse your recorded opponent history, with bounded opening counts, recent replay links and an exact-account note popover. The Stream Dock Scout view omits private notes and replay/account actions.
- Ghost practice assignments now sync to your account, with Practice actions on build and guide pages, a quick-disarm chip, explicit browser migration and a permanent OBS coach URL. Legacy Ghost links remain compatible; native Companion controls stay separate.
- Analyzer links keep section searches, replay controls and pages, Strategy sheets, Arcade tabs and focused maps. Replay history has compact controls and a date jump; Daily Pulse offers keyboard carousel arrows and links directly to the relevant build, map or opponent.

### Linked scouting and opening forecasts

- Save same-player grouping across devices and recognise approved or already-cached alternate accounts in live scouting. Dossier, live and desktop briefs share a deterministic opening forecast with confidence, sample size and count-based explanations; missing or incomplete history stays explicit.

### PvZ air opening timing

- Require the 2-Stargate Void Ray and 2/3-Stargate Phoenix openings to establish their Stargates, two bases and four real air units by 7:00, with matching build definitions.

### Build dossier insights

- Read matchup timing quartiles, trends, decided-game win rates and winner/loser medians from a bounded replay sample. Exact published guide milestones can show a Community comparison; a game's first building occurrence can compare with your own cached median.
- Inspect declared-plan Held and Knocked-off counts, their separate win rates and bounded recorded examples. Small declaration samples stay hidden, and labels and full-game duration estimates make no claim about execution or causality.
- Owned games show saved rule counts, distinct event/deadline evidence, shared-clock jumps and private timing ranges after three observations. Unknown rules withhold the percentage; catalog builds show timings only. Practice reuses the existing explicit Ghost controls.

### Build editor request ownership

- Cancel pending editor saves, previews and replay inspection when the account, source or open draft changes. Bound stalled requests and suppress stale publication repairs, notifications and completion callbacks. Load the optional editor on demand with Retry and Cancel.
- Keep private queries, personalized public responses and paginated review results with the account that requested them, including account changes while authentication or a response body is pending.

### Admin Users

- Keep deleted replay markers out of account game counts and recent history, while showing the authoritative pending-record count before a wipe.

- Browse exact totals with sortable pages and signup, admin and inactive-agent filters. Export matching accounts as a bounded private CSV, inspect recent games/activity, and copy account IDs with a manual fallback.

### Public link previews

- Public pages use their own canonical and social titles. Shared community builds and authors, Try and Download gain branded preview cards; build rules show their deadlines clearly. Public member dates use a consistent time zone, and unavailable share data falls back promptly.
- Public Community lists can refresh through bounded signed cache invalidation after edits and removals. Opponent profiles always recheck current privacy admission; interrupted writes and partial game wipes retire cached contributions safely.

### Stream Dock

- Run an opt-in best-of series with an exact opponent, scheduled maps and manual score corrections. Accepted replays with a recorded start update the score once; the Series widget and shared `!series` command show the same score without posting automatically.
- The new Game section and sticky status header show match and session context, Crystal Ball votes and safe round controls, a confirmed session reset, reversible game-widget hiding, and approved opponent shout-outs. Manual results earn no oracle points or accuracy; verified scoring recovers safely after interrupted writes.
- Collapse panels into live summaries, pin frequently used sections, and keep the layout in this browser. Dock controls now show connection text and keyboard focus, give touch users larger targets, and offer selected text when clipboard access is unavailable.

### Overlay health

- Check connected game, chat and Dock sources before going live. Widget cards show identified connections, unknown older pages and possible duplicate audio; failed checks keep an honest unavailable state. The Dock has a counts-only source strip.

### Overlay URL rotation

- Replace a leaked overlay URL while keeping its Studio controls, b-roll, viewer XP and oracle history. Select any token's URLs, rename it inline, and continue an interrupted rotation safely. Recognized generated OBS sources follow exact owned replacements through the desktop app; custom sources and Docks show a clear update notice.

### Live overlay display

- Save an overlay theme and per-widget display times to its token. Connected OBS sources receive changes without re-copying URLs; existing `?theme=` URLs keep working and retain their explicit look. Previous browser themes can be moved into a draft with an explicit Save.

### Local widget playground

- Preview every widget with sample scenarios and theme presets, alone or together, in Stream Studio, the widget guides and Settings. Silent local previews use no account or overlay token; Test in OBS remains the check for a real source.

### Widget manager

- Find overlay widgets in grouped cards with search, source sizes, OBS drag links and private URLs hidden until revealed. Starter packs show exactly what they enable, keep existing selections and detect changes from another tab.
- Move through Overlay setup, widgets, appearance, chat, scenes, Dock and tokens with shareable section links. Widget-guide links focus the right Copy button, and local section changes retain unfinished edits.

### Opponent dossier

- Key timings, phase trajectories, recorded compositions and transitions load together when reached. Timing rows show recorded coverage, quartiles and trends, and filter history to their analyzed sample with explicit navigation scope.
- Read and copy a six-line scouting brief, follow the all-time meeting series, and move through the dossier with sticky section links. Date overrides stay local to this opponent; history remains directly above private notes.
- Identity and data quality share one disclosure, normal identity forms wait until requested, and ladder ratings share one card. Busy analysis retries with backoff, while missing history and network failures have distinct recovery states.
### Battle reports

- Read a short, fixed-rule account of a replay in Battle report, Caster or Tactical tone, with known timestamps linked to the same game clock. Copy it as plain text or Markdown.
- Revisit captioned map stills with race-colored unit dots and side labels. Army-value charts cover moments without complete map frames; unknown samples stay gaps and partial recordings do not rewrite the account.

### Maps and veto planning

- Compare the current ladder pool by matchup with sample sizes, Wilson ranges and community context. Choose one to three suggested vetoes from maps with at least five decided games; stale pool data and failed refreshes pause recommendations.
- Open the games behind a map or matchup, apply a map to every analyzer section, and return to a highlighted map from a deep link. Map sorting is remembered, and map guides can privately compare your own record after signing in.

### Added

- Share analyzer filter links without replacing device preferences. Save up to twelve named views with their section, manage them from Views, and choose a default for the first Today visit of a session.
- Admin Build Studio lists and versions all preset, private custom and community definitions. Preset replacements use one validated policy across compatible server, desktop and browser engines, with explicit completion clocks, custom-rule precedence, reviewed restores and offline fallback.

### Replay library

- Hide a replay from your own statistics and scouting, then Unhide it from Settings. Single-game and page-limited bulk deletion require an exact typed confirmation, retain local files, and keep incomplete cloud cleanup available for retry.
- Filter analyzer views by up to twenty SC2 accounts, including saved views, shared filter links and replay navigation.
- Export the current replay filters and sort order as a formula-safe UTF-8 CSV, with a shared column dictionary and a visible 50,000-row cap.

### OBS game sources

- Build scenes with the all-in-one game overlay and optional coach, randomizer and ticker sources. Additive updates reuse existing renderers and preserve custom sources and cover priority.
- Request a widget from the website through an opted-in paired agent, with a default-Cancel confirmation naming the current OBS program scene. Offline agents explain why Add is disabled; Ghost assignments use Copy or Drag.

### Opponents list and rivals

- Find regular opponents with Wilson-based rivalry cards, private stars and a saved-rivals view showing measured streaks, usual openers and cached public ladder movement. Fresh public cache observations can mark an approved channel Live now.
- Use phone dossier cards, race and region labels, remembered column choices, quick views and a shared 100-row window. Export every matching sorted opponent or up to 5,000 scoped dossier replays with the existing safe CSV download and account limit.

### My reviews dashboard

- My reviews separates requests by status with counts, shareable tabs and older pages. Written reviews can be sorted by newest or most upvoted, with independent paging and retry recovery.
- Your reviewer profile shows verified leagues, badges, karma and synced-game eligibility. Leaderboard and weekly digest preferences live together there and restore their previous value if saving fails.

### Coaching practice plans

- Assign a plan again from any state, filter plan history with counts, and scan an all-player roster for schedule pace and the latest qualifying game. Period history shows recorded targets and streaks; evidence lists include full W–L totals and an inline retry.

### Game benchmarks

- Compare each game's macro score, APM, spending quotient and length with your earlier ranked matchup games and cached league percentiles, with visible sample sizes and update dates. League distributions stay hidden below 50 samples per measurement; personal build timings now reach the late-expansion loss analysis when five earlier natural timings are available.

### Results given who you played

- Compare builds, strategies, maps and matchups with replay-rated expected wins, sortable wins above expected, visible rating coverage and Wilson win-rate ranges. Sparse history stays unknown; fewer than ten games are marked as thin samples.
- Trends shows matchup performance-rating windows over each pair's latest 50 decided ranked 1v1 games. Missing ratings and unbounded all-win/all-loss windows remain gaps. A bounded daily calibration uses only aggregate replay-time rating evidence, with a documented Elo fallback.

### Guide video library

- Filter current build-order videos by matchup, search their titles and reveal 24 cards at a time. Matchup links open with the same filter, and unique matches can link directly to a published build guide.

### Agent 0.24.5 - Opt-in game-screen assistance
- Default build selectors and loading-screen scouting to off, matching the
  existing off defaults for native pins, spoken scouting, Session and Ghost.
- Align Agent, API and website preference handling: require explicit true flags,
  preserve saved choices, and keep new/offline accounts free of automatic prompts.
- Apply saved opt-ins promptly when account settings load, and document activation.

### Agent 0.24.4 - One Compact opponent display
- Fold Compact into the visible pinned opponent HUD, preserving its position and
  one scouting control; reopen the main Agent in Standard.
- Remove obsolete scouting input controls and hide them with their source window
  so collapsing does not leave an extra icon on the desktop or over a game.
- Refresh the visible Companion library between games so new uploads appear
  automatically, preserving browsing context and avoiding extra match-time requests.

### Agent 0.24.3 - Reduce game-time background and UI work
- Refresh Companion panels once per live snapshot, reuse unchanged icon-chain
  layouts, and avoid rewriting state for unchanged window preferences.
- Hold replay-library scans as well as history parsing during matches when the
  in-game history pause is enabled, preserving queued resyncs and live file events.

### Agent 0.24.2 - Working Compact expansion
- Make the race button expand the main Companion when scouting is unavailable;
  retain its live-game scouting toggle and protected game clicks.
- Reopen the main app in Standard from the tray or shortcut, keeping the pinned
  opponent strip compact and preserving automatic background startup.
- Fit two or three readable build steps per row in narrow scouting cards instead
  of leaving space beside a single icon, including the floating scouting report.

### Agent 0.24.1 - Compact scouting and reliable Randomize
- Open/close the detailed floating scouting report from compact. Only its scouting
  button accepts clicks while StarCraft II has focus; other overlay areas pass
  clicks through. Restore normal controls with Alt+Tab.
- Simplify compact into transparent opponent/stat text with one race-themed control;
  keep expand, minimize, close and Agent options in its context menu.
- Select and save one build directly from check-in's Randomize button, even when
  no Randomizer widget is open. Reuse the same result in every display; keep
  animation, sounds and speech in the separate widget. Show failures and allow retry.
- Skip unavailable pool entries without changing saved preferences, and refresh
  connected widgets when Randomizer settings change.
- Reuse Detailed view's paired build cards, icons, upgrades, time ranges and Ghost
  reference actions in the report; keep its replay tied to the live opponent.
- Clear compact opponent identity and record between matches or stale telemetry.
- Use the same Agent dropdown on Companion and every Agent page. Include update
  checks, help, appearance and quit; show update progress/results on Dashboard
  and prevent duplicate checks while a request is running.

### Agent 0.24.0 - Account recovery and remembered panel positions
- Isolate Companion, Ghost, check-in, replay archives and Streams work across
  account changes. Recover stuck selectors and save retries while preserving
  same-account drafts and completed post-game cards.
- Stop hidden Randomizer settings from polling; keep draws and audio widget-only.
- Fix narrow Scouting, Settings and recovery layouts and harden installer
  download validation, redirects, transfer limits and interrupted-file cleanup.
- Remember native panel positions, recover safely when monitors change and add
  an Assistance reset action without changing panel sizes or feature switches.

### Agent 0.23.1 - Responsive Companion layouts
- Fix clipped text and controls when switching Companion sizes, including build
  selectors, Ghost, Randomizer, assistance modes and team rosters. Preserve the
  approved window sizes and saved selections; use vertical scrolling and natural
  control wrapping instead of squeezing content.
- Keep the Session timer readable above the themed bottom border at all supported
  display scales and when the panel is resized.

### Agent 0.23.0 - Native Session record and game-safe panels
- Add an optional, default-off Session panel using the OBS widget's canonical
  four-hour-inactivity W-L record and elapsed time, with matching race artwork.
  The master assistance switch hides it without resetting its record or choice.
- Label your own latest-known MMR and rating region honestly; active server
  detection is unavailable from SC2's local API. Missing fields stay unavailable,
  rather than showing zero, an opponent rating or a guessed current server.
- Session reuses an owned overlay token; creating missing access requires an
  explicit setup confirmation, never an automatic polling or reconnect action.
- Make pinned panels and main Compact click-through only while verified SC2 is
  foreground. Alt+Tab away unlocks them; Standard stays interactive. Existing
  minimize, close-to-tray and pinned-panel behavior is unchanged.
- Keep Randomizer draws, visuals, sounds and spoken results widget-only. Native
  Companion offers silent pool configuration and a read-only result, not a
  current-game Randomizer popup or engine. Check-ins display the widget's saved
  result; native scouting voice is unaffected.

### Agent 0.22.1 - Replay unit icons and installer verification
- Show bundled unit icons for replay steps whose source category is unknown,
  including Sentry and Phoenix, without inventing event categories or timings.
- Fix the clipped Standard opponent profile with a scrollable card and narrow
  tool navigation; expose Border & animations directly in the Companion menu.
- Give the expanded packaged-GUI verification a bounded 60-second cold-start
  budget and sanitized failure diagnostics on Windows build runners.

### Agent 0.22.0 - Hybrid team Companion and history recovery
- Add Hybrid team scouting: Compact follows one selected enemy; expanded views
  show the enemy roster. Confirm your identity and teammate/enemy assignments
  when the live client does not provide authoritative team IDs. Historical 1v1
  MMR and records are labeled, never presented as current team-ladder ratings.
- Explicitly arm a temporary Ghost target for the current confirmed team game;
  local team replays can preview a chosen human player's build. Team play never
  automatically selects a 1v1 Ghost slot, check-in, or randomizer pick.
- Pinned panels share the frameless race-art appearance and matching minimize
  and close controls. Default retains the purple design unchanged.
- Gradually enrich incomplete legacy Recent games receipts from owned cloud
  metadata, preserving upload history, source paths, pairing, and replay files
  without resyncing. Played dates restore chronological history and Today stats.
- Suppress credential-bearing third-party OBS logs and repetitive connection
  tracebacks while retaining sanitized managed connection status.
- Update the local verification preview's how-to and illustrated landing section;
  this is not a claim that a signed stable release has been published.

### Agent 0.21.3 - Compact opponent bar and expandable build orders
- Slim horizontal Compact bar, smaller Standard/Detailed layouts, responsive
  navigation, and themed window controls instead of the Windows title bar.
- Three-, six-, ten-minute, and full stored replay build-order icon chains with
  optional worker/supply events, repeated production, and explicit preview states.
- Preserve tray behavior, settings drafts, selected encounters, and Ghost targets.
- Optional race skins use original generated textured artwork: gold-and-cyan
  Protoss, blue-steel Terran, and organic Zerg. Responsive frames preserve corner
  details across Compact, Standard, Detailed, and Full workspace. Default keeps
  the purple design unchanged.
- Optional expansion animations add Protoss energy warp, Terran mechanical
  deployment, and Zerg morphing; turning them off keeps size changes instant.

### Agent 0.21.2 - Consistent desktop console
- Extend the Companion's purple console styling across every agent page,
  shared control, check-in card, and pinned game panel.
- Keep navigation and settings drafts stable when switching pages, and clarify
  the master assistance switch and always-on-top opponent/scouting controls.

### Agent 0.21.1 - Companion console and scouting voice
- Reference-led purple dossier UI with portrait-based Compact, W–L and win
  percentage, icon build chains, and context-preserving screen navigation.
- Optional native scouting speech independent of OBS and pinned panels, with
  saved on/off controls, manual repeat, immediate Stop, and stale-game guards.
- Agent package, website version fallback, preview guidance, and desktop
  screenshots are updated together. Unsigned verification builds remain test
  artifacts, separate from the signed public stable download.

### Agent 0.21.0 - Companion build tools

- Pre-game and post-game build selectors, the build randomizer, and Build Order
  Ghost join scouting in the native Companion. Each feature can be switched on
  or off independently; the master switch hides game panels and pauses native
  assistance while preserving individual choices and targets.
- Local replay picking, per-build starred references, and explicitly curated
  admin examples make practice targets easy to choose without sharing private
  replay files. Native-first how-to articles and actual desktop screenshots
  introduce the workspace on the landing page.
- Saved play-mode presets, an optional global hide/show shortcut, replay-picker
  filters, safe reference history/Undo, and post-game timing comparisons make
  the Companion easier to use during both ladder and practice sessions.
- Compact, Standard, Detailed, and Full workspace change information density,
  not just dimensions. Compact shows opponent name, race and MMR with a small
  expand button; larger layouts progressively reveal build and replay detail.
- Windows CI checks Retry-After scheduling with a deterministic clock to avoid
  intermittent floating-point assertion failures.

### Agent 0.20.0 - Native Companion

- The existing desktop agent gains an interactive **Companion** with opponent
  browsing, meeting selection, build comparisons, private notes, and recorded
  tech milestones for both players, with local SC2 icons and explicit start
  and completion timings.
- Independently pinned Opponent and Scouting panels follow the active match,
  keep working while the agent is in the tray, and can be disabled together.
  Pairing, replay sync, existing build check-in, and saved settings are retained.
- Includes the desktop history, pairing recovery, safe update scheduling,
  window restoration, and installer improvements merged since agent 0.19.0.

### Desktop game history

- The desktop Dashboard shows game summaries, local Today W–L/MMR and replay-history progress. Recent games survives restarts with 200 private local outcomes, status/date filters, skipped reasons and selective retries. Re-sync moves to Settings Maintenance; optional game-result notifications exclude history imports.

### Desktop stream titles

- Streams previews MMR, league, session record, streak and matchup tokens. Optional automatic updates start off, target only selected connected platforms, skip unchanged titles and run at most once every ten minutes after a live replay syncs.

### Build supply and exports

- Game build orders show prior-sample supply with an approximation marker, worker/supply filters and aligned times. Either side can copy text, supply-first text, Markdown or SALT, print a compact cheat sheet, arm a confirmed Ghost target or open the custom-build editor.
- Custom and Community definitions share the export menu, including rule-only definitions with their actual condition text. Game headers download available stats/casualties CSV and versioned JSON locally.

### Guide comparisons and browsing

- Find and sort openers without losing their original rank, browse phone cards, and group a build's opponent matchups by their likely-range verdict. Complete map lists stay available on demand.
- Compare your own build timings and record with the guide in one table. Counter lists show your race's aggregate win rates, and the map pool offers a sortable race-specific table when new stats are available.

### Coaching forms

- Practice plans show inline field errors, focus the first field to fix, remember each student's time zone and summarize the actual target before assignment. Failed saves retain the draft for Retry.
- Weekly availability highlights reversed or overlapping hours and prevents publication until they are corrected. Touching windows remain valid.

### Admin inbox details

- Activity and support message rows now open full details on tap, click, Enter or Space, with diagnostics, replies and account or infrastructure links. Closing returns focus to the row.

### Build detection

- Both PvZ Archon Drop labels require a real Warp Prism completed by 6:00 and observed Archons. Ordinary or late Templar transitions keep their opener label instead of being counted as drops.

### Game workspace and shared clock

- On phones and tablets, replay player names sit above their stats so supply, workers and the clock stay readable without overlapping. Upgrade chips wait for recorded research completion.

- The game page includes the complete macro report, priced leaks and Recompute analysis, with section links that keep the replay mounted. Bank joins the chart metrics, and this browser remembers your selection.
- Supply blocks, loss causes, macro moments and build steps seek one replay clock. Playback follows through the chart and current build step; timestamp links, completed upgrades and measured banked resources give each moment context.

### Game navigation and replay controls

- Step through older and newer games with remembered all, opponent, matchup or build scope, optional recorded head-to-head totals and Alt+arrow shortcuts. Back links retain the originating list, filters and named build context; opponent names open their dossiers where an identity is available.
- Focus the replay for keyboard seeking, slow motion, event jumps, fullscreen and a shortcut sheet. Replay display choices, speed, volume and mobile panels are remembered on this device, and seeks are announced to screen readers.

### Game story and fight ledger

- Game pages summarize measured lead changes, replay highlights and recorded fight trades, with exact or explicitly estimated losses. Timestamp controls seek the shared replay, and narrow screens use readable fight cards.
- Wins and draws use the same story view, wins retain their top macro leak, and loss pages keep Why you lost selected alongside Game story. Games without meaningful observations give Mechanics the full row.

### Mechanics progress

- Macro tracks macro score, APM and SQ over calendar periods with measured-game counts, small-sample markers, honest gaps and an optional matchup-specific opponent-bracket median.
- Build stats includes Build mix over time with the shared grouping preference. Macro keeps one leak ledger and offers a working score-older-games action or desktop setup when no scores exist.

### Shared game analysis

- Back keeps archive filters and page context; older/newer games and arrow-key navigation follow the same filtered list.
- Shared analysis has section links, one Watch entry point, seekable macro-leak timestamps and an expandable penalty-ordered leak list. Macro scores share clear colour bands and an out-of-100 label.

### Recorded playback and smooth replay sections

- Playback quality shows the desktop connection, recording steps and a readable explanation of standard versus recorded positions. The canvas accuracy badge opens the same CPU and setup guidance.
- Recorded sections prefetch ahead and share a 24 MB decoded cache. Cached transitions stay clear; slow downloads retain the last frame with a corner status. Decoded cast markers remain available for timeline jumps.
- Website-requested artifact uploads send one private ready notification when the verified upload completes.

### Game header and completed check-ins

- Replay pages use one compact Share, Download, Review and VOD action bar, a descriptive opponent heading and readable recent-game dates. Missing duration and MMR fields stay out of the way.
- Confirmed build check-ins collapse to a summary with saved note previews. Edit reopens the full controls; Done returns keyboard focus after notes are saved or discarded.



### Download and project costs

- Download failures offer Retry or GitHub, platform instructions follow the selected operating system, and paired users see their installed version. Installer signing copy comes from one truthful source.
- The donation page shows the sourced monthly total and provider breakdown in plain language, keeps measurement details available, and offers a copy-email button.

### Sign-in and browser analysis

- Sign-in and sign-up put the form first on phones, explain which browser-analyzed games will be saved and share the site colors. Returning visitors have a direct dashboard link.
- Browser reports expand every opener in place with record bars. Choose the replay date window before selecting files; busy analysis keeps that choice locked.

### Opponent lists and private notes

- Search, sort and note filters stay in the address bar. Dossier links preserve the list's expanded rows and scroll position, with natural name sorting and numeric Pulse IDs.
- Private note previews appear in the list. Unsaved drafts recover in the same tab, Ctrl/Cmd+Enter saves, and returning to the list asks before discarding edits. Replay history remains directly above notes.

### Shared replay browsing

- Replay archives combine instant search, matchup, result, map and rolling date filters with removable links, a filtered record and directional page navigation. Apply remains available without JavaScript.
- Public replay cards fit laptop widths and put downloads before one clear Analysis action. Dates stay compact, ties use one name, and shared-file privacy copy explains the original replay's names and chat.

### Fixed

- Desktop check-in previews use local sample data, remember dragged positions and
  reset every card kind. Search Enter picks the top result, Down/Up moves between
  search and results, and Ctrl+Enter confirms without automatic focus changes.

- Community search restores correctly with Back and Forward after clearing filters, including when cached server props lag behind the address bar.

- Account deletion now removes token-owned stream data and private sound files, ends the sign-in identity with durable retries, and offers an export-first inventory and confirmation flow. Review comments on other requests are anonymized; service backup retention follows the current configured schedule.

### Navigation and installed app

- Pin the labelled sidebar, find Build stats and Build library by clear names, and use the phone More sheet for navigation, support and theme controls.
- The app status pill describes your desktop connection and latest upload; community counts stay in an optional desktop disclosure. Install the web app from More or Settings and get a clear offline page when the network is unavailable.

### Added

- Admin user, opponent, global-player and inbox views retain filters and pages in shareable URLs; sortable tables become phone cards, searches debounce, and game links preserve their private owner selection.

- Operations console adds bounded background-job history and safe Run now controls, a 400-day admin audit log, per-user support snapshots, first-party activation cohorts, and resolved-user repair actions with typed wipe confirmation and game-count conflict protection.

- Read curated updates in What's New, the public changelog and RSS. Service notices explain active incidents and expire automatically; installer release notes are easier to read.
- Personal notifications now cover sync, required agent updates, community and coaching activity, plus report replies; add filters, muting, full history and My reports.

### Fixed

- Desktop loading cards show bounded, private opponent scouting through a
  device-only channel. Scouting can stay on without loading build choices;
  after-game cards save a separate private note for the identified opponent.

- Desktop installation and Settings share one Windows startup switch; upgrades
  preserve choices and uninstall offers explicit local-data removal. Signing
  preparation verifies both executables before release checksums are generated.
- Saving desktop settings keeps the window responsive while the durable write
  finishes; completion and errors return to the window without losing edits.

- Desktop shortcuts restore the existing window, tray pause actions match the
  window, and replay folder changes apply immediately with Undo and clear labels.
- Desktop history imports and updates wait through games; performance profiles
  reduce worker priority, and update notes and retry actions remain visible.
- Desktop status cards and tray lights share the same state, cause and action,
  including startup errors, disconnected queues and recent failed uploads.

- Desktop pairing keeps trying through connection failures, refreshes codes,
  and recovers an unlinked PC without discarding queued replays or settings.
- Desktop sync retains temporary failures with a retry countdown instead of
  repeating error rows; final replay outcomes have readable details and help.

### Added

- Read curated updates in What's New, the public changelog and RSS. Service notices explain active incidents and expire automatically; installer release notes are easier to read.

- Streamed account snapshots with labels, downloads and retention; verified restore previews preserve existing game details/replays, and self-service repairs save a snapshot before running.

- Personal notifications now cover sync, required agent updates, community and coaching activity, plus report replies; add filters, muting, full history and My reports.

### Publishing from Community

- Publish a build opens a searchable library picker and keeps the destination through sign-in. Authors can open an existing listing's update window from its private source link.
- Community's Mine view shows your publications, anonymous status, dates, vote counts and private classified-game record. Owner menus link back to the private build and its publication window; viewers without publications stop polling for records.

### Build library and definitions

- Empty build dossiers explain replay matching and offer re-match, rule editing and pending check-ins. Recent form, section links, sortable game disclosures and retry actions make existing results easier to explore.
- Build menus add Duplicate, public links and Unpublish; listing labels and delete warnings agree across every surface. Cards show last played and low-sample cues, with a Last played library sort.
- Definitions group rules by race and matchup, keep filters in the URL, and reveal focused entries from strategy links in dossiers and check-ins.

### Coaching workspace

- Coaching shows your role, coach or students, with keyboard tab navigation and badges for waiting practice requests and unread session alerts.
- Availability drafts survive tab switches and can be published or reset from the save bar. Booked session times keep their published time zone, and a failed Locker load offers a safe retry.

### Stream Dock and learning pages

- Run build votes, switch all four stream scenes and undo or manage chat blocks; blocked authors do not vote in polls. Refresh existing scene Browser Sources once to recognize Intermission and Stream ending.
- Stream Studio links features to their guides, offers signed-in setup shortcuts, opens the desktop preview gallery and lets you undo a course-progress reset.

- Review comments save browser drafts, guard discarded text and support Ctrl/Cmd+Enter; edit mode validates text and explains its 15-minute window. Request time ranges have phone-safe inputs, presets and clock suggestions. Share, report, block, delete and close actions use accessible menus and explicit confirmations.

- Community browsing filters by your race, opponent race and skill level, with Recently updated sorting and shareable filter chips. Search follows Back/Forward without losing typing focus, results show loading feedback, and pagination distinguishes disabled ends from stale page links.

### Community build cards and author pages

- Community cards preview timed build steps, keep long author names in bounds, and share one signed score style. Authors manage their listings through a keyboard-accessible menu while keeping both removal confirmations.
- Build pages put save, vote and share before the rules on phones, preserve long descriptions in an expandable About card, and keep reporting reachable. Author pages add Top/New sorting, search, matchup counts and accurate publishing dates and average scores.

### Fixed

- Overlay Test now uses a temporary sample layer: Stop restores current real opponent/session data. Live matches require confirmation, with a local preview option that sends nothing to OBS.


### Guide reading and map navigation

- Long guides have section navigation, shareable heading links and anchors that clear the sticky header. Army snapshots share one desktop growth table and switchable phone cards.
- Win rates include verdict symbols, charts use one keyboard Tab stop with pinnable details, and a shared legend plus Help article explains ranges, publishing floors and trends.
- The guide hub previews busy map cards and links to all openers and counters. Map guides show a race matrix with honest mirror cells, enlarged artwork and neighboring maps.

- Filter replay review requests by asker race, remove active filters and return to the newest page without losing your selection. Signed-in players can pick a synced 1v1 game directly from the board or My reviews, and the personalised help panel has compact cards and a remembered phone disclosure.

### Analyzer filters and Trends

- Filters have a readable summary, a full phone editor and focused desktop controls. Today explains its scope and remembers whether its editor is open; Arcade keeps its own scope.
- Trends remembers grouping without hydration mismatches, provides section links and persistent collapsible chart groups, and keeps summary loading/errors in place.
- Date, length and filter popovers share dialog keyboard behavior, respect hidden controls and return focus. Touch controls use larger targets and plain labels.

### Setup health and replay imports

- Settings checks profile, desktop connection, updates, games and replay archive independently, with source-specific Retry and safe diagnostics for support.
- Desktop import controls and the last ten jobs are available to every signed-in user. Browser import keeps its account flag; offline PCs cannot receive start commands.
- Pair from the dashboard checklist, see setup progress, undo dismissal for five seconds, or restore the checklist from Settings.

- Share one authenticated realtime connection across user and admin surfaces; count newly inserted games accurately, coalesce chart refreshes during imports, and show admin connection recovery status.

### Build editor safety

- Both build editors ask before discarding unsaved work. Save failures keep their complete message visible, and editor notifications use the shared toast layer.
- The rich editor includes private notes, preserves notes and legacy signatures during metadata edits, and opens from every Edit action. Dossiers show authored rules, strategy notes and skill level beside personal notes.

### Resumable setup

- Setup remembers its step in the URL, recognizes paired PCs and existing games, and keeps browser import on its own Back path. Completed steps can be revisited.
- Choose play or streaming goals, then see live import progress and relevant next actions on the new Done step. Goal saves merge with checklist preferences.

### Pairing and devices

- Link a PC through one shared form, normalize pasted codes, check the PC details before confirming, and watch for its first connection. Prefilled codes never submit automatically.
- Devices show online/offline and update status, support optional labels, and confirm before unpairing. Pairing failures explain expired or already-used codes and preserve the entered code.

### Removed

- Retired the unused server model-training and prediction endpoints. Replay analysis continues to use fixed rules and statistics; the API image now installs only its server analysis dependencies.

### Community and public sharing

- Community votes show your saved vote, support undo and keep their score correct during simultaneous voting. Reports use readable categories and optional details; Controversial favors divided votes. Public author and player names are escaped safely in structured data.
- The Stock Market leaderboard opens on the last settled week, distinguishes locked portfolios from results, highlights your own rank and provides shareable week navigation. Player names remain visible only to signed-in players.
- Public profiles keep temporary outages out of their page cache. Shared replay pages recover expired page links, retry busy services within a limit, share metadata reads and provide a public-friendly private-or-missing page.

### Experience polish

- Settings show recoverable load failures, protect saved profile IDs, preview game-history deletion counts, and include both selected days in local time. Mobile tabs scroll into view and support arrow keys.
- The landing page puts its headline first on phones and offers a stable swipe strip, slideshow pause controls, and current product screenshots and availability.
- The build editor demo accepts replay drops and iPhone file picks, supports choosing the same replay again, and offers a clear next step after parsing fails.
- Cookie settings can be reopened from the footer or Privacy Policy, including when storage is blocked. Legal pages have section navigation, and the crash screen follows your theme with retry, reload, home and report controls.
- Detail pages have one main heading, consistent back links and breadcrumbs. Navigation shows delayed progress, with loading placeholders while pages and sign-in resolve.

### Phase 2b: build guides

- Guide outages offer a working Retry and report action. Signed-in players can open their own record, builds, or upload games; signing in returns to the guide.
- Matchup guides separate opponent league and MMR filters, show the current scope and loading feedback, and offer a way out of empty results.
- Switch between all nine matchups, view the other side, and read plain-language sample sizes and counter verdicts. A new Build guides help article explains the filters and archived eight-worker games.

### Review recovery

- Failed request closure and reviewer preference saves show recovery actions; preferences roll back when saving fails.
- Review-board and written-review loading failures show clear Retry states.
- Map pins belong to each composer, so posting or cancelling a reply preserves the pin on your separate top-level comment.

### Phase 2b: help and Today

- Help now covers 48 topics, with section links, replay reviews and coaching guides, and a dismissible "How to read this" introduction on analyzer sections.
- Today's session shows wins and losses, KPI failures offer Retry, live replay changes refresh the cards, and the Win rate menu supports keyboard navigation.
- Your preferred analyzer tab applies when starting a session; explicit Today shortcuts and returning to Today keep you there.
- Help search loads its article index when you search, keeping browsing fast as the library grows.

### Repair follow-up

- Build library pages load editors and charts when needed, reducing their initial JavaScript; public build pages remain visible while sign-in loads.
- Community build copies keep unique names even for long titles, and existing-copy links verify which community build they came from.
- Reports offer an email fallback if the form cannot load. Retry, Send another, phone navigation and update dismissal preserve keyboard access.
- Opponent replay history now appears directly above opponent notes. Dossiers distinguish server failures from overload and use an indexed public-profile lookup.
- Scouting never borrows opening/cheese history from a name-only match, and end-game composition explicitly labels your own army.
- Analytics opt-out stops events during the current visit. Filter copy identifies cards with their own scope; failed requests discard results from old filters.
- Restore instructions preserve the original history-wipe range, including admin wipes. Backup health follows the configured schedule and distinguishes expired credentials from missing permissions.


### Added

- **Admin console guide:** every admin tab has a matching Help link, a clear page title, grouped navigation and shared pagination. The guide covers moderation, account repairs, infrastructure and GA4 setup.
- **Web analytics:** custom date ranges up to 365 days, share percentages, links to public pages and CSV exports for top pages and acquisition channels.

- **Help & support menu:** a Help & support menu (life-buoy icon) in the app top bar (under More on phones,
  plus Help and Report a problem in your avatar menu) has help search, the
  Stream Studio course, the desktop app download and a new report form for
  problems, ideas and questions. As you type, the form suggests matching
  help articles, and it lists exactly what it attaches (page, browser,
  window size, desktop app state, recent errors) so you can untick anything
  before sending. Visitors who aren't signed in get the support email
  instead. New help article: "Report a problem or suggest a feature".

- **Analyzer filters:** every active filter now shows as a removable chip
  under the filter bar, with one-click "Reset to defaults". Filters picked
  in Strategies are marked and can be cleared from any section. A new
  Matchup picker (All · vs P · vs T · vs Z, plus My race if you play more
  than one race) is remembered between visits. On phones the filters open
  from a "Filters · N active" button. New help article: "Filters: date,
  matchup, region and more".

- **Install SC2 Tools as an app:** the installed app opens on Today or your chosen Default tab and
  has shortcuts to Opponents, Replays and Stream settings, and the update
  prompt has a "Later" option. If you installed it before this release,
  remove it and install it again to get the shortcuts. New help article:
  "Install SC2 Tools as an app".

- **Database backups:** admins can see backup health on Admin →
  Infrastructure (age of the newest snapshot, schedule, retention,
  point-in-time restore and in-app snapshot counts) and get a daily
  notification if the backup is overdue. Settings → Backups & data, the
  privacy policy and a new help article ("Backups, snapshots and export")
  now describe exactly what is backed up and how restores work.

- **Help center:** every how-to now lives at [sc2tools.com/help](https://sc2tools.com/help),
  searchable and readable without signing in, and the same articles open
  inside Settings → Help. Links to a section (`/settings?tab=help#<article>`)
  open it directly, and some settings open their guide in a side panel so
  you don't lose your place. New: "Getting started (5 minutes)" and "How to
  use Help".

### Fixed

- Stream overlays recover refused handshakes and temporary outages automatically. Revoked or mistyped links show a clear setup notice; `?check=1` shows a short connection check in OBS.
- Stream Dock editors wait for saved controls before enabling writes. Failed saves keep drafts, and Retry uses current edits instead of replaying an older goal or b-roll list.
- Moderation groups reports by target, confirms removals, records notes and shows failures with Retry. One decision clears every open report on the target; opponent removals now hide the public profile.
- Infrastructure keeps provider checks and backups visible when an operational probe fails, with independent Retry and Refresh controls. Charts follow the selected theme and status indicators include text and icons.

- **When something can't load:** a section that can't load now says why and
  offers Retry, with an Error ID you can copy, instead of wrongly showing
  "no data". A "Reconnecting to SC2 Tools… your data is safe" bar appears
  while the server wakes up, changing a filter keeps your current results on
  screen, and an empty filtered view lists your active filters with
  one-click ways to widen them. New help article: "Something went wrong".

- **Phones and browser tabs:** on phones the Save button, notifications, the
  update prompt, the cookie banner and the date range picker now sit above
  the bottom tab bar, and the installed iPhone app no longer puts the header
  under the notch. Every page and Settings tab has its own browser-tab
  title, game pages are titled like "Defeat · PvZ on Alcyone LE", and the
  app loads less code on each page.

- **Settings links:** "Set up profile", the Overlay quick link, the old
  /streaming page, the Stream Dock and the return page after connecting
  Twitch, Kick or YouTube (which lands on Connected accounts) now open the
  right tab, and old /settings#tab links still work. Switching tabs asks
  before throwing away unsaved Multi-platform chat or chat bot edits. In
  Misc, two switches that did nothing are now a "Run setup again" link and
  an "Analytics cookies" control showing your browser's real setting, and
  the Default tab picker starts on Today, which is where you actually land.
  New help article: "Finding things in Settings".

- **Build pages:** rule-based community builds list what they must and must
  not have (an "At most 0" rule no longer looks like a step to build) plus
  the author's game plan. Save to my library no longer makes duplicates, and
  visitors can sign up to save. Build pages recover from errors with Retry,
  and the win-rate trend is a real 10-game rolling line. Build definitions
  lists every label the analyzer uses, with share links and guide links. New
  help articles: "How build rules are counted", "Publish and reuse community
  builds" and "Detected builds vs custom builds".

- **Visitors:** the header shows the pages you can use without an account,
  custom builds explain themselves instead of loading forever, and community
  pages say when the server is waking up instead of showing "no builds". The
  404 and error pages point you somewhere useful, and "Report this problem"
  on an error page opens the report form (or an email if you aren't signed
  in). The opponent scouting profile has been rebuilt, and your opponent
  page links to it only once it exists. New help article: "Which pages are
  public?".

- **Stream overlay scouting:** the Favourite opening, Best answer, Cheese
  alert and Scouting report widgets now work for desktop-app users, so
  expect them to start appearing on stream. They are built from your own
  games against that opponent in that matchup, show how many games each
  number comes from ("3 of last 5 games"), and the scouting card now adds
  where your games against them usually end. New help article: "Opponent
  scouting: what the overlay shows and where the numbers come from".

- Primary buttons such as "Get started" and "Download the agent" no longer
  lose their label when you hover them, and focused round buttons stay
  round. The notes boxes keep their keyboard focus ring.

- **Build check-in on the website:** the OBS build randomizer no longer
  waits at the loading screen unless a desktop app that can ask for your
  build is running (agent 0.19.0). Protoss rolls of race-wide openers such
  as "Protoss - DT Rush" are recorded and can be checked in. The "How build
  check-in works" and check-in settings links switch Settings tabs, the
  check-in list closes when you open a game, its search box takes focus,
  and "Dismiss all" names every waiting game. Resumed games can't take a
  check-in, and a server hiccup while a replay uploads no longer loses a
  pick made at the loading screen. A game no longer takes an unused
  loading-screen pick from an earlier match against the same opponent.
  After you add a build from the game page, focus returns to "Change…".
  Cancel closes your build list in one click once the opponent's build is
  corrected. The check-in list no longer reopens a game's build list every
  time it opens.

- **Agent 0.18.13 / YouTube chat:** channel discovery now reads only the
  channel's structured live-broadcast listings, preventing recommended videos
  from sending OBS widgets or Stream Dock to another channel's chat. Separate
  landscape and vertical broadcasts are merged; a direct video URL stays
  pinned. Polling retries retain each chat's position, restored history stays
  silent, and a separate bounded YouTube request budget protects Dock settings.
  The Dock retries unavailable settings promptly and reports when they are loading.

- Notification badges now lead to an **Unread** view, including older recovered
  installs and review activity that previously sat beyond the newest page.
  Feeds catch up after reconnects, pagination keeps events with matching dates,
  and opening the review bell keeps displayed items visible after marking them read.

- **Ask for a review** now works across personal strategy, opponent-MMR and
  Macro Report game lists as well as replay history and game details, on
  desktop and mobile. Team and FFA games no longer offer the action.
  Review forms reset drafts and replay-sharing consent when switching games
  or accounts, prevent duplicate submissions, and keep keyboard focus and
  scrolling correct when opened inside another dialog.

- Admin activity now records the first verified agent connection per paired
  device, with account identity, platform and version under **Installs**.
  Missing connection events recover on the next heartbeat without another
  agent update. Website download tracking retries temporary failures without
  double-counting; confirmed installs stay separate from download requests.

- Support email imports now require the **SC2Tools Support** Gmail label, so
  unrelated inbox mail stays out of admin Messages. Missing labels stop intake;
  newly labeled older reports are picked up without duplicating existing copies.

- **Agent 0.18.12:** live opponent identification requires a unique player-name
  match, follows replay and Settings corrections without restarting, and rejects
  outdated profile responses after an identity correction. Historical-intel
  overlay cards now use current-match live data instead of waiting for a replay.
- Direct support emails can now enter admin Messages and notifications through
  a configured read-only Gmail importer, with persistent retry and duplicate
  protection. In-app reports return an error if their message cannot be saved.

- **Agent 0.18.11:** scouting now appears when the match starts, with its full 15-second
  display window. Loading and reconnect snapshots no longer trigger it;
  delayed match keys, enrichment updates, and voice fallbacks cannot
  repeat the same scouting announcement. The agent also retains the
  match identity through a temporary zero-clock snapshot with the same players.

- **Agent 0.18.10 / replay engine 1.6.11:** scrolling over the OBS port
  no longer changes it, including when the field has focus. Settings show
  the default port, **4455**, and where to verify it in OBS. PvT Oracle-first
  openings keep an Oracle label when Phoenix are added later; the two-Gate,
  fast-third Oracle/Robo/Twilight variant uses **AlphaStar Style (Oracle/Robo)**.
  TvP Widow Mine Drop requires early mines and Medivac-first Starport production,
  so Vikings into fast-three-CC bio with later support mines keep their bio label.
  To relabel games uploaded earlier, see
  [Re-analyze old games after an update](https://sc2tools.com/help/reanalyze).

- **Agent 0.18.9:** game-start randomizer and scouting widgets no longer
  restart on brief loading/UI changes or reconnects. The agent preserves the match identity,
  overlays retain each start's original visibility window, and scouting voice
  reads once per match. Randomizer draws wait for the current matchup instead
  of using the previous game's cached data.

- **Agent 0.18.8 / replay engine 1.6.10:** PvT Blink builds require Stalker
  Blink to be the first completed Twilight
  upgrade. Dark Templar's Shadow Stride no longer counts as Blink. Charge-first
  macro openings that start their third Nexus before 6:00 are labeled
  **Charge First (Fast 3rd Nexus)**, including later Blink transitions.
  To relabel games uploaded earlier, see
  [Re-analyze old games after an update](https://sc2tools.com/help/reanalyze).

- **Agent 0.18.6: post-game scene recovery.** A definite SC2 menu takes
  precedence over a cached result from the finished match. Slash-qualified
  SC2 screen names are recognized, and a delayed
  opponent-profile response cannot restore an older game phase after leaving
  the match. The configured results-screen scene and leave debounce remain.

- Folder Sync's first action after a remembered folder becomes ready now uses
  the committed folder and permission state, so an immediate **Sync now** click
  starts the sync instead of reading an earlier loading snapshot.

- **Agent 0.18.5: Kick titles work before going live.** A successful title
  write remains accepted when Kick's public API omits the title while offline.
  The agent distinguishes accepted writes from verified readback and keeps a
  valid account connected when a title check is inconclusive. Permission loss
  still requires reconnection; failed or ambiguous writes are never reported
  as accepted. The registered Kick app must enable `channel:write` before
  that permission can appear on the user's consent screen.

- YouTube session creation and exact-operation recovery accept the provider's
  whole-second scheduled times. Recovery checks the active and upcoming
  inventory instead of traversing a channel's entire historical archive;
  saved creation requests remain durable and are never inserted again.

### Removed

- **Agent 0.18.7: the TikTok LIVE Studio card is gone from Streams.** Its
  Open LIVE Studio, virtual-camera, Check setup and Copy title controls, the
  OBS virtual-camera actions and the LIVE Studio detection behind them are
  removed. TikTok broadcasting stays in LIVE Studio itself; YouTube, Twitch
  and Kick titles are unchanged.

### Added

- **Agent 0.19.0: Build check-in.** Say which build you were going for and
  the game counts toward that build's win/loss record, even when an early
  scout, lost workers or an all-in knocked you off it before the replay met
  every step. The desktop app asks during the loading screen with a small
  "What's the plan?" card (your builds for the matchup with their records;
  it never takes focus from the game and is hidden from stream capture) and
  again when the game ends, with its best guess from your replay or the
  build randomizer's roll already selected and room for notes on what threw
  the build off. The same card lets you correct the **opponent's build**:
  your opponent history, build-vs-strategy and best-answer stats then use
  your correction. A build you never saved can be added on the spot with the
  custom-build editor, using this game's replay and matchup, and the game is
  checked in with it straight away. Picking a build at the loading screen
  stops the randomizer from rolling; a roll counts once you confirm it.
  Missed games wait in the **Build check-ins** header chip, every game page
  has a check-in card, and build stats show how many games count through
  check-ins. Community guides and ladder meta keep the replay's own labels.
  Turn it on or off in Settings → Build check-in; Settings → Help walks
  through it step by step. Update the agent for the in-game cards; the
  website works without it.

- **Killed/lost resource totals** — the match timeline breaks both players'
  kills and losses into minerals, gas and combined value. Totals follow the
  selected time and category filters, use the replay's balance patch, and
  include morph investments and consumed Zerg construction workers.

- **Agent 0.18.14 / replay engine 1.6.12: timeline kills and losses.** Macro
  breakdown shows both players' unit, building and worker casualties below the
  timeline values. Army has independent category filters; Workers shows workers
  only. Counts follow the selected moment, filter choices persist, and morphs,
  canceled construction and temporary units do not inflate losses. Update the
  agent and re-analyze older replays to populate the new breakdown.

- **Visual examples for all 31 Stream Studio widgets** — each guide now
  shows the actual widget design with sample data, with an enlarged view
  for reading the details. A searchable visual gallery lets new users
  browse by appearance and jump straight to setup instructions.

- **Stream Studio crash course and widget field guide** — five practical
  lessons with saved progress, starter setups, and searchable explanations
  for all 31 widgets. Each guide covers what viewers see, when the widget
  appears, the source it needs, setup and testing, and troubleshooting.
  Open it from Stream Studio, Help, the footer, or **How it works** beside
  any widget in Overlay settings.

- **YouTube setup defaults in Agent 0.18.5** select the only available channel
  and suggest distinct reusable keys when their roles are unambiguous. Fresh
  setup starts with Public visibility, Not made for kids, automatic next-session
  preparation, and an editable StarCraft II description. Saved choices and
  descriptions are preserved; setup still requires Save before it can prepare
  any broadcasts.

- **Title and description together in Agent 0.18.5.** The YouTube description
  sits below the shared stream title with one **Save title & description**
  action. It applies to both YouTube formats and future sessions, with the
  vertical partner link added automatically. Unsaved edits and deliberately
  empty saved descriptions are preserved.

- YouTube OBS connection details in Agent 0.18.1 provide a selected reusable
  key's server address and masked stream key with explicit copy controls for
  the horizontal and vertical Aitum outputs. Account settings distinguish
  notification readiness from stream-control authorization.

- **Stream Studio page** — `/stream-studio` walks through every StarCraft II
  overlay and scene SC2 Tools gives OBS: what each widget shows, how to add
  the Browser Sources, and answers to common questions. The home page's
  stream chapter and the footer link to it.
- **"Overlay by sc2tools.com" credit on streams** — the all-in-one overlay
  shows a small credit in its top-left corner while a widget is on screen,
  and the full-screen Starting Soon, BRB and Intermission scenes show it at
  the bottom. It is on by default; the switch under the all-in-one URL in
  Settings → Overlay turns it off by adding `credit=0` to the overlay URLs
  (paste the new URL into OBS). Single-widget sources, the Between Games
  frame, virtual sets and rendered scene videos never show it.
- **Phones can send the download to a PC** — on a phone, /download offers
  to email, share or copy the link for later instead of a Windows installer
  the phone can't run. Each send is counted as a `download_link_sent`
  analytics event.
- **/try explains itself** — below the analyzer, a section describes the
  report, where StarCraft II keeps replays on Windows and macOS, and common
  questions, so the page reads in full before any replay is added.
- **SC2 Tools Guides** — a public build-order encyclopedia at `/guides`
  whose every number comes from real ladder games synced by SC2 Tools
  players. Each opener gets a page per matchup with its win rate and 95%
  interval, results by opponent league and MMR band, community timing
  benchmarks (p25 / median / p75, with winners vs losers), the army at 6, 8
  and 10 minutes, what it beats and loses to, when it wins, its best and
  worst maps and the macro leaks players hit with it. "How to beat …"
  counter pages, map pages and a hub with each matchup's top openers since
  the patch round it out. By default nothing is shown below 5 players and 30 games (100 games
  for a whole page); each floor can be set per deployment
  (`GUIDES_CELL_MIN_USERS`, `GUIDES_CELL_MIN_GAMES`, `GUIDES_PAGE_MIN_USERS`,
  `GUIDES_PAGE_MIN_GAMES`), for example to publish a build from one
  player's 50 games. No player can move a number with more than 50 games,
  and lists rank by the lower edge of the interval rather than raw win
  rate. Pages
  embed ReSpOnSe's build-order videos from YouTube with his own build
  checklists, let signed-in players compare their win rate and timings with
  the community's, and can arm a Ghost Build target from the community
  medians. Dynamic OG images, JSON-LD, a data-driven sitemap and on-demand
  revalidation make the pages indexable; guide, counter and map pages are
  served from the edge cache and refreshed after each nightly run, and old
  `/meta?matchup=…` links and mixed-case guide URLs redirect to the
  matching guide. Admins can add Coach's notes and
  curate videos per guide. Off by default behind `GUIDES_ENABLED` /
  `NEXT_PUBLIC_GUIDES_ENABLED`; timing samples are captured from new
  uploads right away so data accumulates first. See
  [`docs/guides.md`](docs/guides.md).
- **Instant Analysis: analyze replays in your browser** — drop replays or a
  zip on `/try` and get a report on your own games in seconds, with no
  account and no install. Replays are parsed on your device by the desktop
  agent's own analyzer, running in the browser, and `/try` uploads nothing
  unless you choose to save the games to an account. Signed in, you can
  import your history from Settings, onboarding or an empty dashboard and
  get the same game data the agent sends, without duplicates. Chromium
  browsers can also keep your replay folder in sync each time you open or
  return to the dashboard (bound to the account that set it up). Original
  replay files are uploaded only by a signed-in import, and
  only when its backup checkbox stays checked (the default once Admin →
  Health shows **Browser replay backup: Ready**; the API sets up the R2
  bucket for browser uploads itself when its key allows it). The report
  also shows your opponents' openers, both build orders and the macro
  timeline for each game, and your MMR against each opponent. Live scouting, the OBS overlay, accurate playback capture
  and syncing while you play still need the agent. The first visit downloads
  the analyzer once (about 7.6 MB) and caches it. Off by default behind
  `NEXT_PUBLIC_INSTANT_IMPORT` (`off` → `admins` → `all`); see
  [`docs/instant-analysis.md`](docs/instant-analysis.md).
- **APM on the macro breakdown and replay analysis** — games synced with
  agent **0.17.2** show your average APM, with your opponent's beside it,
  in the macro breakdown's headline tiles and the replay page's Mechanics
  panel. The macro breakdown's Match timeline gains an **APM** view with
  the same crosshair, lead shading and readout as Army, Workers, Supply
  and Income, plus a **Game average** row with each player's APM and SPM
  (selections per minute) over their time in the game. APM is counted
  like StarCraft II's in-game APM: every
  command, selection and control-group action, not commands alone (the
  undercount that got the old APM/SPM chart removed). Older games read
  "Not measured for this game" until they are recomputed or re-synced,
  because their stored values credited one player with the other's
  actions.
- **Replay Review Exchange** — post one of your 1v1 games with a question
  and get reviews pinned to exact replay moments and map points. The
  opponent is always redacted ("Opponent (Zerg, ~4,100 MMR)"), the asker can
  stay anonymous, and a request grants read-only access to that one game's
  analysis until it closes. Reviewers' leagues are verified from their own
  synced ladder games; helpful, best and upvoted reviews earn karma, badges
  and an opt-in weekly leaderboard. Includes the public `/reviews` board
  (Hot/New/Top), a "My reviews" page (your requests, your reviews and
  blocked reviewers), report-driven auto-hide wired into the existing moderation
  queue, blocks, database-backed rate limits, in-app notifications with a
  header bell, a weekly digest, Reddit/Discord sharing, dynamic OG images,
  QAPage JSON-LD and a quality-gated sitemap. Off by default behind `REVIEWS_ENABLED` /
  `NEXT_PUBLIC_REVIEWS_ENABLED` (`off` → `admins` → `on`); see
  [`docs/reviews.md`](docs/reviews.md).
- **Private local Bot Lab and agent 0.17.0** — opt-in administrator-only bot
  sessions use a selected authenticated local agent. The full bot/training
  source lives in `apps/bot-runtime`; models, replays and SC2 execution remain
  local. Both website and API gates default off, with no navigation entry or
  ML dependency in normal site requests. Session IDs survive reconnects.
- **Segmented accurate playback** — long engine recordings use immutable,
  verified R2 segments with bounded transfer and a small viewer cache. Normal
  analytics documents stay small; complete upload acknowledgements require
  verified segments. Existing inline recordings remain supported.

- **Build army checkpoints and game comparisons** — responsive build dossiers
  now open with real 4/6/8/10/12-minute army snapshots, alongside phase analysis.
  Compare a selected replay with other measured games in the same filtered
  build, including zero counts and excluding the selected game from its baseline.
  Frequency-first unit rows include when-present ranges and typical, highest,
  and absent examples that open at the recorded replay moment. Coverage,
  earlier endings, sample limits, perspective, and date range stay explicit.
  Missing or malformed samples cannot become false zero armies. This web/API
  update uses existing agent data and does not require another agent release.
- **Readable build composition on mobile and desktop** — build dossiers now
  show unit names and icons, average sampled peak-alive counts, presence
  frequency, and expandable medians, quartiles, ranges, and replay examples.
  Observed absent units count as zero; missing phase samples are excluded.
  Classified and custom builds preserve the selected game filters, and older
  sample games load independently of the recent-game list. Lifetime production
  totals remain distinct from sampled alive counts.
- **Optional accurate replay capture** — agent **0.16.9**
  (`agent-v0.16.9`) keeps StarCraft recording **off by default**. Users can
  enable it in agent Settings after a CPU-use warning, receive a notice when
  recording starts, and turn it off to stop capture. The website separates
  normal analysis **Recompute** from **Generate accurate playback**. Older
  agents cannot receive the new capture command; cached recordings remain
  viewable and reusable, including after a normal resync. No server capture
  hosting is enabled.
- **Recorded map replay with native attacks** — agent **0.16.6**
  (`agent-v0.16.6`) records sampled unit paths, global creep, supported spell
  effects, and weapon activity through the installed StarCraft II engine.
  The web viewer adds 37 native attack animations with observed aiming cues.
  Update the agent and select **Generate accurate playback** for existing
  games; the paired computer needs StarCraft II and the original replay.
- **Exact barcode group and camera habits** — v3 signatures match unit/building
  membership for groups 0–9, verified same-unit group pairs, and opening setup
  order/timing. Camera evidence covers all eight bookmark slots, save order,
  first-save timing, and observed return rhythm globally and per slot. Expanded
  comparisons show actual opening examples and repeated habits across games.
  Missing or poorly decoded membership cannot become a strong matching signal.
  Ships in agent **0.16.5** (`agent-v0.16.5`); existing games need a full Re-sync.
- **Detailed barcode identity evidence** — v2 replay signatures compare group
  assignments, steals, first-use times, usage by game phase, recall cadence,
  commands after recalls, queued/repeated commands, and camera/selection
  observations. Evidence details show measured values, sample counts, group
  command names, missing channels, and consistency across games. All application
  evidence comes from actual replays; physical keystrokes and key bindings are
  unavailable. Ships in agent **0.16.4** (`agent-v0.16.4`); existing history
  needs a full Re-sync with the updated agent.
- **Offline identity retrieval audit** — reusable tools evaluate real replay
  files with disjoint query/reference replays and the production scorer. The
  report distinguishes same-account retrieval from unverified alternate-account
  identity and uncalibrated probability estimates.

### Removed

- **The public `/meta` page** — the Ladder Meta Radar page is replaced by
  `/guides`, which covers the same openers with more depth; `/meta` links
  redirect there (or to the home page while guides are switched off). The
  signed-in Ladder Pulse keeps its meta view and now links to the matching
  guide. `GET /v1/meta/ladder` is unchanged.

### Fixed

- Kick stream-control consent and refresh verify the active user grant's
  actual permissions through token introspection before accepting them. A
  rejected permission upgrade preserves the existing notification connection.
- Connected-account badges distinguish notifications from stream controls;
  paired desktop agents share controls through the same SC2Tools account.
- **Agent 0.18.3: YouTube discovery stays responsive through consent.** While
  a YouTube consent just started in the browser is still open, the agent keeps
  trying to load the channel and keys at a steady pace without spending its
  bounded retries, so the first attempt after approval loads them; Twitch and
  Kick consents no longer restart YouTube's retries. The Streams headline
  reports a completed consent, a lost connection or a successful background
  load instead of asking the user to keep waiting. Discovery wording matches
  the connection mode, a loading state no longer carries a previous failure's
  status, a server without stream controls is not retried automatically, and
  a channel with one reusable key is told that two are needed.
- **Agent 0.18.2: YouTube setup dropdowns load on their own.** An account that
  had already approved YouTube stream control showed empty Channel and
  reusable-key dropdowns until Refresh keys was pressed, because the agent
  recognized the authorization without loading the channel catalog. The
  Streams page now loads the channel and key names after startup, after
  Refresh connections, and shortly after a completed consent, retries a
  failed load three times with growing delays, and shows what went wrong in
  plain words. Nothing is chosen automatically: channel, keys, visibility and
  audience still require the user's explicit selection and Save. Scrolling
  the page over an unfocused dropdown no longer changes a saved choice.

- YouTube stream setup reports the provider's HTTP status when its catalog
  cannot be loaded, so support can distinguish a rejected request from a
  provider outage. Provider bodies and credentials remain private.

- **Agent 0.17.10 / replay engine 1.6.9 build classification** — preserve
  PvZ two-Stargate Void Ray and Phoenix openings through later Carrier or
  Tempest transitions. Capital rushes use the first real capital unit and
  respect earlier Robo/Twilight transitions. Hatch First labels now require
  the natural Hatchery before the Pool. Regression tests also cover the
  existing Terran starting-base and two-base timing rules. Re-sync or
  Recompute refreshes previously uploaded games.

- **Clicking a second Stargate in the build editor asks for two** — a rule
  added from the source replay timeline passes on one Stargate or one Void
  Ray, and a second click on the same unit or building was refused as
  "already in your rules". A custom build saved as "2 Stargate Void Ray"
  therefore matched any Stargate game with a single Void Ray, and because
  saved builds relabel games ahead of the built-in classifier, a Carrier
  rush with one Void Ray showed that name instead of "PvZ - Carrier Rush".
  A later row of something already in the rules now shows "At least N";
  clicking it adds "at least N before then" next to the first one's
  deadline (the 2nd Stargate asks for 2, the 4th Void Ray for 4), or raises
  that count if it is already there. It is not offered when another rule
  caps the count lower, or when editing a saved build, whose timeline is
  rebuilt from its rules. Builds saved before this keep their rules; in the
  editor, raise the number on a rule to require more.
- **Lurker Dens and Lurkers are recorded, so rules about them can match
  (agent 0.17.8, engine 1.6.7)** — no replay ever logged a Lurker Den or a
  Lurker. The replay types the den `LurkerDenMP`, a name the engine did not
  know, and a Lurker is a Hydralisk that changes type in place rather than a
  unit that is born, which the engine read only for structures. A custom
  rule such as "Lurker before 10:00" or "Lurker Den before 8:00" therefore
  never matched and "no Lurker before 10:00" matched every game, on the
  desktop and on the website alike, and the built-in "ZvT / ZvP - Lurker
  Contain" labels could not fire. The den is now logged as `LurkerDen` when
  it is started and each Lurker as `LurkerMP` (the replay's name for it)
  when its morph finishes; rules compare its start, 18 s earlier, and
  burrowing and unburrowing do not log it again. The guide milestone and the
  Ghost Build step for the Lurker Den read the same name. Games already
  uploaded gain these lines once the replay is re-synced with the new agent.
- **Banelings, Ravagers, Brood Lords, Overseers and Transport Overlords are
  recorded (agent 0.17.9, engine 1.6.8)** — these units morph from another
  unit, which the replay reports as a change of type rather than a birth, and
  the engine read that only for structures and Lurkers. Ravagers, Brood Lords,
  Overseers and Transport Overlords were never logged on any patch; Banelings
  were logged up to patch 5.0.5 and have not been since 5.0.11 at the latest,
  when the game began reporting them the same way. A custom rule about any of
  them could not match on the desktop or the website ("no Baneling before
  5:00" matched every game), and the built-in Ling Bane Bust, Ling Bane Muta,
  12 Pool into Baneling, Ling Bane All-in and "ZvZ - Roach Ravager" labels
  could not fire. Each unit is now logged once, when its morph finishes:
  burrowing, unburrowing and Oversight mode do not log it again, and on
  patches up to 5.0.5, where a Baneling is logged when it is born, it is not
  logged a second time. Rules compare the morph's start. The Ravager's morph
  is 12 s (the table still had the 9 s it took up to 5.0.5) and the Transport
  Overlord's 15 s was missing. The "2 Base Roach/Ravager" labels count Roaches
  as they are born, so a Roach that becomes a Ravager is counted once. On
  1,390 real Zerg games the labels of 30 changed: 10 of 1,229 ZvP games (9 to
  Ling Bane Muta, 1 to Ling Bane Bust), 1 of 87 ZvT and 19 of 74 ZvZ, all 19
  to "ZvZ - Roach Ravager". Games already uploaded gain the lines once the
  replay is re-synced with the new agent.
- **Vikings, Swarm Hosts and Lurkers are timed from when they were started,
  like every other unit** — the build-order timeline rewinds a unit from the
  moment it finished to the moment it was queued, but the build-time table
  listed these three under their display names while replays call them
  `VikingFighter`, `SwarmHostMP` and `LurkerMP`, so they stayed at their
  finish time: a Viking queued at 4:40 showed at 5:10, and a custom-build
  rule such as "Viking before 5:00" was checked against 5:10. They now
  rewind by 30 s (Viking), 29 s (Swarm Host) and 18 s (Lurker). This applies
  to games already synced too: those units move earlier on existing build
  orders, and a custom build with a timed rule on one of them can match (or
  stop matching) games it didn't before. Trends Explorer also starts
  offering the first Viking, Swarm Host and Lurker as milestones, for games
  synced from now on.
- **A custom build matches the same games on the desktop and on the
  website (agent 0.17.7, engine 1.6.6)** — the replay engine in the Windows
  agent and the website's reclassifier evaluated a saved build's rules
  differently, so one build could be tagged by one and not the other. Three
  differences are gone:
  - *"Proxied" no longer means a third base.* A proxy rule counted any
    structure more than 50 units from its owner's main, and a standard third
    Hatchery, Nexus or Command Center (and its gas, Spine and Spore
    Crawlers) sits 50-80 units out on most maps: "proxied Hatchery before
    4:00" matched ordinary macro games, and saving a build from such a game
    marked its third base as a proxy. Town halls, gas and Spine / Spore
    Crawlers now need more than 80 units, the test the built-in "Zerg -
    Proxy Hatch" label already used; every other structure keeps 50. The
    agent's proxy list, the desktop classifier, the website and the offline
    proxy heatmap share the one rule.
  - *Rule times are start times on both sides.* The build editor saves "by
    4:00" off the timeline of when things were started, and the website
    compared starts, but the desktop compared when units, upgrades and
    morphs (Lair, Orbital Command, Warp Gate) finished. A Stalker started at
    3:40 and finished at 4:10 passed "Stalker before 4:00" on the website
    only. The desktop now rewinds by the same build times, including the
    8-worker patch 5.0.16's for games played on it.
  - *Zergling speed and Overlord speed rules work on the desktop.* The
    replay names those two upgrades in lower case, which the desktop's rule
    matcher refused, so a rule on either never matched there.

  Games an older agent already uploaded are re-checked on the website: your
  own third bases are dropped from the proxy list using your main's stored
  position. An opponent's main isn't stored, so a proxy rule about their
  town hall, gas or crawlers reads "unknown" for those games (their current
  label is kept) until the replay is re-synced with the new agent. Both
  evaluators now run one shared set of cases in their test suites, along
  with a shared copy of the build-time table.
- **Map Intel proxy heatmaps no longer show third bases** — for games
  uploaded by agents 0.16.0 to 0.17.6, the "My proxies" and "Opponent
  proxies" heatmaps plotted a standard third base and its gas, Spine and
  Spore Crawlers as proxies. Both heatmaps now use the 80-unit rule above
  for those games. Your own third bases are dropped using your main's stored
  position. An opponent's main isn't stored, so their town halls, gas and
  crawlers are left off the heatmap for those games: this hides the rare
  real proxy Hatchery until the replay is re-synced with the new agent, and
  their proxy Barracks, Gateways, Pylons and cannons still show.
- **Build detection: a proxy Robo is no longer called "Proxy 2 Gate", and
  openers that take an early natural keep their tech label (agent 0.17.7,
  engine 1.6.6)** — a review of the build classifier for the 12-worker game
  found several rules that have mislabelled games since well before patch
  5.0.16, so none of this was caused by the 8-pool / 12-pool revert:
  - *PvP proxy builds are told apart by timing.* "PvP - Proxy 2 Gate" fired
    on ANY forward Gateway started before 4:30, so a proxy Robo (home
    Gateways at 0:38 and 1:11, a proxy Pylon with the Robotics Facility at
    2:16 and a third Gateway beside it) was labelled Proxy 2 Gate on every
    game. A true proxy 2 or 3 Gate has its Gateways down between ~0:30 and
    ~1:15; the rule now requires a forward Gateway started by 1:45, and a
    forward Gateway in the 2:00-3:00 band (proxy Robo, proxy Stargate, a 3-4
    Gate with a proxy Gateway) is not one. The same timing rule now labels
    an opponent's proxy 2 Gate ("Protoss - Proxy 2 Gate", previously named
    by unit composition) and the new "PvT - Proxy 2 Gate" / "PvZ - Proxy 2
    Gate", and "Protoss - Proxy 4 Gate" uses the shared 50-unit proxy test
    (a 3-Gateway natural wall is no longer a proxy).
  - *A tech building before the natural makes it a tech opener.* "PvP - 1
    Gate Expand" (and Strange's) returned before any tech rule ran, so with
    the natural down before 5:00 — routine with 12 workers — Stargate,
    Phoenix, AlphaStar, Blink Stalker and Rail's games were all "1 Gate
    Expand", exactly what "2 Gate Expand" already guarded against. The
    expand labels now yield to the tech rules and are kept only when no
    tech rule recognises the game, so nothing falls to "Macro Transition
    (Unclassified)" that didn't before. New "PvP - Robo Opener" (a home
    Robotics Facility as the first tech, the most common PvP opening, which
    had no label) and "PvP - Proxy Stargate Opener"; "PvP - Standard
    Stargate Opener" requires the Stargate to be the first tech; "PvP -
    Rail's Blink Stalker (Robo 1st)" requires Blink and a natural (it fired
    on a 1-base Robo into Charge).
  - *Worker counts were always 0.* The replay extractor skipped Probe / SCV
    / Drone births, so every "Drone < 40" / "Probe > 40" rule read 0: a 14
    Pool was "Zerg - 12 Pool", any Spire by 7:00 was "2 Base Muta Rush",
    20 Zerglings were a "Ling Flood", and "Hatch First Macro", "Drone Macro"
    and "Protoss - Standard Macro (CIA)" could never fire. Workers are now
    counted (they stay out of build orders, timelines and heatmaps).
  - *PvT / PvZ.* "PvZ - Archon Drop" is checked before "Stargate into Robo"
    (the drop's Warp Prism used to hide it); "PvT - 2 Base Templar" no
    longer claims a 4 Gate Blink with a late Templar Archives or a 3 Gate
    Blink with a 5:30 third; "PvT - 2 Gate Blink (Fast 3rd Nexus)" no
    longer requires a Robo by 8:00; a Sentry-hallucinated Immortal no
    longer blocks "Stargate into Charge / Blink / Glaives"; a Nexus-first
    proxy Stargate is still "PvT - Proxy Void Ray/Stargate"; "PvZ - Blink
    Stalker All-in (2 Base)" needs at most two bases; the PvZ Adept Glaives
    labels drop their 4-8 Gateway cap; "PvZ - Standard charge Macro" allows
    Charge until 10:00 like the Blink macro; new "PvZ - Cannon Rush" and
    "PvZ - Proxy Stargate Opener".
  - *Terran.* "3-4 Rax Marine rush" and "3 Rax" could never fire and "2-3
    Rax Reaper rush" fired on two bases because the pre-placed Command
    Center was not counted; the "2-1-1" / "2 Base" matchup labels now need
    exactly two bases, and a proxied Factory / Starport reaches "Terran -
    Proxy 1-1-1" instead of a two-base label.
  - Morphed structures (Lair, Orbital, Warp Gate) carry their position
    instead of (0, 0), so a custom proxy rule naming one no longer matches
    every game.
  - The engine catalog gains the labels the detectors emitted without a
    description (PvP Robo into Glaives / Adept Glaives, the PvT and PvZ
    Stargate-into-X and Stargate / DT / Robo openers, Proxy Starport
    Hellion Drop, Hatch First), the /definitions page and the guide
    catalog carry the new and reworded rules, and every emitted label is
    now checked against the catalog by tests. Stored games keep their
    labels until they are re-synced or reprocessed.
- **PTR games show up on the site** — games played on the Public Test
  Realm (toon handles starting `98-`) uploaded and were stored, but the
  analyzer had no region for them. Any saved Region selection hid every
  PTR game and PTR opponent on every tab, with no way to turn them back
  on. The Region row now has a PTR pill, and selections saved before it
  existed gain PTR on the next visit. PTR games also get their own "PTR"
  line in the MMR, net-MMR and season-recap views instead of "Unknown" or
  "??". They never pick the ladder region for SC2Pulse lookups, the
  session widget, ticker facts or reviewer leagues, since SC2Pulse has no
  PTR ladder.
- **The patch filters place 5.0.16 PTR games by version** — the
  "5.0.16 · 8 workers" filter started at the live release (22 June), so
  the 5.0.16 PTR games played before it were missing, and "Before 5.0.16 ·
  12 workers" listed those 8-worker games as 12-worker. The 8-worker
  filter now goes by each game's version alone, and the 12-worker one
  excludes 5.0.16 games. The Coaching Locker's patch filters match.
- **Unit costs follow each game's patch** — the replay's units-lost panels
  and kill counts, the macro chart's army value for older uploads, and the
  roster's "Cost each" / "Total" priced every game at patch 5.0.16b, so
  12-worker games showed a Queen at 150 minerals, a Command Center at 300
  and a Planetary Fortress at 250/150. Games played outside 5.0.16 now use
  the 12-worker balance (Queen 175, Command Center 400, Planetary Fortress
  150/150); 5.0.16 games keep the 5.0.16b costs. The patch comes from the
  replay's version, or its date when the version isn't known. This covers
  the game page, the macro breakdown, /try and the admin view. Review
  pages, which don't carry the game's version or date, use the 12-worker
  costs. The roster now shows a Ravager, Lurker and Brood Lord at their
  full 3, 3 and 4 supply.
- **The macro breakdown prices units by the game's own patch** — the macro
  breakdown opened from a games table or the replay library, and the admin
  game view, picked the patch from the replay's date alone, so a 5.0.17
  game played while 5.0.16 is still the live ladder patch was priced at
  the 8-worker 5.0.16b costs. They now go by the replay's version first,
  like the game page, and fall back to the date only when the version
  isn't known.
- **Replay reviews show your real league in each region** — a reviewer's
  league was guessed from the MMR in their synced games, and only 6,500 MMR
  and up counted as Grandmaster. A 5,350 NA Grandmaster therefore showed as
  "Master", and every region was merged into one label. Each region now
  uses the league SC2Pulse has for that account this season, for example
  "Grandmaster Protoss (NA, EU)". Only accounts found in the reviewer's own
  synced ladder games are looked up. When SC2Pulse has no team for a
  region, or is down, that region falls back to its games' MMR. The
  change applies to the "You" card, review badges, the leaderboard and
  public profiles. Cached results are refreshed on the next read.
- **The Guides hub says which games its win rates cover** — the matchup
  tiles were headed "What's winning this week", but their win rates cover
  every ladder game since patch 5.0.16; only the arrows compare with last
  week. They now read "What's winning since patch 5.0.16".
- **APM matches StarCraft II** — agent **0.17.3** (`agent-v0.17.3`) uses
  the APM StarCraft II records in each replay for both players, so the
  macro breakdown, the replay page and the league benchmarks show the
  game's own number. Counting replay events read about 14% low (a game SC2
  recorded at 221 APM showed 196): a hotkey plus a target click is one
  replay event, while SC2 most likely counts both inputs. The APM timeline
  is scaled to SC2's number; replays too old to record it are still
  counted from events, now including repeated hotkey presses such as
  queueing several workers. APM curves are marked version 3. Use
  **Recompute** on a game, or **Re-sync**, to update games already
  uploaded.
- **APM and spending quotient reach the website** — agent **0.17.2**
  (`agent-v0.17.2`) sends each game's average APM and spending quotient.
  Both were empty on every game because the agent read them from a player
  record that never had them, so the battle card's spending quotient and
  the league benchmark tables had nothing to show. APM counts every
  command, selection and control-group action over the time the player
  was in the game, matching the in-game counter. Use **Re-sync** or
  **Recompute** to fill in games already uploaded.
- **APM curve credits each player with their own actions** — the agent
  matched sc2reader's 0-based user id against the 1-based player slot, so
  player 1 was credited with player 2's actions and player 2 always read
  zero. Agent **0.17.2** fixes the attribution and marks its curves as
  version 2; the website ignores older curves. The curve's last window
  also runs to the end of the game, so a game that ends a second past a
  window boundary no longer finishes on a reading of zero. Re-sync to
  redraw older games.
- **Map Intel death zones have data** — the "where your army died" heatmap
  was always empty: it expected loss totals the battle detector never
  produced. Agent **0.17.2** measures each fight's army value lost on both
  sides and records the fights you lost where your units died, weighted by
  the net loss.
- **All six Arcade badges can be earned** — only Buildle Brain had award
  logic. Streak Hunter, Closer and Detective now unlock after five straight
  days with every answer correct, Veto Sleuth after three correct Streak
  Veto answers in a row, and Tycoon after five straight green Stock Market
  weeks.
- **Arcade progress no longer overwrites itself** — each Arcade surface
  kept its own copy of your saved progress and saved it whole, so the last
  save erased the others' changes. Locking a Stock Market portfolio, for
  example, dropped the XP and play record saved alongside it (Buildle, Bingo
  and Higher or Lower had the same problem). All surfaces now share one
  saved state and send one combined save.
- **Stock Market weeks settle** — the weekly leaderboard only ever received
  the 0% placeholder posted at lock-in. The first time you open the market
  in a new week, last week's portfolio settles at the prices you see, its
  result is shown, and public locks post their real P&L to the leaderboard.
- **Public profiles are reachable** — nothing linked to `/p/<handle>`. Author
  pages now link to the player's profile, and Settings → Profile shows your
  profile link (or how to turn it on).
- **Current overlay and Arcade counts** — the sign-up page and README said
  15 overlay widgets (there are 30) and the Arcade README listed 16 modes
  (there are 18). The sign-up page now reads the tested product facts, and
  the unused copy of the old landing page, which carried more stale counts,
  was removed.

- **Macro breakdown match timeline and roster** — the chart is now a match
  timeline with a switch between army value, workers, supply and income
  (shown with your race's in-game icons), you in blue and the opponent in red
  with the gap between the lines shaded for whoever leads, labelled "Supply
  Blocked" bands (with an on/off switch), a dashed crosshair, a dark tooltip,
  and a Game time / you / opponent read-out with the leader's margin. It draws
  at the real screen size, so it fills the width on phones and desktops
  without stretched labels, and the desktop panel is wider. On phones the
  chart stays pinned under the header while the unit roster scrolls beneath
  it, the roster shows square unit, building and upgrade icons with the count
  on the corner, and a sideways drag scrubs the chart while vertical drags
  still scroll the page. Upgrades no longer appear in the Units row as
  separate "1" chips for each level: each upgrade line shows once in the
  Upgrades row at its level (1, 2 or 3), and one-off research has no number.
  After a lost final fight the roster no longer lists units that already died
  when the army value is 0. Web-only; existing games work without another
  agent release.
- **Replays no longer stay stuck in background sync** — agent **0.17.1**
  (`agent-v0.17.1`) syncs a recorded replay's game analysis even when its
  playback cannot be split into segments. Any playback already stored for the
  game is kept. Two long recordings no longer block each other's upload, and
  a recording the server refuses no longer re-uploads its game forever. Every
  replay now ends with a visible outcome: a file that cannot be analysed or
  stays empty is named on the import card instead of leaving it at "N replay
  files remain". A restarted agent also finishes an unfinished import when only
  a few files are left.
- **Automatic map replay capture** — agent **0.16.11** (`agent-v0.16.11`)
  records detailed movement, attacks, spells and creep for new and re-synced
  games when Map replay is enabled. The website's **Generate accurate playback**
  button records one game even when automatic capture is off. Saved recordings
  are reused; capture work is serialized and fresh games take priority over
  history. For games already uploaded, use **Re-sync** once with capture on.
- **Unit forms remain accurate through replay morphs** — agent **0.16.10**
  (`agent-v0.16.10`) preserves timestamped unit forms, excludes in-progress
  cocoons and explicit hallucinations, and resolves completion events at their
  historical form. Update the agent and use normal **Recompute** or full
  **Re-sync** for existing replay history; the installer alone cannot repair
  previously stored timelines. Accurate replay capture is not required.
- **Build composition samples use the correct phase** — phase aggregates no
  longer borrow future unit samples. Common unit groups share the same filtered
  observations, remain stable when unit count rankings swap, and show explicit
  conditional medians. Tech timing uses the earliest valid observation and
  upgrade timing uses completion when available.
- **Older replay details remain readable after the R2 switch** — replay
  inspectors now recover unmigrated analysis from Mongo when the R2 object
  is absent, and partial updates preserve those saved fields. Current detail
  records take precedence over stale inline copies. Storage failures show a
  retryable error instead of a false missing-analysis message; admin empty
  states explain why a summary score can exist without chart data. No agent
  update or replay recompute is needed for analysis already in storage.
- **Background recording keeps its windows out of view** — agent **0.16.8**
  starts its StarCraft recorder off-screen without activation and suppresses
  only the capture's windows. The owned process tree stops when the agent
  exits or crashes. Capture failures are reported in SC2 Tools.
- **Large recorded replays preserve unit routes** — agent **0.16.8**
  (`agent-v0.16.8`) replaces arbitrary budget thinning with bounded position
  simplification that preserves cargo, morph and teleport boundaries. The
  viewer also follows observed fast units and moving structures without
  applying sparse tracker speed limits. Regenerate affected recordings with
  **Recompute**; the desktop agent reuses a complete matching recording, or
  captures the saved replay automatically when one is missing.
- **Replay images release unused memory** — the viewer reuses scaled sprite
  atlases, evicts historical decoded images and limits concurrent image loads.
  Visible sprites remain protected to avoid repeated loading during battles
  or zooming. Attack images remain loaded only when their animations are used.
- **Recording progress avoids repeated replay downloads** — progress now uses
  a small status response and fetches the recording after completion. Status
  checks verify ownership without loading the large replay data from storage.
- **Macro Breakdown Recompute now records map playback** — the web action
  previously only reparsed the replay, leaving limited position data even
  after updating the agent. Recompute now shares the map's recording progress
  and errors and refreshes macro analysis when the upload finishes. The
  accurate-playback control sits above the map on mobile and desktop, remains
  available for missing playback, and resumes active recordings on reopening.
- **Packaged Windows engine launch avoids bundled DLL conflicts** — agent
  **0.16.7** (`agent-v0.16.7`) starts StarCraft II with a clean DLL search path
  and retains a diagnostic log location when capture fails. Deploy the updated
  web viewer and install this agent before generating recorded playback. Agent
  notices now use 0.16.7 while release metadata loads.
- **Replay movement no longer follows invented routes** — command targets are
  no longer treated as unit positions, synthetic worker trips are removed,
  and lifecycle handling prevents duplicate and ghost units. Agent notices
  now use 0.16.6 while release metadata loads.
- **Agent notices now fall back to the published 0.16.5 release** while live
  metadata loads. The version consistency check also compares the website's
  fallback with the agent package to prevent stale labels in future releases.
- **Control-group steals no longer inflate behavioral input counts** — the
  parser recognizes the automatic buffer updates generated by a steal, avoids
  applying their removal twice, and excludes them from player recall rhythm.
- **Barcode matching no longer lets sample volume outweigh a closer fingerprint**
  — ranking uses observed fit and measurement quality, while replay counts govern
  confidence and likelihood. Generic build labels contribute limited evidence;
  sparse or ambiguous comparisons cannot establish a strong identity lead. V1
  replay signatures remain supported, and unknown-player probability remains
  meaningful when the candidate pool grows.
- **PvZ Stargate transitions now separate the four intended styles** —
  AlphaStar requires Stargate into third Nexus into Robotics Facility, with
  the Robo started by 5:30 and before Twilight; otherwise transition order and
  the first Twilight upgrade distinguish Standard Blink, Standard Charge, and
  Stargate into Glaives. Twilight may precede the third when that Nexus follows
  within four minutes. A later support Robo no longer steals an established
  Twilight macro label, and the raw `AdeptPiercingAttack` event now displays by
  its proper in-game name, Resonating Glaives.
- **Offline-agent guidance is now clear and current everywhere** — mobile and
  desktop analyzer notices identify the latest stable agent version and simply
  tell players to turn it on or install it; the version follows the live
  release feed instead of remaining pinned to an old build.
- **Hallucinated units no longer alter detected builds** — replay extraction
  and classification now discard explicit hallucinations, preventing a
  Sentry-created Phoenix from selecting a Stargate style when no real Stargate
  exists.
- **Today's game total follows the active filters** — the large games KPI now
  counts only replays in the selected date range and filter set, while the
  header continues to show lifetime synced replays.
- **Identity leads no longer disappear when an anonymous barcode has Pulse and
  MMR data** — a resolved SC2Pulse character row and ladder rating enrich the
  behavioral comparison but do not reveal the player behind an unreadable
  name. Every barcode without a readable SC2Pulse reveal now gets the private
  candidate panel, including the actionable re-sync state for older replays.
- **Centered stream alerts no longer disappear while the chat timeline still
  records the event** — TikTok follows and public YouTube subscriptions now
  carry a trusted cloud receipt timestamp for late-mount and reconnect replay
  decisions. Provider occurrence time remains intact for display and dedupe,
  but an older provider clock can no longer suppress the prominent alert or
  its configured Marine, Zealot, or other 3D visual.
- **Turning off automatic OBS scene changes takes effect immediately** — the
  agent atomically disables the running controller, cancels inbox and
  debounced scene work, and guards the startup handoff so no later phase can
  switch scenes after the setting is cleared.

### Removed

- **Unused build-order simulator** — the Build adapter page was removed in
  July, but its simulation library, reference builds and threat data stayed
  behind with nothing using them. They are deleted. The balance-patch data
  the map replayer uses to price lost units moves to `lib/sc2-patch`, and
  replay loss totals are unchanged.

### Changed

- **Custom build rules read in plain words** — each rule in the build
  editor says how many it needs with one word and a visible number (At
  least, Exactly, At most or None), then "before" and its time, picked from
  a menu instead of clicking ⚙ to cycle a ✓ ✗ ≤ = ≥ badge. A sentence under
  each rule says what passes, such as "Passes with 0 or 1 Stargate started
  before 6:00 — games with none pass too.", and typing 2 into an "At least
  1" rule asks for two. The add buttons, the timeline's "At least 2" chip
  and a collapsed "How rules count" guide use the same words, and "Must be
  proxied" is now "Only count proxied", shown only for buildings. The editor
  warns when the build's name says "2 Stargate" but its rules pass with one
  (with a Require 2 button), or when every rule would also pass a game that
  has none of it. Almost-matches in the preview say what was missed, for
  example "Needs at least 4 Void Rays before 10:00 — this game had 1.", and
  the older step editor reads each step as at least that many started
  before its time. Saved builds keep their rules exactly as they are, and
  opening one changes nothing.
- **Trends win rates get an "All" sample and sit together** — the Win rate
  card's game-sample switch adds All beside 30 / 60 / 100, drawing the
  win rate over every game in the date range up to each point. Win rate
  by matchup over time now has the same four-option switch in its own
  card (it starts at 30 games, up from a fixed 20) and moves from Time &
  activity to directly beneath the Win rate card.
- **StarCraft II is back to 12 starting workers (5.0.17)** — build orders
  follow the 12-worker game again from 30 September 2026:
  - The four pool-first openers are named "12 Pool" again ("Zerg - 12
    Pool", "ZvP - 12 Pool Rush", "ZvZ - 12 Pool into Baneling", "ZvZ - 12
    Pool Speedling"). Old `/guides/…/8-pool` links redirect to the 12 Pool
    pages.
    - Games played on the 8-worker patch 5.0.16 keep the "8 Pool" names; the
      rule that detects the opener is unchanged.
    - Uploads get their own patch's name, whatever an older agent sends.
    - The one-shot script
      `apps/api/src/db/migrations/2026-09-30-rename-8-pool-builds.js` does the
      same for labels already stored on games and guide samples, and moves
      the 8 Pool guides' admin notes to the 12 Pool guides.
    - The stream overlay's cheese alert also fires on 12 Pool.
  - The analyzer's date filter adds **After 5.0.17 · 12 workers**, the new
    default, and the 8-worker filter is now **5.0.16 · 8 workers**. Both keep
    each game by the patch it was played on: the ladder stays on 5.0.16
    after the 5.0.17 notes, and those games count as 8 workers, while games
    on the 5.0.17 PTR count as 12. A game with no version falls back to its
    date, which counts as 8 workers from 5.0.16 until 5.0.17 reaches the live
    ladder. A saved "After 5.0.16" filter moves to the 12-worker one. The
    Coaching Locker's filters match.
    - Every analyzer tab, the Opponents list and opponent profiles apply the
      patch through the new `patch_era` query parameter (`after` or
      `before`).
  - Build guides and the Ladder Pulse now treat the 12-worker game as current.
    That covers games before 5.0.16 and games from 5.0.17 on; the 8-worker
    patch is the previous era (`?era=before`). A game's release string
    decides (5.0.16.x is 8 workers), then its build, then its date.
    - Guide pages speak in workers: "with 12 starting workers", or "on the
      8-worker patch 5.0.16".
    - Stored guide samples are relabelled on the next stats run, and weekly
      trends start fresh.
    - Channel videos from the 8-worker patch no longer appear on guides by
      themselves. Pin one on a build guide under /admin/guides to show it.
  - Build-order step times use the 12-worker unit times again (Adept 27 s,
    High and Dark Templar 39 s, Reaper 32 s, Warp Gate morph 7 s). Games
    played on 5.0.16 keep that patch's times.

- **Guide videos are split by starting workers** — the 12-worker build order
  videos are the prominent section on /guides, and the videos recorded on the
  8-worker patch 5.0.16 move to their own collapsed "8-worker patch videos"
  list at the foot of the hub, each matchup page and the build and counter
  guides they match.
  - The hub's video row is now **12-worker build order videos**. Until the
    first one is published it says they are on the way and keeps the
    Subscribe link.
  - A build guide still embeds an 8-worker video only when it is pinned under
    /admin/guides, and now labels it "Recorded on the 8-worker patch 5.0.16".
  - The hub links the channel's YouTube playlist for each kind once
    `GUIDES_YOUTUBE_PLAYLIST_12_WORKER` and `GUIDES_YOUTUBE_PLAYLIST_8_WORKER`
    are set on the API.
  - A video counts as 8-worker when it was published between the 5.0.16
    release and the 5.0.17 notes on 30 September 2026.
- **Cleaner Google Analytics data** — page views report the page URL with
  IDs collapsed (for example `/app/game/:gameId`) and only campaign
  parameters kept, so `/?source=pwa` no longer doubles up; admin, overlay,
  dock and replay-file pages are not tracked; admins' browsers are tagged
  as internal traffic; and a new account sends one `sign_up` event.
- **Mac and Linux visitors are pointed at the browser analyzer** — when
  there is no installer for their system, /download leads with /try (while
  it is open to everyone) and its run-from-source steps use `python3`. The
  page's structured data names Windows 10 and 11, and the sign-up page no
  longer quotes an old "450 MB" download size.
- **Home and /try headings say what the pages are** — "StarCraft II replay
  analyzer & stream overlays" and "Free StarCraft II replay analyzer".
- **Guide descriptions label both win rates** — when a guide's title quotes
  its win rate against one league, the search description gives that rate
  and the overall one, each named.
- **Sitemap dates are real** — each static page's `lastmod` is the date it
  last changed, and `/reviews` uses its newest review, instead of the time
  of the request.
- **Old /optimizer links land on /guides** (or the home page while guides
  are switched off).
- **Match timeline plots several metrics at once** — the Army / Workers /
  Supply / Income / APM switch in the macro breakdown is now a set of
  toggles, with an "All" segment to turn every metric on or off. One metric
  keeps its real scale and lead shading; with several on, each line is
  drawn as a share of its game peak (one 0%–"Peak" axis rather than
  stacked value axes), keeps the you-blue / opponent-red colours and gets
  its own line pattern, which the lit switch segments show as a legend.
  The dark hover card becomes a small table — one row per metric, the
  leader's value underlined in their colour, the margin on wider screens —
  and the read-out under the chart gets one column per metric. On phones
  the card moves to the top or bottom of the plot, whichever hides fewer
  of the inspected points.
- **Tapping off the Match timeline closes its hover card** — a click or
  tap anywhere off the chart now closes the card and releases the lock,
  keeping the inspected moment in the crosshair, read-out and roster.
  Scrolling (touch, wheel or scrollbar) still never closes it, and taps
  on the chart's own controls (metric switch, supply-block switch) leave
  it open.
- **Daily Pulse now appears before Ladder Pulse on Today** — the page and its
  loading state share the same more useful information order.
- **Every analyzer section is now a real URL** — the dashboard's seven
  client-side tabs became routes: `/app/opponents`, `/app/strategies`,
  `/app/trends`, `/app/macro`, `/app/maps`, `/app/builds`, `/app/arcade`,
  with each opponent dossier at `/app/opponents/<pulseId>`. Bookmarks,
  refresh, the browser Back button and sharing a section with a teammate
  all work now; opening a dossier no longer destroys the list behind it.
  The old URL shapes keep working: `/app?opponent=<id>` redirects to the
  dossier route and `/app?tab=<id>` to its section, so pre-redesign links
  and the game page's "Back to opponent" path land correctly. Sections
  code-split per route — Today's first load carries ~22 kB of
  route-specific JS instead of the whole analyzer.

- **The command rail now carries the whole product, on every device** —
  Settings, the custom-build library, Community, Meta, Devices and Admin
  moved off the marketing header and into the same chrome as /app, so
  the mobile hamburger is gone from the signed-in product entirely:
  every surface gets the rail on desktop and the bottom tab bar plus
  More sheet on phones. Admin's own nested hamburger and slide-in drawer
  became a horizontal section strip, matching the pattern Settings
  already used — one menu per screen instead of two. /meta and
  /community stay reachable signed-out: the shell's structure is
  identical either way and only its contents swap (public destinations
  and sign-in CTAs instead of the section rail and account button), so
  a shared community link never shifts layout while Clerk resolves.
  The context bar defers its `<h1>` to pages that carry their own title,
  so no surface ships two.

- **One navigation system: the command rail** — /app routes swapped the
  marketing header plus in-page tab column for an app shell: a 64 px icon
  rail (expands on hover/focus) carrying Today, all seven sections, the
  custom-build library, agent, settings, meta, community and (for admins)
  admin; a slim sticky context bar with the section name, live sync
  status, theme toggle and account button; and on phones a bottom tab bar
  (Today · Opponents · Builds · Maps · More-sheet) instead of the modal
  section picker. The ten stacked header blocks above the first data row
  collapsed into that one bar, and the app content area widened from the
  1,280 px marketing cap to a fluid 1,680 px — the opponent table fits
  without horizontal scrolling on desktop displays.

- **Today is the new front door** — `/app` now answers the between-games
  questions in one screen: the live-game panel, KPI strip, Ladder Pulse
  and Daily Pulse, with each pulse card deep-linking into its routed
  section. The Settings → "Default tab" preference still lands you on
  your chosen section (once per browser session). The macro report, the
  per-game replay analysis page and the map artwork pipeline are
  untouched — they inherit the new chrome and the wider canvas.

### Added

- **Coaches can assign and review structured practice plans** — a coach can set
  build-specific or total 1v1 game targets for a chosen timeframe, while both
  coach and student see live progress and the coach receives the qualifying
  replay evidence for review. Team games, free-for-alls, resumed games, and
  non-1v1 customs do not count. Students must explicitly approve the exact
  linked coach before performance or replay data is shared, can revoke access
  immediately, and coaches must select the player's calendar time zone for
  recurring targets. Account erasure also removes the user's coaching
  assignments, bookings, consent relationship, and unshared Locker media.
- **Unrevealed barcode profiles now surface private identity leads** — until an
  opponent has a readable SC2Pulse reveal, SC2 Tools compares a
  bounded ten-minute fingerprint of their control-group habits and build-order
  milestones with same-race opponents from that signed-in user's own replay
  history. The profile presents up to five candidates with likelihood, pattern
  match, sample strength, and explainable control-group / build / matchup
  evidence, while reserving visible probability for another or unknown
  player. These are
  deliberately labeled as leads rather than confirmations; sparse evidence
  lowers confidence, results are private and non-cacheable, and the behavior
  signature is excluded from every public replay projection. New evidence is
  collected by Windows Agent 0.16.1.

- **Custom builds can identify and require proxy buildings** — replay-created
  rules reuse the existing 50-unit proxy geometry and preserve the matched
  building and timing as proxy evidence. The editor exposes an optional
  proxy-only requirement for building rules, and preview, cloud
  reclassification, ingest-time tagging, community copies, and the bundled
  replay classifier all evaluate that same flag without changing older saved
  builds.

- **"Win rate by opponent MMR" now groups in 500-MMR brackets, and opens
  that way** — across a real ladder spread the old 50/100-wide bands fanned
  the card out into twenty-odd bars carrying two or three games each, so the
  win-rate line swung on single results and read as noise. The width toggle
  now offers **500** alongside Auto, 50 and 100, and the card selects it on
  load: every bar carries enough sample to mean something, and the narrower
  views stay one tap away for players whose opponents cluster tightly.
  `Auto` also stops taking credit it hasn't earned — it only reports a
  resolved width while it is the live mode, instead of echoing back whatever
  the user had picked. The API accepts `bucket_width=500` from the same
  single list of legal widths the pipeline bins with, so the wire and the
  chart cannot drift apart, and `auto` still answers 50 or 100 only: zooming
  out that far trades away detail, which stays the user's call.

- **The map replayer now draws spells** — Psi Storm, EMP, Fungal Growth,
  Corrosive Bile, Stim, Chrono Boost, Time Warp, Blinding Cloud, Parasitic
  Bomb, Purification Nova, Yamato, Scanner Sweep, MULE, Supply Drop,
  Revelation, Feedback, Neural Parasite, Contaminate, Interference Matrix,
  Anti-Armor Missile, Abduct, Caustic Spray, Guardian Shield, Force Field,
  Stasis Ward, Snipe, Nuke, Mass Recall, Salvage, Changeling, Widow Mine
  detonation, Blink, Burrow/Unburrow, Tactical Jump, Pulsar Beam and
  Graviton Beam land on the canvas at the place and second they were cast.
  The engine maps sc2reader's patch-specific raw ability names onto stable
  slugs (`core/ability_casts.py`) and reports any name it could not map so
  the next SC2 patch is a one-line mapping edit rather than an
  investigation. Casts ride in the playback payload as a new `casts` array
  (wire version 5, ~2.5% larger uploads, capped at 400 casts with the
  fight-deciding spells kept ahead of Chrono Boost spam). Payloads from
  older agents have no `casts` and render exactly as before.

- **Official creator-account notifications now cover the recognition events
  chat APIs cannot deliver reliably** — streamers can connect Twitch, Kick,
  and YouTube from Settings using provider OAuth. Signed, replay-protected
  Twitch EventSub delivers follows, channel-point rewards, subscriptions,
  resubscriptions, gift subs, cheers, and incoming raids. Kick webhooks add
  follows, channel rewards, new/renewed/gift subscriptions, and KICKs gifts;
  YouTube adds best-effort recent public channel subscriptions. Public-chat
  and official copies are paired one-for-one in either arrival order, so the
  durable official record cannot produce a second card, sound, or XP award.
  Tokens are encrypted in a dedicated server-side vault, webhook deliveries are durably
  de-duplicated and replayed to reconnecting overlays, and periodic health
  checks repair expiring or missing provider subscriptions automatically.
  Twitch grants are validated on startup and hourly, refreshed reactively,
  and disconnected safely when the provider says reauthorization is required.

- **Build Roulette can now roll the opening Gateway units as a second act** —
  every Protoss build can independently draw one or two units with equal or
  custom odds, using real unit portraits and one of three animated reveal
  styles after the build-order result has fully cleared.

### Fixed

- **The map replay now fills the space it is given, and is legible in
  both themes** — the replay stage was two bugs in a trenchcoat. The
  canvas measured the box that CONTAINED it while sitting inside a
  shrink-to-fit flex item, so the wrapper's width came from the canvas
  and the canvas's width came from the wrapper: a circular measurement
  that settled on the 240 px floor on its first pass and never grew,
  which is why a 700 px column rendered a postage stamp. The canvas is
  now absolutely positioned (it contributes nothing to the box being
  measured) and the stage lays out as a real video player — a definite
  height at `xl`, fixed top bar and transport dock, and a middle band
  that takes everything left over — so the map is ~2.8x wider on a
  1512 px window and ~3.3x on a 1080p one, and fullscreen finally uses
  the whole screen instead of letterboxing to 84% of it.

  Separately, the stage paints itself near-black in BOTH themes while
  every panel inside it was built from the app's design tokens, which
  resolve against the PAGE's ground: in the light theme that meant
  near-black ink on a near-black stage — the top-bar numbers, the
  opening line and the whole build feed were effectively invisible, and
  even in dark the panel borders had all but vanished. The stage now
  carries its own colour scope (`.replay-scope`) whose tokens are
  picked against that ground (7.4:1 for the dimmest label, 17.4:1 for
  the numbers), so it renders identically whatever theme the page is
  in, native scrollbars and range inputs included.

  The HUD around it was rebuilt to match: the scoreboard shows a value
  over a visible label instead of a cross-platform glyph soup with the
  meaning hidden in a tooltip, and sheds its least decisive stats
  before it truncates on narrow windows; the build feed's lookahead
  rows dim their CONTENT rather than the whole row, so a row never
  loses the side stripe that says who built it; the build rail's
  controls sit in two fixed rows instead of one that wrapped
  unpredictably around real player names; the scrubber, phase bands and
  transport buttons are styled as one transport rather than an OS
  widget; and the map's zoom / reset / fullscreen controls are real
  icons on a glass toolbar riding the map's own corner.

- **The army-graph roster now tells you what each chip is, and stops
  drawing structures small** — every unit, building and upgrade chip is a
  button: click or tap one and a dialog names it ("Cybernetics Core", not
  a 22 px thumbnail), reports how many were on the field at the hovered
  second, and gives the mineral / gas / supply cost each and for the
  group. Previously the name lived only in a `title` tooltip, which no
  touch device has ever shown, so on a phone the roster was a row of
  unidentifiable renders. The chips also carry their name as an
  accessible label now, and the tap target grows on small screens
  without changing desktop density. Separately, the pre-rendered 128 px
  roster icons were never framed consistently — units run edge to edge
  (Marine 98 % of the frame) while structures kept a wide transparent
  margin (Nexus 67 %, Dark Shrine 58 %) — so a Nexus drew two thirds the
  pixels of the Marine beside it. `scripts/gen-sprite-icon-fit.mjs`
  measures every icon's opaque bounds into
  `lib/spriteIconFit.generated.ts`, and the chips scale that dead margin
  away in CSS. Nothing reflows (the correction is a transform, so the
  layout box is unchanged) and no asset is rewritten, which matters
  because the icons ship from R2 under a one-year immutable cache.
  Finally, a tiered upgrade chip's number is its LEVEL, not a quantity —
  the caption said "3 × ProtossGroundWeaponsLevel3" and now reads
  "Protoss Ground Weapons — Level 3".

- **Connecting Twitch no longer sticks on "Needs retry" with "subscription
  already exists"** — Twitch identifies an EventSub subscription by type,
  version and condition, not by the callback it points at, so a subscription
  left behind by a failed callback verification, an exhausted delivery budget, a
  revoked grant or an earlier callback URL kept refusing its own replacement.
  Reconnecting now clears whatever still holds each slot before recreating it,
  recovers from a conflict the broadcaster-scoped listing did not return, and
  prunes duplicate rows on retired callbacks that would otherwise double an
  alert. A conflict that genuinely cannot be replaced is reported with the event
  type that failed instead of a raw provider string.

- **Incoming raids now update the Stream Dock audience immediately** — Twitch
  raids and Kick hosts temporarily raise that platform's displayed count while
  its official viewer API catches up. Replayed/stale events and duplicate event
  IDs are ignored, refreshed official totals replace the temporary floor
  without double-counting, and a hard expiry prevents a lagging platform from
  leaving the audience permanently inflated.

- **Starting Soon / BRB B-roll now stays continuous on every OBS canvas** —
  the topmost horizontal manual cover now uses the same highlight reel as the
  vertical scene, and separate players follow one server-owned shuffle order,
  clip, and wall-clock offset through reconnects, skips, and library changes.
  OBS assigns one explicit `?audio=1` owner and marks every other landscape or
  portrait copy `?audio=0`, preventing doubled or phase-shifted sound even when
  multiple 1920x1080 sources stay loaded. Ordered and shuffled playlists restart
  after their last clip, and ordinary handoffs keep the video visible.

- **Four-platform supporter activity now reaches both alerts and the unified
  chat timeline** — Twitch cheers, YouTube Super Stickers, gifted memberships
  and Jewels combos, plus TikTok follows, subscriptions, shares, gifts and
  diamond totals are normalized into visible event cards. Alert bursts queue
  instead of replacing people, large membership bundles keep every recipient,
  and native-size alert/chat copies render on each canvas while one explicitly
  elected Live/Vertical source owns sounds, TTS and message dings. Generated
  visual followers stay silent, preserving their intended dimensions without
  doubled audio. Existing fingerprint-matched layouts are repaired safely on
  reconnect. Settings now includes official Twitch, Kick and YouTube account
  connections for durable follows, rewards, subscriptions, gifts, cheers,
  raids, and best-effort public YouTube subscriptions; overlapping live-chat
  copies are paired so every action appears once.

- **YouTube messages no longer disappear from Stream Dock while the overlay keeps
  receiving them** — rate-limited clients retain their exact chat cursor and
  recover the missed batch, messages posted during the first poll are kept, and
  idle poll widgets no longer spend the shared YouTube request budget.

- **Recent TikTok activity now appears in every connected Stream Dock and
  widget** — the relay retains a bounded chat and recognition-event backlog for
  surfaces sharing one upstream connection and de-duplicates reconnect frames.
  Late timeline surfaces receive replay-marked follows, gifts and subscriptions.
  The alert source recognizes a few-seconds-late arrival but suppresses stale
  replayed toasts and sounds.

- **Skill Fingerprints no longer collapse to Balanced All-Rounder while their
  population benchmark is building** — missing or undersampled calibration used
  to turn every naming score into zero, so changing the timeframe could change
  all three measured traits without changing the archetype. The provisional
  path now composes every rated trait directly (up to all 175 combinations),
  clearly marks the name as provisional, and never uses spectrum-marker pixels
  as a substitute for population evidence.

- **Matchup performance numbers no longer spill out of their boxes** — the
  card shared a three-column row with the other two evidence panels, leaving
  roughly 110px per matchup on a wide screen, and a three-decimal win rate did
  not fit. Matchup performance now takes a full-width row of its own, stacks
  one matchup per row on phones, and shows win rates and point gaps to one
  decimal.

- **Cheeser detection now has the missing distribution gate** — an early-game
  profile fires when at least 80% of valid replay durations end before 5:00,
  so one long outlier can no longer turn nineteen four-minute games into a
  highly distinctive Flexible Pacer.
- **The Skill Fingerprint now follows the dashboard date range** — the card
  previously read a fixed window of your 50 most recent games in a matchup and
  ignored the filter bar entirely, so changing the time frame did nothing.
  It now reads the same cohort as every other analyzer card (date range,
  ladder-vs-custom, regions, map, exclude-too-short) and refreshes when new
  replays arrive. Your race and matchup still come from the card's own picker,
  and the build, MMR, opponent-strategy, leak and macro-score filters stay out
  because each of them would redefine one of the tracks it measures — the card
  now says so when one is active. A range too narrow to rate shows progress
  toward each track and a one-click way back to all time, instead of a dead
  end.

### Changed

- **Skill Fingerprint game-length bands now match how 1v1 games actually end**
  — Timing Attacker covers 5:00 through 10:00 rather than 5:00 through 7:00,
  Mid-Game Maestro starts above 10:00, and Long-Game Lean now applies to
  averages over 10:00 instead of over 15:00, so Flexible Pacer no longer
  swallows every ten-to-fifteen-minute player. Late-Game Master still needs 80%
  of games past 15:00, and the distribution card reports the new
  under-5:00 / 5:00–10:00 / 10:00–15:00 / over-15:00 bands. Existing pace labels
  and some archetype names will change.
- **Matchup edge is written in plain language** — the five tier descriptions
  said things like "strength-side result below the 10-point endpoint"; they now
  say "up to 10 points better". The evidence line under the track is two short
  sentences instead of a paragraph about anchors and tie-breaks, win rates and
  point gaps display to one decimal instead of three, and the endpoint
  mechanics stay in the methodology panel where they belong.

- **Archetype distinctiveness is now calibrated against players, not pixels** —
  a nightly reference gives each qualifying player/matchup window one vote.
  Continuous repertoire, pace, and moderate matchup measures use two-sided
  empirical percentiles with correct midranks for ties; distribution and
  endpoint signatures use tier rarity. Marker positions remain unchanged as
  visual evidence, but no longer decide the name, and the former Two-Speed
  special case is gone.
- **Skill Fingerprints now explain and reward practiced variety, timing shape,
  and matchup balance** — build repertoire separates detected names from an
  Shannon-entropy effective count and adds One-Trick and Signature Pilot tiers;
  pace classification recognizes timing-window, mid/late mastery, late mastery,
  and genuine Two-Speed distributions from real replay durations; matchup
  scoring now has five named states around 5-, 7.5-, and 10-point landmarks.
  The expanded 175-combination archetype space, signed matchup score, real
  time-band evidence, and in-product methodology make every label reproducible
  without estimates or placeholder data.
- **The Skill Fingerprint archetype is far more precise, and now differs per
  matchup** — every matchup used to report the same name because a third of the
  archetype was a race-wide measure that could not vary, and the remaining
  bands were broad enough to funnel most players into one of 36 cells. The
  matchup track now compares the selected matchup against your own other two;
  build variety counts *effective* builds, so ten builds with one favourite is
  no longer "Creative Genius"; and game length reads the distribution rather
  than the mean, adding a two-speed type for players who genuinely mix quick
  all-ins with long macro games. Names are now composed from the two tracks
  where you are furthest from ordinary, with a neutral name when nothing stands
  out, and the card explains which traits produced yours. Existing archetype
  names will change.

- **Trends now shows filtered total playtime overall and by exact matchup** -
  the existing game-length view sums real recorded replay time, follows every
  active analyzer filter, and offers compact weeks, days, hours, hours-and-
  minutes, or minutes-and-seconds display modes on mobile and desktop.

- **Trends now highlights the strongest and weakest MMR days in the selected
  view** - a compact, responsive strip beneath MMR progression shows the
  highest verified daily MMR gain and biggest daily MMR loss, including the
  local date, measured-game count, and record. The calculation honors every
  active filter while keeping separate accounts, ladder races, and the user's
  own Battle.net regions from creating false swings.

- **Build authors can safely remove their own builds from Community** — owner-
  only controls now appear on Community cards and build pages, with an impact
  review followed by a separate acknowledgement confirmation. Unpublishing
  keeps the private build, rules, notes, replay matches, public URL, and vote
  history available for a later republish; deleting the private source also
  removes its public listing so orphaned Community builds cannot remain live.

- **Full Re-sync is substantially faster without relaxing its safety limits**
  â€” agent 0.15.18 caches the replay inventory, refills parser capacity from a
  newest-first backlog, forms fuller historical API batches, skips redundant
  detail writes, and defers historical SC2Pulse enrichment to the existing
  bounded cloud backfill. The 500-item ingest backpressure gate, bounded parse
  and upload queues, two-request network ceiling, adaptive batch reduction,
  Retry-After handling, and live-game priority remain in place.
- **Private original replay backups now drain independently and survive agent
  restarts** â€” accepted analysis records durably enqueue their exact
  `.SC2Replay` backup before advancing the local sync cursor. One background
  archive worker resumes unfinished tasks after restart, shares the same
  network ceiling as ingest, and removes work only after a stored,
  already-stored, or terminal per-file acknowledgement. Server object checks
  plus local size/SHA-256 matching preserve stale-marker self-repair.
- **Long-running import progress is truthful and controllable** â€” quiet or
  rate-limited work is shown as background sync with its remaining count,
  never as a false completion. Inventory failures remain unknown instead of
  becoming zero, stalled jobs recover on real movement, and they can still be
  cancelled without starting a duplicate import.

- Simplified the public infrastructure-cost page by removing internal growth
  scenarios, tightening MongoDB cost wording, and improving mobile spacing.

- Fixed Cloudflare R2 cost monitoring so S3 list/bulk-delete aliases and
  non-billable Sippy/notification configuration reads are assigned correctly
  instead of appearing as unclassified activity.

- **Infrastructure costs are now explained with the real production split** —
  the landing and support pages separate the single Render API instance,
  MongoDB Atlas, domain renewal, included Vercel/Clerk allowances, and
  usage-based Cloudflare R2 storage. A sanitized live snapshot now reports R2
  bytes, objects, verified original replays and classified operations alongside
  SC2 Tools' logical/allocated database size, Atlas disk used versus capacity
  in binary GiB, and Atlas charges posted in the current cycle with their
  through-date and category split. Posted charges remain visibly separate from
  the projected monthly Atlas run rate. When that projection is available, the
  combined estimate is the **$8.25/month** non-Mongo fixed cost plus projected
  Atlas and estimated R2; otherwise it is clearly labeled as the
  **$65.19/month** planning fallback plus the live R2 estimate. Missing provider
  data is never reported as zero usage or a completed invoice. Admin Health
  and Storage now surface replay/R2 readiness, database allocation, Atlas disk
  capacity, billing freshness and credential-expiry warnings without exposing
  provider credentials or identifiers.

### Fixed

- **Community builds now publish under the owner's chosen name by default** -
  profile display name (or BattleTag name) is used unless the author explicitly
  selects **Post anonymously**. Both publish dialogs and save-time build editors
  preview and preserve the current choice, legacy anonymous listings remain
  anonymous, and failed or still-syncing visibility updates no longer show a
  false Published/private state. Anonymous rows omit stable owner identifiers
  and stay out of later named author profiles while retaining owner-only replay
  counts and removal controls.

- **Custom-build replay totals now agree everywhere** - My Builds and an
  author's Community cards read the same durable classification stored on each
  replay, rather than re-running a smaller recent sample. Community cards now
  label vote scores as votes, show private replay totals only to the build's
  owner, and show loading or temporary unavailability instead of a false zero.

- **The cloud API now bounds the memory bursts that caused intermittent 502s** -
  repeated overlay reconnects, chat polling, SC2Pulse lookups, replay-detail
  analyses, and analysis-corpus pages are now coalesced, size-limited,
  admission-controlled, and cancelled when their clients leave. Ordinary
  dashboard visits no longer load the large analysis corpus, and request logs
  no longer record bearer, overlay, chatbot, or device-pairing credentials.

- **Custom-build replay matching now shows real progress and completion** -
  Save and Save & Reclassify are distinct actions, background matching remains
  visible after the request is queued, completed results refresh automatically,
  and failures or unavailable replay analyses are reported without discarding
  existing build tags. Reclassification retries temporary storage interruptions
  with bounded backoff instead of silently appearing to do nothing. The
  ambiguous "NOT by" timing rule is now labeled "Not built before" and explains
  that the event may happen at or after the selected time.

- **Creating or reclassifying a custom build no longer exhausts API memory** -
  live rule previews now scan a bounded recent sample in small pages, hydrate
  only the build-log side being evaluated, cancel superseded editor requests,
  and share a strict object-read ceiling. Saving queues a durable,
  memory-bounded full-history match in the background, with restart recovery
  and safe coalescing for rapid edits, instead of retaining hundreds of full
  replay-analysis blobs inside one web request.

- **Full Re-sync no longer exhausts the production API's memory** — replay
  ingestion now admits one memory-heavy batch per API process and safely asks
  additional agents to retry without losing files. Validation no longer
  duplicates full replay payloads in memory, processed batch entries are
  released incrementally, historical reuploads no longer launch live-session
  refresh work, and dashboard/Arcade history is served as narrow 2,000-row
  cursor pages instead of one 20,000-row response. Agent 0.15.20 treats this
  backpressure as an ordinary capacity delay without shrinking its batch size
  or reporting false upload failures.

- **Full Re-sync now repairs old Resume-from-Replay results** — StarCraft II's
  definitive Take Command marker is uploaded as a non-competitive quarantine
  record, including legacy IDs previously tied to the same local replay. These
  sessions are excluded from builds, opponents, session records, and public
  Ladder Meta by default. Build history offers an optional **Show
  replay-resume tests** audit view without adding their synthetic outcomes back
  to any totals. Ships with **agent 0.15.17** (`agent-v0.15.17`) and bundled
  replay engine 1.5.8.

- **Zerg Hatch/Pool openers no longer count a later third as "3 Hatch Before
  Pool"** — opener detection now compares the third Hatchery's actual start
  directly with the Spawning Pool instead of using a loose early-game cutoff.
  Recomputing a replay's Macro Breakdown refreshes the corrected opponent
  strategy after installing agent 0.15.17.

- **Ladder Pulse no longer presents Mineral Float's ranking weight as a bank
  balance** — the signal now reports the observed number of readings over 800
  minerals, so 20 readings are not mislabeled as a 2,000-mineral float.

- **Queue Thought map advice is limited to a verified current ladder pool** —
  edition suffixes such as `LE` are normalized without conflating numbered
  maps, and stale or emergency fallback pools suppress this one card. Older
  map-pool games remain available to every other history and analysis view.

- **Analyzer game filters now default to ranked 1v1 and stay applied** —
  fresh and legacy sessions start with Ladder + 1v1 selected, explicit All
  choices persist, and opening an opponent profile or reading dashboard KPIs
  no longer brings filtered-out custom/team games back. Ranked/custom now
  follows the replay's matchmaking metadata instead of its map name, while
  normalized match formats keep FFA out of Team. Ships with **agent 0.15.15**
  (`agent-v0.15.15`) for newly uploaded replay classifications.

- **Resume-from-replay sessions no longer count as ladder games** — the
  Windows agent now recognizes StarCraft II's replay-resume marker before it
  trusts the copied win/loss metadata. These files are intentionally skipped
  and shown separately in import progress, while ordinary ladder replays are
  unchanged. Ships with **agent 0.15.13** (`agent-v0.15.13`).

### Added

- **Admin infrastructure costs and capacity guidance** - the authenticated
  Infrastructure page now combines Cloudflare R2 usage and estimated cost,
  MongoDB Atlas storage/CPU and projected charges, and Render plan/CPU/memory
  into three compact provider cards. Sustained capacity signals produce clear
  watch or upgrade notices plus a persistent Admin navigation indicator;
  stale data and isolated spikes never trigger purchase advice. Provider
  credentials and internal account, bucket, cluster, and service identifiers
  remain server-only. These are in-admin notices, not email alerts or final
  provider invoices.

- **Private original replay library and downloads** — Opponent dossiers and
  individual game-analysis pages now offer an uncluttered `.SC2Replay`
  download action backed by a private Cloudflare R2 archive. The Settings
  **Backups & data** tab reports private archive coverage and exact re-sync
  guidance. Existing users update to **agent 0.15.16**
  (`agent-v0.15.16`) and run **Re-sync** once; dashboard and desktop prompts
  remain actionable until that one-time scan is requested. Historical files
  already deleted from the PC remain unavailable, while future accepted games
  archive automatically.

- **Timestamped Twitch and YouTube links for both player perspectives** — the
  opponent dossier's full game list and each game detail page now show compact,
  grouped **You** and **Opp** platform icons whenever a verified matching VOD
  exists. Twitch actions use the platform's purple with matching hover and
  keyboard-focus highlights. Links seek directly to the game's start, use
  saved streamer accounts
  plus SC2Pulse's participant/public account associations, and omit missing or
  unverified archives instead of guessing. New uploads carry the exact replay
  start with **agent 0.15.14** (`agent-v0.15.14`, replay engine 1.5.7); older
  games remain supported using replay end time minus duration.

- **30-second stream chat cleanup** — on-stream chat messages now default
  to disappearing after 30 seconds. A clearer message-lifetime control in
  Settings offers one-click 15-second, 30-second, one-minute and longer
  choices (plus **Never**), while the Stream Dock chat history is unchanged.

- **Live viewer counts in the Stream Dock** — the dock's chat header
  now shows how many people each platform you're streaming to has
  watching right now, next to the connection dot that's already there,
  plus the combined audience across all of them on the right. Counts
  come straight from the platforms — Twitch, Kick and YouTube are read
  server-side (none of them allow a browser to ask directly), and
  TikTok's number comes off the webcast connection the relay already
  holds for chat.

  A platform we can't get a truthful number from shows no number at
  all rather than a misleading zero, and the total is marked
  `watching+` when that happens, so "0 viewers" always means zero
  viewers. Refreshes every 45 seconds, pauses while the dock is hidden,
  and several open docks or Browser Sources share one lookup per
  channel.

- **Automatic OBS scene switching** — the desktop agent can now change
  OBS scenes on its own, using the game state it already tracks from
  StarCraft II's local client API. A match loading cuts to your
  gameplay layout; returning to the menu cuts back to a downtime
  layout. Every phase maps to a scene of your choosing, and every slot
  is optional, so you can configure it as simply as two scenes.

  A one-click builder in the agent's Settings tab creates those two
  layouts from the sources you already have — a *Between Games* scene
  with a big camera, a readable chat column, a small game-capture inset
  so viewers can see when you're queueing, and the new full-screen
  backdrop; plus an *In Game* scene with the game full-screen and the
  camera tucked in a corner. It never touches your existing scenes.

  Off by default. Works with OBS on the same PC or on a separate stream
  PC over the LAN. Ships with **agent 0.15.9** (`agent-v0.15.9`) — see
  `apps/agent/CHANGELOG.md` for the agent-side details.

- **StarCraft II backdrop scenes for OBS** — new full-canvas Browser
  Sources at `/overlay/<token>/scene/<name>` for Between Games,
  Starting Soon, BRB and intermission. A hex console lattice over a
  perspective ground plane with an accent horizon, tinting to your live
  opponent's race. Entirely procedural — no Blizzard artwork — and
  built to a strict performance budget so it can sit under a game
  capture all night. Copy the URLs from Settings → Overlay →
  Full-screen scenes, or export a still/looping MP4 with
  `npm run scenes:render` if you'd rather not run a live Browser
  Source.

### Fixed

- **Stream Dock counts current viewers, not lifetime viewers** — TikTok
  now reads the current `roomUser` audience and no longer substitutes its
  cumulative unique-viewer field. YouTube only accepts a count when the
  same live renderer explicitly identifies it as "watching now," so a live
  stream with its concurrent audience hidden cannot leak lifetime views
  into the dock. Slow, older browser responses also cannot overwrite a
  newer current snapshot, and the dock labels the combined figure
  "watching now" for clarity.

- **Stream Dock Starting Soon and BRB now stay above automatic OBS scene
  changes** — the scene builder adds one shared, transparent-until-selected
  manual cover to the top of both generated layouts. The phase switcher can
  keep the scene underneath current without replacing a card the streamer
  selected manually. Agent 0.15.12 automatically and non-destructively adds
  that cover to older generated scenes whenever the enabled scene switcher
  connects to OBS, including auto-started/minimized installs; custom layouts
  and added sources are preserved. The manual **Update my scenes** action
  remains available as a recovery path. Ships with **agent 0.15.12**
  (`agent-v0.15.12`).

- **Stats ticker quoted a stale opponent MMR** — the ticker's
  "NOW PLAYING" segment announced the rating from the *last* time you
  played that opponent while the opponent card at the top of the same
  scene showed their current one, so a returning opponent who had
  climbed since your last meeting appeared twice on screen with two
  different numbers (4,620 in the ticker, 5,407 on the card). The
  ticker read only the cloud's saved last-observed MMR, skipping the
  SC2Pulse profile rating every other surface prefers. That precedence
  — Pulse's current-season rating first, the stored last-encounter
  value only as a fallback — now lives in one helper the ticker, the
  opponent card and the voice readout all share. The "MMR GAP" segment
  reads the same resolved rating, so it no longer sizes the gap (or
  picks "upset material" vs "protect the rating") off a months-old
  number, and a `0`/`null` rating from either source now drops the MMR
  clause instead of rendering "0 MMR".

- **OBS auto scene switching actually switches now** — four fixes to
  the agent-side switcher shipped in 0.15.9. Enabling the feature
  without touching the scene dropdowns persisted six explicit "don't
  switch" rows and silently disabled it (an all-blank map now falls
  back to the default In Game / Between Games mapping, and the panel
  shows that default instead of lying); scenes created by "Build my
  scenes…" were invisible to the switcher's cached scene list until a
  reconnect (it now re-reads the list before refusing, and the build
  auto-fills the dropdowns); enabling from Settings needed a hidden
  agent restart (Save now starts the switcher immediately); and every
  auto-switch misclassified its own OBS echo as the streamer taking
  manual control, logging bogus suppressions. Ships with
  **agent 0.15.10** (`agent-v0.15.10`) — details in
  `apps/agent/CHANGELOG.md`.

- **Backdrop scene preview in Settings showed "SC2 Tools hit a critical
  error"** — the preview framed the scene with `sandbox="allow-scripts"`,
  which gives the framed document an opaque origin. Chrome makes
  `navigator.serviceWorker` *throw* there rather than be absent, and the
  usual `"serviceWorker" in navigator` guard still reports true, so the
  service-worker registration in the root layout threw and took the
  whole document down to the global error page. The preview now grants
  `allow-same-origin` (it frames our own page; the sandbox still blocks
  navigation, popups, forms and modals), and the registration survives
  an unreadable `navigator.serviceWorker` anywhere it mounts. Overlay
  routes now skip service-worker registration entirely — an OBS Browser
  Source gains nothing from an app-shell cache and a stale shell is what
  their no-store headers exist to prevent.

- **Backdrop scenes no longer spin in `?demo=1`** — the sample countdown
  was derived from `Date.now()` during render, so every render handed
  the countdown effect a new deadline, which re-armed its timer and set
  state again: ~50 timer re-arms a second, and a slow frame away from
  React's "Maximum update depth exceeded". The demo countdown is now a
  fixed sample value that arms no timer and polls no studio state,
  which also keeps `scripts/render-scene.mjs` exports seamless — a
  running clock would have differed between the loop's first and last
  frame.

- **Net MMR matchup coverage is now explicit** — race cards label each
  accepted replay-to-replay result as one measured game and now reconcile it
  against that race's complete filtered game count. Per-race and footer
  diagnostics use mutually exclusive reasons, including sequence-ending games
  with no later MMR reading, so gaps such as “66 of 75 games measured” explain
  themselves without implying that game counts drive the signed race totals.

- **Opponent MMR leader cards now rank by net result** — the gain card
  selects the largest positive net MMR and the loss card selects the most
  negative net MMR. Gross MMR won/lost remains available in the tables, but
  a high-volume opponent can no longer occupy both headline cards.

- **Agent updater no longer sticks on an old version after a release
  ships** — the API's GitHub release feed could keep telling installed
  agents "you're up to date" on a version the website had already
  replaced (observed live: agents held at 0.15.5 while the site
  offered 0.15.8). Two causes, both fixed: a release published before
  the installer workflow attached its `.exe` was resolved past — and
  the older release then cached for the full 10 minutes, now shortened
  to 2 minutes while a newer release's assets are pending; and a
  failing GitHub fetch (typically unauthenticated rate-limiting on a
  shared-IP host) served the stale cached version forever, now capped
  at 6 hours before falling back to the manually published feed. The
  feed also reads the sha256 from GitHub's own asset digest (skipping
  the sidecar download), revalidates with `If-None-Match` so unchanged
  polls cost no rate-limit quota, and offers the newest *verifiable*
  release instead of blanking when the very newest is missing its
  checksum. Deploys should also set `GITHUB_TOKEN` on the API service
  (see `docs/cloud/SETUP_CLOUD.md`).

### Added

- **Opponent MMR impact drill-downs** — each Net MMR matchup race card
  now opens a live, filterable opponent table showing who took the most
  MMR from you and who you took the most from, with search, minimum-pair
  filtering, eight ranking modes, and pagination. The Opponents tab also
  surfaces authoritative gain/loss leaders plus sortable net, gross-won,
  and gross-lost MMR columns. Every value comes from the same verified,
  consecutive ranked-1v1 replay-pair pipeline as the matchup totals, so
  opponent rows reconcile exactly to their race summary; no mock or
  inferred W/L data is used. Both opponent tables use a compact
  mobile/desktop layout, with W/L and win rate ahead of the MMR columns
  so the core record stays visible earlier while scrolling.

- **Creep tumor tracking for Zerg games** — the macro breakdown and
  the game page's Mechanics panel now show how many creep tumors you
  planted, split into Queen-cast vs self-spread (classified at
  construction start, before the burrow morph makes the two forms
  indistinguishable), when the first tumor went down, and how many
  were killed. Sits next to inject efficiency as the second Zerg
  macro mechanic; informational only, the macro score is unchanged
  (engine 1.5.6 / agent 0.15.7). Shown once a game is parsed or
  recomputed by the updated agent — older breakdowns hide the row
  instead of showing a fake zero.

- **Map replay tracks units lost, their price tag, and trade
  efficiency** — the map replayer now shows a live "units lost" panel
  per player that follows the scrubber: how many units each side has
  lost so far, the total minerals and gas those units were worth, a
  breakdown of exactly what died (with unit icons and counts), and a
  trade-efficiency ratio (resources the opponent lost per resource
  you lost — above 1.00× means you traded up). Prices come from the
  build optimizer's balance-patch dataset, with morphed units
  (Banelings, Ravagers, Brood Lords…) valued at their full invested
  cost including the consumed unit. Deaths that are really tech
  spending never count as losses: the Drone consumed by each Zerg
  structure and the Templar consumed by an Archon merge (both emit
  real deaths in the replay's tracker stream) are recognized and
  excluded, so Zerg isn't charged a "lost drone" per building and
  the drone-loss count matches the workers-killed numbers other
  replay sites report. Games re-synced with agent 0.15.5+ carry
  exact killer attribution (payload v4) for this; older payloads use
  same-tick pairing of drone deaths with building starts. Works on
  every already-synced game — no re-sync needed.

- **Opponents tab groups all of a player's names into one row** — a
  new "Group same player" toggle (default on) merges opponent rows
  that SC2Pulse links to the same human: characters on the same
  Battle.net account (name changes, region alts) and community-
  verified players across accounts (revealed barcodes). The grouped
  row leads with the player's most-known name — the SC2Pulse
  revealed/pro name when there is one, otherwise the readable name
  they've played the most games under — with merged W/L/games/win
  rate, the freshest MMR on record, and a "+N names" chip that
  expands a per-name breakdown; each name stays clickable through to
  its own deep dive, and search matches hidden aliases too. Powered
  by a new `GET /v1/opponents/pulse-links` endpoint backed by a
  shared, cross-user `pulse_character_links` cache over SC2Pulse's
  batch `group/character/full` API (≤500 ids/request, bounded
  upstream budget per call, week-long linkage TTL, day-long negative
  TTL) so the linkage for any opponent is fetched once, ever, across
  all platform users.

- **Opponent deep dives merge the whole player, not just one name** —
  with "Group same player" on, opening any grouped opponent loads the
  profile with `mergeLinked=1`: games, totals, by-map/by-strategy
  rollups, phase envelopes, H2H timelines, predictions, and the
  all-games table span EVERY name SC2Pulse links to that player, as
  if all their games were played on one account. The header leads
  with their most-known name, a "Plays as" line breaks down each
  name's own W-L, and the all-games table's players column shows
  which name each game was played under. Opening the profile from any
  linked identity lands on the same merged page; turning the toggle
  off (or any linkage failure) falls back to the classic
  single-identity profile.

### Removed

- **Median key timings card dropped from the opponent profile** — the
  long per-building timing grid took up a large amount of vertical
  space (30 cards in some matchups) without being actionable, so the
  section and its `MedianTimingsGrid` component were removed. The API
  still returns the timing payloads for other consumers.

### Changed

- **Build mix and opponent-strategy cards redrawn as cadence matrices** —
  the "Your build mix over time" and "Strategies you're facing" cards
  replaced their 100% stacked area chart with a build × period matrix:
  each cell shows the actual game count (darker = more games), rows
  double as the legend with a recent-share shift chip, idle periods
  stay visible as gaps, and a games-per-period strip anchors the
  timeline. At the 1-8 games/day these feeds actually run at, the old
  share-based areas interpolated single games into full-height spikes;
  the matrix plots the counts themselves. The tap/hover breakdown
  panel remains and now includes per-build W-L for the period.

- **Map performance panels now lead with the map's artwork** — each
  panel in "Map performance over time" shows the real map thumbnail
  next to its name and record, with the existing initials tile as
  fallback for maps without artwork.

- **Daily Pulse no longer tracks unresolved barcode opponents** — the
  Nemesis Watch and Ladder Rival cards skip opponents whose display
  name is a barcode (IIlIlI…) unless a resolved SC2Pulse character id
  confirms who is behind the bars; an unverifiable identity isn't
  worth a headline card.

### Fixed

- **Overlay rank widget shows your real ladder league, not an
  MMR guess** — the rank card derived its league and tier by bucketing
  your MMR against a fixed threshold table (`leagueFromMmr`), so a
  5,124-MMR player who Blizzard actually placed in Master 1 saw
  "Master 2", and the estimate knew nothing about between-season
  placements (a former Grandmaster sitting in Master 1 while the new
  season's GM ladder is still locked would be mislabelled every game).
  The widget now reads your true current-season league and tier
  straight from your SC2Pulse ladder team — the same source the
  opponent dossier already uses — pinned to the region of the account
  that just played. The MMR-threshold table remains only as a
  fail-soft fallback for games with no toon handle or when SC2Pulse is
  unreachable. Grandmaster now renders with no tier (it's a single
  top-N bucket, not a tiered league). Lands on the next game upload.

- **Chrono/MULE efficiency can no longer read over 100%** — the
  expected chrono and MULE counts in the macro breakdown were
  computed from Nexus/Orbital alive-time divided by the energy-regen
  cooldown alone, ignoring that each Nexus and each Orbital Command
  finishes with 50 energy banked — one cast available the moment it
  exists. A player who spent that starting energy (as they should)
  routinely cast more than the regen-only estimate, so the panel
  showed things like "11 of ~8 expected (138% chronos)". Expected
  now credits one free cast per Nexus/Orbital (engine 1.5.5 / agent
  0.15.6), raising typical expected counts by the number of casters
  and making the efficiency thresholds correspondingly — and
  correctly — a touch stricter. Applies on the next parse or
  macro-breakdown recompute.

- **Map replay worker counts no longer stick at 0** — the replay
  engine read the worker count from a field name that only exists in
  this project's downstream JSON (`food_workers`) instead of the raw
  sc2reader attribute (`workers_active_count`), so the replayer HUD
  showed "0 workers" for both players all game. Fixed at parse time
  (engine 1.5.3 / agent 0.15.4); for games synced before the fix the
  web replayer now counts the live worker units in the payload
  instead, so old replays read correctly without a re-sync.

- **Map trend panel Y-axis labels no longer clip** — the per-map
  trend charts rendered "100%" and "50%" ticks truncated to "0%"
  because the axis gutter was too narrow; the gutter is now wide
  enough for the full labels.

- **Daily Pulse opponent cards now open the player's dossier** — the
  Open link on the Nemesis Watch and Ladder Rival cards previously
  just switched to the Opponents tab, landing on the list instead of
  the opponent it named. Clicking now deep-links straight into that
  opponent's profile.

- **Map replayer clock now runs on real game time** — the playback
  clock, HUD stats timing, and scrubber length were built from
  Blizzard game-time seconds (16 frames/s) while every unit track
  used real seconds (22.4 frames/s on Faster), so a 16:04 game
  scrubbed to 22:29 and the final ~40% of the timeline was dead air.
  The replay engine now derives `game_length` and stats timestamps
  from the same real-seconds timebase as the tracks (**agent
  0.15.3**), and the web sanitizer clamps stretched lengths from
  older v1/v2 payloads so existing uploads read correctly without a
  re-sync.

- **Lifted Command Centers no longer vanish (and their workers no
  longer float)** — buildings were only ever drawn at their
  construction site, so a CC that lifted off and landed at an
  expansion showed at the old base forever; the workers actually
  mining at the new base had no town hall to snap to and drifted
  as the long-standing "floating SCVs/probes" artifact. The replay
  engine now tracks lift-off Land commands against the player's
  live selection and records each landing point plus building death
  times (playback payload v3); the replayer flies the structure to
  its landing spot at flying-building speed, anchors mining, vision,
  and gas logic at the building's *current* position, and removes
  destroyed buildings at the recorded moment. The worker-to-hall
  mining snap radius is also widened (9 → 12 cells) so outer-patch
  workers present as mining instead of idling.

### Added

- **Map replayer zoom & pan** — scroll or pinch to zoom (1×–8×,
  anchored at the cursor), drag to pan while zoomed, double-tap or
  the ⤢ button to reset, with on-canvas +/− controls. Works with
  mouse, trackpad, and touch.

- **Unclassified builds no longer headline the trending/insight
  surfaces** — the detector's fallbacks ("Unclassified - Protoss",
  "PvP - Macro Transition (Unclassified)", "Terran - Standard Play
  (Unclassified)") are catch-alls for games that matched no build
  signature, not builds a player can choose to queue with, yet they
  could be crowned by every form/trending highlight: the dashboard
  Daily Pulse could serve "Build heating up — PvP - Macro Transition
  (Unclassified) is on form" (and the "Dust it off" rusty-build card),
  the Ladder Pulse recent-form pane could headline one, the ladder-meta
  movement card could promote one as New/Rising/Meta, and the overlay
  ticker could print it as SIGNATURE BUILD / HOTTEST BUILD. A shared
  `isUnclassifiedBuild` predicate (`apps/web/lib/unclassifiedBuilds.ts`)
  now gates all four surfaces; recent-form falls back to the matchup
  record and the other cards pick the best real build instead.
  Aggregation tables (Builds tab, Stock Market, meta radar
  distributions) intentionally keep showing catch-all rows — their
  share of games is a factual slice of the corpus; only surfaces that
  *recommend* a build exclude them.

- **"Nobody called it" can no longer get stuck on stream** — the
  Crystal Ball settle reveal's 12-second auto-dismiss timer was
  cancelled whenever another engagement event (a level-up from the
  same game's XP, a clip moment) landed mid-reveal, leaving the card
  up indefinitely until the next game. The timer is now keyed on the
  reveal itself and always fires on schedule.

### Added

- **Map replayer: fog of war, real mineral lines, and builders** —
  the replayer now draws the map's actual resource nodes (mineral
  patches, gold, geysers, destructible rocks, Xel'Naga towers)
  extracted from each replay (**agent 0.15.2**, playback payload v2),
  snaps mining workers to their real patches (3 workers per tapped
  geyser), clears mined-out lines and broken rocks at the recorded
  moment, shows the constructing worker at new building sites (SCVs
  stay the whole build, probes warp and leave), and renders
  fog of war — the union of both players' vision as soft reveals
  around every unit and standing building, leaving unscouted map
  dark. Older uploads keep the arc-based worker presentation until
  re-synced.
- **Map replayer (vespene.gg-style)** — watch any game back on its
  actual map: the real top-down layout render draws under the action
  (`/v1/map-image?variant=layout`, from the same artwork library the
  map thumbnails ship from), unit movements interpolate along their
  real replay tracks, buildings appear as they're placed with their
  in-game icons framed in each side's color, units render with their
  in-game icons too (workers dimmed and smaller), plus battle pulses,
  spawn markers, a scrubbable timeline with 1×–16× playback, and a
  live per-side HUD (army value · workers · supply). Stacked armies
  render with deterministic sunflower cluster-spreading so a 20-unit
  ball reads as a tidy blob of distinguishable icons instead of one
  pixel; maps without a layout render fall back to the flat
  background, and names without a shipped icon fall back to the
  original dot/square markers. Every ladder map since season 36 ships
  a layout render (the sync script's `--layouts` mode imports the
  uncropped originals recorded in the artwork manifest), so the real
  map shows for the whole current pool. Unit tracks pin to the
  replay's true position data — the 15-second combat snapshots and
  exact death coordinates the old extractor dropped (**agent 0.15.1**;
  games synced by older agents keep their old tracks until re-synced).
  Lives on each game's analysis page and inside the macro
  breakdown drilldown. The desktop agent now uploads a compact
  playback payload with each replay (bounded unit tracks, ~1 MB
  worst case, stored in the per-game detail store); games synced by
  older agents show a one-line re-sync hint instead of an empty
  canvas. Ships with **agent 0.15.0** (`agent-v0.15.0`) — see
  `apps/agent/CHANGELOG.md` for the agent-side details.
- **Twitch chat bot — the commands answer IN chat now** — connect a
  bot account (username + chat OAuth token, stored server-side and
  never echoed back) in Settings → Overlay → Multi-platform chat and
  it replies to !rank/!level/!xp (race-themed ranks), !mmr, !opponent
  and !build right in Twitch chat, counts !win/!loss calls and chat
  XP even when no dock or overlay chat source is open (deduped
  against browser reporting), and announces Crystal Ball opens,
  verdicts ("chat said 68% WIN — chat was RIGHT!") and level-ups,
  each toggleable. Rate-limited, per-command cooldowns, auto-
  reconnect with backoff, and a live status line in Settings.
- **Clip pipeline: from log to highlight reel** — the dock's clip
  moments now speak VOD: mark your stream start with one tap (or let
  Go live off Starting Soon auto-mark it) and every moment also
  shows its offset into the stream ("2:12:10 in"); paste the VOD URL
  after stream and each moment becomes a clickable deep link that
  opens Twitch (`?t=2h12m10s`) or YouTube (`?t=7930s`) at that
  second; "Copy timestamps" exports the whole list as
  `H:MM:SS — reason` lines ready for YouTube chapters or an editor's
  marker import.
- **Ghost Coach voice** — the Ghost Build widget can now SPEAK each
  armed step ~5 seconds before its target time ("16 — Gateway"), so
  you keep your eyes on the game instead of the HUD. Toggle "Voice
  coach" next to the Ghost URL in Settings → Overlay (bakes
  `voice=1` into the copied URL); a mid-game Browser Source
  reconnect resumes at "what should I do now" instead of narrating
  the backlog.
- **Landing page: new-feature showcase** — live animated demo frames
  for the chat bot conversation, the scrolling stats ticker, the
  Crystal Ball voting window, and the clip log with VOD links, plus
  refreshed copy; the editorial folios now run A→D in reading order.

- **Stats ticker · career facts, opponent intel, and oracle recaps**
  — the scrolling bottom line now draws from the player's entire
  history, not just the live session:
  - *Fun-facts pool* (server-computed from real games, rotated a
    page per loop so every pass reads differently): career record,
    total in-game hours, tracking-since, region-aware peak MMR and
    30-day MMR, longest win streak ever, career matchup split,
    most-played and best maps, longest game / fastest win, average
    game length, rush-defense and macro-game win rates, most-faced
    opponent, nemesis and favorite victim, unique opponents,
    barcodes faced, average opponent MMR, signature and hottest
    builds, APM average/peak, macro score, career units
    produced/killed/lost, structures flattened, time spent supply
    blocked (race-themed: "build more pylons"), favorite unit, recent
    form, this-week summary, best day of the week, milestone
    watches (win #1,500 in sight), on-this-day history, skill-
    fingerprint playstyle, ladder-season countdown, and first
    tracked game. Every fact has a minimum sample size — a new
    account gets fewer facts, never filler.
  - *Current-opponent intel* (live, in-game via the agent envelope):
    NOW PLAYING with opponent MMR, head-to-head, rival alert,
    rematch revenge line, MMR gap (upset material / protect the
    rating), cheese watch, scouted favorite opening, best-answer
    build, revealed barcode identity, predicted strategy.
  - *Crystal Ball on the ticker*: the open call with the live chat
    split, the last settled call ("chat said 68% WIN — chat was
    RIGHT"), and chat's collective oracle record.

### Changed

- **Crystal Ball voting now locks ~a minute into the game** — picks
  arriving after the lock are ignored server-side (no calling it
  after the game becomes readable), the on-stream CALL IT prompt
  (oracle widget + ticker) comes down at the lock, and the reveal
  still plays when the replay-verified result lands. Windows opened
  before this shipped lock off their open time, and an abandoned
  window (game result never arrived) stops being shown after a few
  hours — the prompt can never sit on stream forever.
- **Stats ticker scrolls at a constant reading speed** — pacing now
  derives from the measured strip width (~55 px/s) instead of the
  segment count, so the long career-fact sentences read at the same
  comfortable pace as the short live segments instead of racing.

### Fixed

- **No more "Victory — -35 MMR swing"** — replay files store the
  rating at game START, so the per-game MMR delta actually measured
  the previous game's outcome and could contradict the verified
  result on the lower third and the clip-moment log. A delta whose
  sign disagrees with the result (a win can never lose rating) is
  now suppressed everywhere instead of shown wrong.
- **Crystal Ball hands off instantly between games** — the 12-second
  settle reveal ("chat was RIGHT" / "nobody called it") no longer
  blocks the next game's CALL IT window: a new prediction opening
  clears the reveal immediately, and a live open window always
  outranks a leftover reveal even if the Browser Source re-mounted
  between games.
- **"Game Too Short" can no longer headline a build fact** — the
  classifier's sub-45-second catch-all bucket is excluded from the
  ticker's signature/hottest build stats (same exclusion the ladder
  meta uses), so cheese-heavy histories see their real builds.

- **Countdown timer widget** — a standalone on-stream countdown you
  can show at any time, set from the Stream Dock's new Timer panel:
  optional label ("next game in…"), minutes with 1/5/10/15 quick
  chips, live remaining time in the dock, and a pulsing "TIME!" at
  zero that stays until you clear it. Independent of the BRB /
  Starting Soon scenes. Includes a Settings Test button.
- **Stats ticker widget** — an always-on, continuously scrolling
  bottom line (ESPN style), distinct from the stationary post-game
  lower third: session record + net MMR, latest result, rank, stream
  goals, an open Crystal Ball call with the live chat split, top
  supporter and top oracle, looping seamlessly with a LIVE badge.
  Only real, currently-available data is shown; the source stays
  transparent otherwise. Reduced-motion renders it statically. Comes
  with the standard Settings Test button.

- **Settings · Help tab** — a full new-user guide: getting started in
  four steps, the analyzer, OBS overlay setup, multi-platform chat,
  the Stream Dock, viewer engagement (XP rules, predictions), and a
  troubleshooting section with support contact
  (responsecoaching@gmail.com).
- **Chat-commands card + "Copy for your bio"** — Settings now
  documents every viewer command (!win/!loss, !rank/!level/!xp,
  !1/!2/!3, !opponent/!mmr/!build) with one-tap copy of a
  bio-ready plain-text block, themed to the streamer's chosen
  loyalty rank race.

- **Stream Virality Pack** — five viewer-engagement features on a new
  cross-platform engagement layer (every chat surface reports what it
  sees; the server dedupes, so Twitch/Kick/YouTube/TikTok viewers
  share one system):
  - **Crystal Ball predictions** — chat calls `!win` / `!loss` while
    a game loads; the replay-verified result scores oracle points
    with an on-stream reveal ("Chat said 68% WIN — chat was RIGHT")
    and a season leaderboard.
  - **Loyalty XP + Supporter wall** — chatting anywhere earns XP
    through Protoss-themed ranks (Probe → Mothership); the wall widget
    rotates today's top supporters and toasts level-ups.
  - **Clip-moment detector** — chat spikes and notable game moments
    (big MMR swings, win streaks, marathon games) flash a "🔥 CLIP
    THAT!" pulse on stream and log a timestamped shortlist (with the
    chat lines that caused it) in the Stream Dock.
  - **Broadcast lower third** — an esports-caster bar that slides in
    after each game: result, MMR delta, opponent head-to-head,
    session record.
  - **Chat picks the build** — pick 2–3 saved builds in the dock
    (real win-rates shown); chat votes `!1`/`!2`/`!3` through the
    poll widget, and the close card shows the winner's win rate.
- **Landing page · Stream Studio showcase** — a new section with live
  animated previews of the merged chat, event alerts, stream goals,
  and the Starting Soon countdown, plus updated copy covering the
  full streaming toolkit.

- **Multichat · real-recording sound pack, custom sounds, and voice
  lines** — the alert/ding sound picker grows from 16 synthesized
  effects to 50+ options. A bundled pack of 35 real recordings
  (airhorn, metal pipe clang, sad trombone, record scratch, crickets,
  cha-ching, fart, goat, crowd applause/boo/laugh, screams, drum
  roll, buzzers, fanfares, thunder…) ships with the app — every clip
  sourced from free-commercial-use libraries (Mixkit, SoundBible
  CC BY), trimmed, mono-mixed and loudness-normalized; provenance in
  `public/sounds/multichat/CREDITS.md`. On top of that, add your own
  sounds three ways: paste a direct MP3 link (e.g. MyInstants),
  upload a small file (MP3/OGG/WAV ≤ 300 KB, served to OBS on your
  overlay token), or type a **voice line** spoken by the browser's
  speech engine. Custom sounds appear in every picker under "Your
  sounds" and can be mapped per event type.

- **BRB / Starting Soon scene widget + Stream Dock Scenes panel** — a
  full-screen animated scene source for OBS (drifting accent glows,
  floating embers, big letterspaced headline, huge ticking countdown
  that flips to a pulsing "STARTING NOW" at zero, optional custom
  message). Switch between Live / Starting Soon / BRB from the new
  Scenes panel in the Stream Dock, with quick 5/10/15-minute
  countdown chips — no OBS scene fiddling mid-stream. Has a Settings
  Test button like every widget.

- **Stream Dock · read highlights aloud** — a 🔊 Read-aloud button on
  the pinned highlight plus an "Auto-read new highlights" toggle:
  each newly pinned message is spoken on the dock's device, so you
  can hear the highlight while focused in-game.

- **Multichat · sound-effect library for alerts and the chat ding** —
  16 synthesized effects across four moods (Classic: ding, pop,
  doorbell · Cool: sparkle, laser, power-up, riser, boom · Arcade &
  meme: coin, victory fanfare, airhorn, bass drop · Funny: sad
  trombone, boing, slide whistle, drumroll). Everything is generated
  with WebAudio at play time — no audio files, works fully offline in
  the OBS Browser Source. Pick a sound for the chat message ding, and
  per-event alert sounds for the Event alerts widget (subs → victory
  fanfare, raids → airhorn, Super Chats → coin by default; every
  event type remappable or silenced), each with its own volume and
  preview buttons in Settings.

- **Settings → Overlay · Test buttons for the Stream Studio widgets**
  — Chat highlight, Chat poll, Event alerts, Stream goals and Session
  recap now have the standard Test button. Each fire renders
  clearly-labelled sample content in OBS for the usual ~20 s window
  (the poll steps through an animated demo tally, the alerts toaster
  plays a sub/raid/Super Chat/gift sequence, the recap card shows the
  sample session numbers), so streamers can place and style the
  sources without live Stream Dock state. Stop dismisses early, same
  as every other widget.

- **Stream Studio · dock, five new widgets, events, emotes, chat
  commands, translation** — the multichat family grows into a full
  streaming toolkit. A new **Stream Dock** (`/dock/<token>`, add it as
  an OBS custom browser dock or open it on a second screen) shows the
  merged live chat with one-tap **Highlight** (pins a message on
  stream) and two-tap **Block**, runs **chat polls** (viewers vote
  with `!1` / `!2` across all four platforms; live tallies, close and
  clear), edits **stream goals**, and fires the **session recap**
  card. Five new opt-in overlay widgets render it all: Chat highlight,
  Chat poll, Event alerts (subs, resubs, gift subs, raids, YouTube
  memberships and Super Chats, TikTok gifts/follows — parsed from the
  same anonymous transports, no extra logins), Stream goals (animated
  progress bars), and Session recap. The chat feed itself now renders
  real **Twitch and Kick emote images** (toggleable), answers
  `!opponent` / `!mmr` / `!build` from ANY platform's chat with an
  on-stream card, supports optional **inline translation** — free
  built-in on-device mode by default (an open-source OPUS-MT model
  runs inside the Browser Source, downloaded once and cached; chat
  text never leaves the OBS machine), with a custom
  LibreTranslate-compatible provider as an advanced option (key stays
  server-side) — and gains a **BRB scene mode** (`?mode=brb`).
  Highlight/poll/goal changes reach every Browser Source instantly
  over the overlay socket and survive restarts (Mongo-persisted per
  token, strict-sanitized).


- **Multi-platform chat · appearance studio, Test fire, and TTS** —
  the multichat widget is now fully stylable from Settings with a
  pixel-honest live preview rendered by the same component OBS uses:
  font family/size/weight, text shadow, row density, three layouts
  (single line, name-above-message, bubbles), entry animations,
  newest-at-top or bottom, left/right alignment, username colour
  modes, platform chips / role badges / timestamp toggles, message
  count and auto-hide timers, background colour + transparency slider
  (checkerboard preview), corner radius and border, plus content
  filters (!command hiding, a known-bot list, and a custom user
  blocklist). The widget's Test button joins the standard overlay
  test system — it plays a clearly-labelled demo chat stream so the
  source can be placed and styled without live chat. New
  text-to-speech reads incoming chat aloud from the Browser Source:
  per-platform selection, voice picker with in-Settings preview,
  speed/volume/length controls, username reading, command skipping,
  URL/emote scrubbing, and a bounded queue that skips backlog instead
  of falling behind — with the same gesture-unlock persistence the
  scouting voice readout uses. An optional message ding (synthesized
  in the Browser Source, volume slider, burst-collapsed, preview
  button) chimes on new chat. Everything is stored server-side and
  reaches OBS within a minute, no Browser Source changes needed.

- **Multi-platform chat overlay · Twitch + Kick + YouTube + TikTok in
  one OBS source** — a new `multichat` overlay widget merges all four
  live chats into a single broadcast-ready feed with platform chips,
  author colours, and role glyphs. Setup is one Settings section:
  Twitch needs only the channel name (anonymous read-only IRC, no
  OAuth), Kick reads its public chatroom directly after a one-time
  chatroom-id detection (with a guided manual fallback when Kick's bot
  protection blocks the automatic lookup), YouTube needs just a handle
  — each stream's live chat is discovered automatically through a
  key-free cloud relay — and TikTok needs only the @username: **no
  stream key required**, and an offline TikTok simply idles with a
  status dot until the LIVE starts, never affecting the other
  platforms. Every connection self-heals with backoff, config changes
  land in OBS within a minute without touching the Browser Source, and
  per-platform status dots show exactly what's connected while setting
  up.

- **Daily Pulse · fresh dashboard intel every day** — the analyzer
  dashboard now opens with a rotating strip of insight cards derived
  entirely from your own replay corpus: yesterday's session recap with
  net MMR, live win-streak / bounce-back prompts, distance to your
  90-day MMR peak, weekly climb recaps, builds heating up or gathering
  dust, nemesis and rival ledgers, map edges, matchup momentum,
  career-milestone countdowns, on-this-day throwbacks, and macro
  trends. The mix is deterministic per (account, day) — the same strip
  on every device — and rotates on the local-day rollover without a
  refresh. Cards deep-link into the tab that owns the full story, the
  strip collapses persistently, and a brand-new account sees nothing
  rather than filler: no card is ever synthesised.

### Fixed

- **Session ±MMR no longer counts server switches** — the session
  net-MMR (overlay session widget, recap, lower third, stats ticker,
  `!mmr`) previously diffed the first and last rated game of the play
  session regardless of ladder, so switching servers mid-session
  (e.g. EU → NA) reported the difference between two independent
  ratings as a huge fake gain ("+400 MMR"). Net MMR is now computed
  within a single ladder: the region of the latest rated game (from
  each replay's toon handle), with the anchor re-set to the first game
  of the session on that region. Two guards back it up: games on a
  known different region — or region-less legacy rows when the
  current region is known — can never anchor the delta, and if the
  live SC2Pulse rating resolves on a different region than the
  anchor, the ± is suppressed rather than shown wrong. Win–loss and
  streaks still count every game played, whatever the server.

- **Stream Dock · deleting a goal now removes it from the stream
  immediately** — the ✕ button previously only removed the row from
  the dock's local form; the overlay kept showing the goal until
  "Save goals" was also tapped, and reopening the dock brought the
  goal back. ✕ now saves the deletion instantly. Also hardened the
  goals editor against a rare race where the dock's initial load
  landing at the same moment as the first edit could wipe that edit.

- **MMR progression · long histories no longer truncated** — the
  Trends chart now widens its bucket interval (day → week → month)
  when the matched range would overflow the response cap, the same
  guard the W-L timeseries uses. Previously a 365+-day history on the
  "day" bucket silently dropped its oldest buckets and under-reported
  the all-time peak/trough. The chart header now labels the interval
  the server actually used, and the peak/trough tiles read
  unambiguously ("last −37 vs peak").
- **MMR progression by build · trust + recency** — the per-build MMR
  chart now applies the same replay-provenance gate as the main MMR
  chart (quarantined legacy ratings can no longer reappear as
  flat-line artifacts), keeps the *newest* points when a build
  overflows the per-build cap instead of the oldest, and honours the
  opponent-MMR range drill-down filter that was previously clobbered
  by the plausibility window. Its x-axis also derives day keys and
  labels from the same timezone, fixing duplicate-label splits for
  non-UTC players.
- **Overlay MMR delta · no more cross-ladder swings** — the on-stream
  MMR delta widget only chains games on the same Battle.net account
  and ladder race with replay-verified ratings, matching the trends
  pipeline. Finishing a main-account game and then queueing on a
  lower-MMR smurf (or switching ladder race) no longer flashes a fake
  ±1000 swing on stream.

### Changed

- **Agent 0.14.2 · StarCraft II 5.0.16b balance data** — the optimizer now
  defaults to the July 16 hotfix, including the Protoss weapon and Gateway
  changes, Terran Command Center/Planetary Fortress costs, Ghost supply, and
  the corrected four-second transformations in the optimizer plus the
  recorded Gateway-to-Warp Gate morph timing in replay analysis. Composition
  views now keep paid/manual Gateways and Warp Gates distinct until a recorded
  transformation occurs.

### Added

- **Ghost Build Coach · nine matchup loadouts** — Settings now provides a
  responsive control center for all nine concrete race pairings (`PvP`
  through `ZvZ`). Completed-game build logs are saved into an exact-matchup
  local library, each slot can be assigned, replaced, or cleared independently,
  and the dedicated OBS URL carries the compact selected loadout in a
  client-only fragment so even nine full builds stay below hosting request
  limits. Existing single-build Ghost setups get an explicit exact-matchup
  migration instead of being discarded. The live coach selects only the current
  pairing; Random opponents pause Ghost for the entire game with a clear
  “No build order vs Random players” message.

- **Ladder Meta Radar · opponent MMR bands** — `/meta` can now switch
  between opponent League and opponent MMR while keeping matchup as a
  separate filter. MMR uses eleven 500-point, half-open bands from `<2000`
  through `6500+`; every League/MMR/matchup view has a canonical,
  server-rendered URL. Both axes use the same opener rankings,
  k-anonymity floors, prevalence, win rate, and week-over-week movement.
  MMR coverage is intentionally forward-only and may be sparse until enough
  recently enriched games accumulate; League remains the default.

### Fixed

- **Session widget MMR refreshes after each game** — replay `myMmr` remains
  the historical session-start anchor, while SC2Pulse's current rating now
  drives the displayed MMR even when a stored game value exists. Fresh game
  ingestion bypasses the five-minute Pulse cache once, shared across all
  connected overlay sockets, so the post-game event cannot reuse a pre-game
  rating; Pulse failures still fall back to the stored value.

- **Agent 0.14.0 · Ghost matchup selection survives Browser Source
  reloads** — live envelopes now include the streamer's directly observed
  race, and an explicit Random selection for either player is retained for
  the full `gameKey` even if SC2 later reports the spawned concrete race.
  Unknown and `?` race values remain unresolved instead of being mistaken
  for Random, so later valid observations can still select the correct 3×3
  matchup. Clan-tagged player names and SC2's truncated race forms are
  normalized, and cloud enrichment trusts the direct race even on late
  playerless snapshots.

- **Agent 0.13.9 · fresh games no longer wait behind history syncs or
  upload repeatedly** — newly finished replays use dedicated priority
  parse and upload lanes, while bounded history work keeps large re-syncs
  from monopolizing the pipeline. Pending reservations now survive through
  acknowledgement and retry, duplicate game IDs coalesce, and the desktop
  Queued count reflects real pending work.

- **Session MMR updates stay monotonic under concurrent uploads** — an
  older replay/profile snapshot can no longer finish after newer work and
  roll the current MMR backward. Capture timestamps now travel through
  ingestion and stale updates are rejected atomically.

- **Long Ghost Build Coach URLs stay inside Overlay Settings** — the
  generated source URL now wraps within a bounded, copyable field so its
  Copy and Test controls remain visible without forcing the page wider than
  the viewport.

- **Skill fingerprint now explains what it measures** — the Trends card
  shows plain-language definitions, raw values, unavailable-signal coverage,
  the exact reason for the current playstyle, and a collapsible reference for
  every label rule. The former “Ladder” spoke is now separate competitive
  context: MMR is spelled out as Matchmaking Rating, no longer distorts the
  profile shape, and no longer participates in playstyle classification. The
  radar now labels its 0-at-centre / 100-at-edge scale and explains that a
  three-signal profile forms a triangle rather than an overall grade.

- **Game analysis returns to the opponent you came from** — links opened
  from an opponent dossier carry the encoded opponent id through the replay
  route. The analysis page now says “Back to <opponent>,” and the dashboard
  restores that dossier after navigation or refresh instead of dropping the
  user at the top-level dashboard. Direct game URLs without source context
  retain the safe dashboard fallback.

- **Ghost Build Coach · Test targets only its dedicated overlay** — the
  per-widget sample registry did not recognize `ghost-build`, so clicking its
  Test button fell back to the full sample payload and lit every other widget
  while the coach source appeared absent. Ghost Build now receives a scoped
  placement probe, and Settings explicitly identifies it as a dedicated OBS
  Browser Source that must be copied again after arming a build.

- **Overlay widgets fire once per real match start** - the Windows
  autostart entry and a manual launch could run two full agents at the
  same time. Their independent live pollers assigned different keys to
  one SC2 match, repeatedly re-arming Build Randomizer and Scouting
  Tells while also duplicating backlog work. Agent 0.13.8 now enforces
  one main process per state directory and preserves an active match
  through brief SC2 localhost-API misses. The API also suppresses live
  fan-out when a second agent or network retry re-uploads the same
  freshly-created replay.

- **Daily Quests - MMR progress stays on one regional ladder account** -
  `End the day up` previously compared the day's first and last MMR
  across every replay, so an NA starting point and EU ending point (or
  two accounts in the same region) could falsely complete or block the
  quest. It now groups by the exact replay-authored `myToonHandle`,
  requires two rated games on one account, and completes when any one
  account ends above its own start. Handle-less ratings are excluded
  because their ladder cannot be identified safely; `Giant slayer`
  remains a same-replay player-versus-opponent MMR comparison.

- **Season Recap · live Season 67 boundaries replace a fabricated
  Season 68 rollover** — the local fallback advanced seasons every
  fixed 91 days, which invented a July 1 Season 68 boundary while
  Battle.net was still in Season 67. That mislabeled the recap and
  incorrectly excluded April–June games from every recap statistic.
  The recap now consumes the existing SC2Pulse-backed season catalog
  from `FiltersContext`; its offline/pre-fetch fallback stays on the
  last verified Season 67 until a real new boundary is known.

- **Season Recap · MMR journeys stay on their own ladder account** —
  the recap previously date-sorted every numeric `myMmr` into one
  global series, so an NA game at 5,400 followed by an EU game at
  5,220 rendered a fictitious `-180` season. It now groups by the
  replay-authored `myToonHandle`, renders one labeled journey per
  account (`NA 267727`, `EU 8780508`, and separate same-region
  smurfs), and applies its two-point floor independently per account.
  Summary and sharing copy report separate Battle.net accounts instead
  of adding or sequencing their deltas. Rows without an own-account
  handle are omitted because their MMR cannot be attributed safely.

- **MMR progression · historical resyncs no longer flatten every game
  to today's rating** — the game-ingest route used SC2Pulse's current
  regional MMR whenever a replay omitted `myMmr`. During a bulk resync
  that cached fallback stamped one identical value onto every old game
  in the region, so the chart faithfully drew flat 5,400/5,220 lines
  and could assign the same rating to multiple accounts. Ingest now
  accepts only game-time MMR extracted from the replay. Agent 0.13.8
  sends explicit `replay` / `unavailable` provenance, and an
  `unavailable` re-upload atomically removes a legacy synthetic value;
  resyncing once after the agent update repairs affected history
  without guessing which unmarked database rows were contaminated.
  SC2Pulse remains the current-MMR fallback for live/session widgets,
  where a current value is semantically correct.

- **Import progress · the "games uploaded" counter no longer runs
  backwards** — during a history backfill the dashboard's progress
  card visibly bounced up and down. Root cause was a counter
  regression across three layers whenever an agent restarted
  mid-backfill (which the 0.13.5 auto-update did): the restarted agent
  re-adopted its running job and re-reported absolute counters
  starting near zero, `reportProgress` wrote them with `$set` (so the
  stored count dropped, then climbed again), and the web hook merged
  socket deltas from any job id including stale ones. Fixed at all
  three: `services/import.js` now updates `completed`/`errors` with
  `$max` (monotonic high-water mark) and broadcasts the post-update
  authoritative numbers; the web `useImportStatus` hook drops
  cross-job events and clamps counters to their max; and `agentStart`
  hands an adopting agent its job's prior progress so the agent
  (0.13.6) seeds its counters and continues the count instead of
  restarting it.

- **Macro engine · chrono counter self-calibrates across SC2 patches** —
  the Mechanics card showed "0 / N chronos · 0%" for Protoss games on
  new game-data patches. Macro casts are classified by numeric
  ability link against a hardcoded per-build table
  (`core/event_extractor.py`), and every table shift Blizzard ships
  moves the chrono link and zeroes the counter until a new cutoff is
  hand-derived — the 722→723 (5.0.13→5.0.14) shift already required
  one such fix. `extract_macro_events` now detects the chrono link
  structurally when the table misses (zero chronos in a Protoss game,
  or a candidate link out-casting the table's chrono 3:1): chrono
  boost is the only Protoss ability repeatedly targeted at the
  caster's own buildings, and Battery Overcharge — the only other
  own-building-targeted cast — can exclusively hit Shield Batteries,
  which chrono never can. Pinned against the real build-96883
  reference replay under three simulated table shifts
  (`test_chrono_link_self_calibration.py`).

- **Game timeline · supply readout capped at the game's 200 ceiling** —
  the deep-dive timeline tooltip/readout showed values like
  "Supply 180/212". Raw tracker events keep counting `food_made` (and
  `food_used`) past 200 when a player overbuilds overlords/depots,
  but in-game supply never exceeds 200. `lib/gameTimeline.ts` now
  clamps both fields at ingestion so the chart line, tooltip, readout
  bar, and aria labels all agree with what the game displays.

- **Ladder Meta Radar · agent finally uploads the opponent's league** —
  the /meta page ("which openers actually win") showed "Not enough
  games yet" for every league and matchup regardless of corpus size.
  Root cause was on the agent side, not the API: the ladder-meta and
  league-percentile aggregations band the games corpus on
  `opponent.leagueId`, and `replay_pipeline` has always tried to stamp
  that field from `opp.league_id` — but the replay-engine's
  `PlayerInfo` never had a `league_id` field, so the `getattr`
  silently produced `None` for every replay and no upload ever
  carried a league (the pipeline test faked the opponent with a
  `SimpleNamespace(league_id=5)`, which is why it never caught this).
  With the field missing corpus-wide, every (league, matchup) bucket
  held zero games — permanently below the k-anonymity serve floors in
  `services/ladderMeta.js` / `services/leaguePercentiles.js`. The
  parser (replay-engine 1.5.1, agent 0.13.5) now extracts sc2reader's
  `highest_league` from replay initData and normalizes its enum
  (1=Bronze..7=GM, 0/8=unranked) onto the ladder enum everything else
  uses (0=Bronze..6=GM); the pipeline stamps it for ladder games only,
  since matchmaking is what makes the opponent's league a valid proxy
  for the game's bracket. Existing uploads backfill on resync (game
  upserts overwrite slim rows), then the nightly recompute fills the
  radar.

- **Agent auto-update · a tag push is now a complete release** — the
  installed agent's updater polls the API's `GET /v1/agent/version`,
  which only served rows manually POSTed to `/v1/agent/releases`; the
  website's download card, by contrast, reads the GitHub Releases feed
  directly. So cutting an `agent-v*` tag *looked* fully published (the
  site offered the new installer) while every installed agent silently
  stayed on the old build until someone remembered the manual curl —
  which is how the 0.13.3 building-death fix sat unshipped. The API now
  merges a second release source (`services/agentGithubReleases.js`):
  the newest eligible `agent-v*` GitHub release (semver-sorted,
  drafts/prereleases skipped, sha256 read from the `.sha256` sidecar,
  10-min cache with stale-on-error). `AgentVersionService.latest()`
  serves whichever source is newer; Mongo rows win ties so a manual
  publish can still override notes/minSupportedVersion. Disable with
  `AGENT_RELEASE_GITHUB_FALLBACK=off`; repo override via
  `AGENT_RELEASE_GITHUB_REPO`. Off under `NODE_ENV=test`.

- **Agent 0.13.3 · building-death pipeline actually released** — the
  two earlier fixes below (structure lifetimes on the upload payload,
  opponent-side mirror, explicit destroyed bit) landed in source after
  the 0.13.2 installer was built, and the agent version was never
  bumped — so no release carried them and installed agents kept
  uploading `macroBreakdown` payloads without `production_buildings` /
  `opp_production_buildings`. The Macro Breakdown Buildings roster
  therefore still fell back to cumulative build-order counts (the
  "BUILD ORDER" badge), and the panel's Recompute button couldn't help
  because the recompute runs on the same outdated installed agent.
  Bumped the agent to 0.13.3 so a release can be cut
  (`git tag agent-v0.13.3 && git push --tags`, then publish to the
  release feed); after the agent updates, affected games need a
  one-time Recompute (or agent Resync) to re-upload with lifetimes.

- **Macro breakdown · total building wipes now reach zero** — structure
  lifetime records now carry an explicit destroyed/survived result. This
  prevents the latest (or only) real death from being mistaken for the
  legacy game-end survivor timestamp, while older replay payloads retain
  their existing sentinel fallback in both the browser and scouting API.

- **Macro breakdown · destroyed buildings now come off BOTH rosters,
  including mid-construction kills** — the death-aware Buildings roster
  shipped earlier only worked when the stored game carried
  per-structure lifetimes, and in practice they were almost never
  there: the agent's `macroBreakdown` payload didn't include the
  extractor's `production_buildings` array at all, and the extractor
  never emitted an opponent-side mirror in the first place (opponent
  building lifetimes were tracked internally for kill attribution,
  then discarded). Both rosters therefore fell back to the cumulative
  build-order count, so killed sunkens/spines, spores, and cannons
  stayed on the count forever ("43 Spine Crawlers" late-game). Three
  fixes, one per layer:
  - the extractor (`core/event_extractor.py`) now materialises
    `opp_production_buildings` / `opp_bases` from the opponent
    lifetime tracker, mirroring the my-side arrays;
  - structures destroyed **or cancelled while still under
    construction** (a sniped warping cannon / morphing spine — they
    never fire `UnitDoneEvent`, so they previously produced no death
    record even though the build log counts their construction start)
    now yield a lifetime record too, on both sides. They're kept out
    of `bases` / `opp_bases` so inject/chrono/MULE expectation windows
    and phase detection are unaffected;
  - the agent (`replay_pipeline._compute_macro_breakdown`) now ships
    `production_buildings`, `opp_production_buildings`, `bases`, and
    `opp_bases` on every upload, and the API's game-record schema
    documents the new fields with size caps.
  The SPA's `deriveBuildingComposition` consumes those arrays and
  subtracts deaths whenever they are present. Existing uploads
  keep their cumulative fallback until re-uploaded (Recompute /
  Resync), after which both panels drop destroyed structures at the
  hovered time, exactly like the Units roster.

### Added

- **Replay rows now identify the Ghost Build workspace** — the icon-only
  arrow into a game's full analysis page is now a visible “Open game
  analysis” action. Desktop tables label the destination column, while
  mobile cards explain that the page contains the timeline, mechanics,
  build orders, and Ghost Build arming tools.

- **Genuinely distinct overlay frames** — overlay settings add five
  structural styles: Command Grid, Neon Arcade, Arena Broadcast, Void
  Nebula, and Terran Foundry. Each has its own geometry, accent-rail layout,
  texture, shadow, and typography; preset cards now preview those silhouettes
  instead of showing only a colour dot. Custom controls still override frame
  defaults, and the new allowlisted style token stays backward-compatible
  inside existing v1 OBS theme URLs.

- **Forward-only opponent-MMR enrichment** — a new API worker enriches
  recently ingested ladder games that are missing `opponent.mmr` from
  SC2Pulse's current, per-race 1v1 rating. It matches the race the
  opponent played, marks every lookup attempt so misses do not retry
  forever, and uses the shared Mongo advisory lock plus a 25-game
  per-tick cap on its 15-minute cadence. The default `createdAt`
  window is 14 days and is hard-capped at 30, deliberately leaving the
  historical corpus and all already-stored MMR values untouched. This
  makes current MMR an explicit approximation of game-time MMR; the
  downstream MMR-banded Ladder Meta Radar will start sparse and fill
  naturally as new games arrive.

- **Win rate by map by matchup** — the Maps tab gains a new section that
  cross-tabs each map against opponent race, so you can see (for example)
  that a map is strong PvZ but weak PvT rather than just its overall win
  rate. Backed by a new `/v1/maps/matchups` aggregation
  (`AggregationsService.mapMatchups`) that groups the filtered games by
  `(map, matchup)`; the UI groups the cells under each map header, honours
  the existing Min games picker per cell, and shows the map's full record
  in the header. Respects the same `map_pool` / `game_size` / race
  filters as the rest of the tab.

- **SC2Pulse "revealed" opponent names** — when a barcode (or otherwise
  anonymised) opponent is linked to a known pro/main on
  sc2pulse.nephest.com, that reveal now flows through to SC2 Tools. The
  SC2Pulse `proNickname` is captured off the `/group/team` member during
  the existing MMR pull (`PulseMmrService`) and persisted as
  `revealedName` on the opponents row. Because a reveal can land long
  after we first resolved an opponent's `pulseCharacterId` — which the
  id-backfill cron never re-touches — a dedicated re-check pass
  (`OpponentsService.backfillRevealedNames`, wired into the pulse
  backfill job) re-probes already-resolved rows on a throttled 24 h
  window and stores any reveal it finds. The revealed name is surfaced
  in three places: the Opponents tab + opponent profile (an "aka /
  revealed" chip next to the unreadable bars), the live Opponent overlay
  widget, and the Scouting widget (via `oppRevealedName` on the overlay
  payload). Opponents who aren't revealed are unaffected.

- **Macro tab rebuilt as the Macro Report** — the per-game inspector
  (which duplicated the macro-breakdown popover already reachable from
  every game row) is replaced by aggregate analytics the app had
  nowhere else: win rate by macro-score bucket ("does macro win you
  games?"), a leak ledger pricing every leak category in minerals with
  win-rate-with/without and an improving/worsening trend
  (current-vs-previous half of the filtered range), avg-score segments
  by matchup / game length / build with a flagged weak spot, and a
  "fix this first" focus card. Every row clicks through to the exact
  games behind the number (new `leak` / `macro_min` / `macro_max`
  games-list filters) and from there into the existing per-game
  breakdown. New `GET /v1/macro/report` endpoint
  (`MacroReportService`) reads only slim game rows — one aggregation
  round-trip, no synthesised data. The summary header (average score,
  coverage, backfill) is unchanged.

### Removed

- **Per-game APM/SPM chart** — removed app-wide (Macro tab and admin
  game detail). The curve it plotted counted command events only,
  i.e. effective APM, while the legend claimed APM; rather than
  relabel a redundant chart it's gone. The agent still uploads
  `apmCurve` payloads and the API still stores/serves them, so the
  chart can come back later without a data migration. The Resources
  over time and Chrono allocation charts remain on the admin game
  detail view.

### Fixed

- **Macro breakdown · Terran add-on icons** — the Unit & Building
  Roster's Buildings row rendered a two-letter text badge ("BA", "FA")
  for Terran add-on structures because the icon registry had no entry
  for their sc2reader names (`BarracksReactor`, `FactoryTechLab`,
  `StarportReactor`, …). Added dedicated `reactor.png` / `techlab.png`
  building icons and folded every `*Reactor` name onto the reactor icon
  and every `*TechLab` name onto the tech-lab icon (mirroring how the
  crawler and WarpGate variants already resolve). Each add-on chip now
  shows its actual image icon, with reactor vs tech lab kept visually
  distinct.
- **Macro breakdown · Buildings roster now removes destroyed
  structures** — the Unit & Building Roster's Buildings row counted
  every structure ever built (cumulative), so a 27-minute game showed
  inflated totals like "55 Pylons" / "38 Gateways" even after many had
  been destroyed. The roster now starts from that cumulative
  build-order count and subtracts each structure that was destroyed by
  the hovered time, read from the macro breakdown's
  `production_buildings` lifetimes (`born_time` / `died_time`) that the
  extractor already records. Survivors are detected via the
  game-end sentinel (every surviving structure shares the same
  `died_time`), so the fix is immune to small timebase drift and works
  on already-uploaded replays without a re-upload. Buildings that have
  no per-structure lifetime data (older payloads) fall back to the
  cumulative count and surface the same "build order" badge the Units
  row uses. The death-aware derivation (`deriveBuildingComposition`) is
  mirrored into the server-side scouting port so the opponent-profile
  per-phase Buildings counts drop destroyed structures too.
- **Strategy classifier · PvZ - Stargate into Robo no longer steals
  Glaives-first builds** — a Stargate opener that researched Resonating
  Glaives as the FIRST Twilight upgrade and only later added a Robotics
  Facility (Observer / Immortal support behind a Glaive Adept timing)
  was mis-labeled `PvZ - Stargate into Robo`. That rule fired purely on
  "Robo present + one Stargate unit" and was checked before
  `PvZ - Stargate into Glaives`, so a build whose Robo came AFTER the
  Twilight got pulled onto the Robo label even though Glaives was the
  defining tech choice. Added the `not glaive_first_off_twilight` guard
  the sibling Stargate rules (2/3 SG Phoenix, 2 SG Void Ray) already
  carry, so Glaives-first builds now fall through to
  `PvZ - Stargate into Glaives` while genuine Stargate-into-Robo builds
  (no Glaives-first signal) are unaffected. Fixed in both the canonical
  detector (`core/strategy_detector_pvz.py`) and the `detectors/user.py`
  mirror, with a regression test exercising both entry points.

- **"Share with community" now actually publishes** — the BuildEditor's
  "Share with community" toggle (shown when you "Save as new build" from
  a replay) and the build sheet's "Build is public" toggle stored a flag
  the server then ignored, so a build shared this way never reached the
  Community tab. `PUT /v1/custom-builds/:slug` now honours the flag:
  publishing on save when it's on, unpublishing when off, and mirroring
  the result onto the build's `isPublic` badge. Saving a build is never a
  side-effect publish — the toggle defaults off for new builds and only
  acts when you opt in. Re-publishing an edited build now **keeps its
  public URL and vote count** instead of minting a new slug and resetting
  votes to zero, and the published snapshot **strips private fields**
  (personal notes, source-replay id, internal ids) so the
  "personal notes stay private" promise holds. v3 builds also get a
  derived `PvT`-style matchup tag so they show up under the right
  community filter.
- **Publishing from the analyzer Builds tab works** — clicking a build
  row opened a dossier whose "Publish to community" posted the build's
  display name where the slug-keyed API expected a slug (always
  `build_not_found`), and whose "Save notes" hit a route that doesn't
  exist. The modal now resolves the saved custom build behind the label
  and reuses the same publish dialog and notes save as the Builds
  library; auto-classified labels with no saved definition get a clear
  "Save as new build first" explainer instead of a silent failure.
- **Build randomizer no longer re-spins at game end** — the overlay's
  build roulette is a game-START reveal but was firing a second time when
  a game finished. Its 26 s visibility timer unmounts the widget
  mid-match (resetting the in-component spin-dedupe ref); when the
  post-game `overlay:live` payload arrived after the replay parsed, both
  overlay clients re-showed every widget — remounting the randomizer —
  and `deriveSpinKey` still keyed off the lingering `match_ended`
  envelope (the socket only clears `liveGame` on idle/menu). The spin key
  now derives from the agent envelope only while the match phase is live
  (loading / started / in-progress), and neither overlay client re-shows
  the randomizer on a post-game payload carrying a result. Test fires and
  the agent-offline pre-game path still drive it.


### Migration notes

- **Ladder classification now spans all seasons (auto-reclassifies on
  deploy).** The ladder / non-ladder map filter was matching games only
  against the *current* ladder rotation, so any game played on a ladder
  map from a past season (since rotated out) was wrongly bucketed as
  "custom". The classifier now uses `ALL_LADDER_MAPS` — the full LotV
  1v1 + team ladder history (sourced from Liquipedia's Ladder Map
  Timeline) — unioned with the live current pool, baked into
  `util/isLadderMap.js` so it works even when Liquipedia is unreachable.
  Each game records the classifier version that stamped it
  (`isLadderMapV`); the startup backfill job reclassifies any game not
  at the current version (`LADDER_CLASSIFY_VERSION`) on the next deploy,
  then self-skips. So **no manual step is needed** — merging + deploying
  reclassifies existing history automatically (bump
  `LADDER_CLASSIFY_VERSION` whenever the map list changes to trigger a
  fresh pass). Disable the auto-pass with
  `SC2TOOLS_LADDER_BACKFILL_DISABLED=1`; the one-shot
  `node apps/api/src/db/migrations/2026-05-27-backfill-is-ladder-map.js`
  remains for a manual run.

  The map name is still a *proxy*, though — a custom game played on a
  ladder map would look like ladder. The agent (v0.10.0+) now emits an
  authoritative `isLadderGame` flag read from the replay's matchmaking
  category; ingest, the backfill job, and the migration all **prefer
  that flag** when present and fall back to the map-name proxy
  otherwise. So games re-ingested by the new agent (via a Resync)
  classify with 100% accuracy regardless of the map.

- **Ladder-map backfill.** The new ladder / non-ladder map filter
  `$match`es on a stored `isLadderMap` boolean that only fresh ingests
  carry. Two ways to classify pre-existing games (both match the stored
  map name against the live ladder pool, 1v1 + team — no replay
  re-upload needed):
  - **Automatic (default):** the API runs a guarded, idempotent
    backfill on startup (`jobs/ladderMapBackfillJob.js`). It only
    touches games missing the field, self-skips once the dataset is
    fully classified, never blocks boot, and refuses to write if the
    pool resolves empty. Disable with
    ``SC2TOOLS_LADDER_BACKFILL_DISABLED=1``.
  - **Manual one-shot:**
    ``node apps/api/src/db/migrations/2026-05-27-backfill-is-ladder-map.js``
    (``--dry-run`` / ``--batch=N`` / ``--user=ID``), e.g. via Render's
    Shell, for a controlled run or a re-classify after a pool rotation.
  Note: the sibling 1v1 / team filter relies on `playerCount`, which
  was never stored historically and CANNOT be backfilled — only games
  re-ingested by the v0.9.0+ agent (e.g. via a Resync) gain it.

- **Timebase rescale** (PR #309 + the 2026-05-17-rescale-timebase
  one-shot migration). After upgrading, run
  ``node apps/api/src/db/migrations/2026-05-17-rescale-timebase.js``
  to rescale your existing game data from the broken 16 fps sc2reader
  scale to the real LotV 22.4 fps scale the new agent emits. Without this, build-rule
  thresholds saved before the migration will not match games ingested
  after it (a "Stalker before 4:30" rule written against
  pre-migration buildLog text will be ~1.4× too late versus fresh
  ingests). The script snapshots each rewritten collection to
  ``<name>_timebase_pre`` before writing, stamps
  ``_timebaseScaledAt`` per doc so re-runs are no-ops, and drops the
  derived caches that regenerate on read. See the script header for
  ``--dry-run`` / ``--force`` / ``--user`` flags.

### Added

- **Per-race ladder MMR on the opponent deep-dive** — the opponent
  profile now shows an "MMR by race" table (current 1v1 MMR, season
  games, league per race) sourced live from SC2Pulse, instead of
  collapsing an opponent to a single number. Fixes the confusing case
  where a Protoss main who off-races Zerg surfaced only their (lower)
  most-recently-played Zerg MMR — the header pill now shows their
  highest-rated race. New `GET /v1/opponents/:pulseId/pulse-races`
  endpoint + `PulseMmrService.getRaceBreakdown`. The single stored MMR
  remains the fallback when SC2Pulse can't resolve the opponent.
  Per-race ratings are current-season and region-correct: candidates
  are filtered to the region whose current season was queried, so a
  colliding season battlenetId (CN's current season number equals an
  ancient NA/EU/KR season) can no longer surface a player's
  long-retired peak as their headline MMR. The table labels its
  "Season games" column (live current-season ladder count) and the
  opponents-list "Last MMR" column (rating from the most recent game
  vs them) so the data sources read clearly. SC2Pulse load is kept low:
  the breakdown is cached an hour per opponent (a ladder rating barely
  moves within one), and since a characterId lives in exactly one
  region the lookup is scoped to that region's current season — one
  SC2Pulse call per opponent instead of one per region (with identical
  season ids deduped for the unscoped/overlay path too).

- **Ladder-map and game-size filters in the global FilterBar** — two
  new segmented controls drive every analyzer tab (Opponents,
  Strategies, Trends, Maps, Builds) through the shared filter context:
  - **Maps · Ladder / Custom**: keep only games on the current SC2
    ladder map pool (1v1 and team ladder maps both count) or only games
    on non-pool (custom / arcade) maps. The API stamps an
    `isLadderMap` boolean on each game at ingest by matching the map
    name against the live Liquipedia-sourced pool
    (`LadderMapPoolService`); the FilterBar then `$match`es on it.
  - **Players · 1v1 / Team**: keep only two-player games or only team
    games (more than two players). Backed by a new `playerCount` the
    agent records per replay from the parsed player list.
  Both filters persist across reloads. Games uploaded before these
  fields shipped carry no classification and fall out of both buckets
  until re-uploaded.

- **Phase analytics rollout · build dossier, strategy drill-down,
  opponent profile, and pre-game scouting** — a single calibrated
  phase model (Early / Early-Mid / Mid / Mid-Late / Late) now drives
  four new surfaces, all backed by the same `phaseClassifier`
  service and the same trajectory + transition primitives:
  - **Phase trajectory + composition view on every build dossier**:
    `PhaseTrajectoryStrip` and `PhaseCompositionTabs` render inline
    on `/app → Builds` and `/builds/[slug]` for any custom build
    with ≥10 matched games. The strip shows the cohort's typical
    phase walk over time; the tabs break down unit composition,
    win rate, and final-phase distribution per phase bucket.
    Wired through the new `/v1/custom-builds/:slug/compositions`
    API route (`apps/api/src/services/buildCompositions.js`).
  - **Game transition Sankey (build → opp strategy → final phase
    → late comp)**: `BuildTransitionSankey` renders the four-stage
    flow on the same dossier. Backed by
    `/v1/custom-builds/:slug/transitions`
    (`apps/api/src/services/buildTransitions.js`); accessible
    `<table>` fallback for screen readers ships in the same
    component.
  - **Phase comparison in `StrategiesTabBuildVs`**: drill into a
    strategy with ≥5 matched games and the new
    `StrategyPhasePanel` + `BuildVsStrategyComparison` 2-col layout
    renders inline above the existing `StrategyMmrPanel`. Backed by
    `apps/api/src/services/strategyPhases.js`, with a snapshot test
    that pins the calibration.
  - **Opponent profile phase section**: recurring opponents on
    `/app → Opponents → [profile]` now show the same trajectory
    + Sankey pair, keyed on the opponent's perspective.
    Backed by `apps/api/src/services/opponents.js` phase routes
    and the `opponentsPhases.test.js` fixture suite.
  - **Phase-aware pre-game scouting widget**: the overlay widget's
    LAST GAMES rows are preserved verbatim; a new compact phase
    strip with the opponent's forecast phase trajectory now renders
    ALONGSIDE them. Triggered from `/settings/overlay` "Test
    widget" the same way the existing card is.

### Added

- **Strategy classifier · PvP Glaive Adept labels (0.8.8)**: PvP had
  no Glaive Adept classification, so two common builds were mis-tagged
  by the Blink-keyed rules — a Robo-first Glaive build (Robo →
  Twilight → Glaives) fell into `PvP - Rail's Blink Stalker (Robo
  1st)`, and a Twilight-first Glaive build that later picked up Blink
  fell into `PvP - Blink Stalker Style`. Adds **`PvP - Robo into
  Glaives`** (Robo before Twilight + Glaives is the first Twilight
  upgrade) above Rail's Blink Stalker, and **`PvP - Adept Glaives`**
  (Twilight is the first tech + Glaives first off it) above Blink
  Stalker Style. Order-based with no Gateway window (same principle as
  the PvZ / PvT Glaive rules); the generic `1/2 Gate Expand` opener
  labels fall through on a Glaives-first transition so the new labels
  are reachable. Mirror in `SC2Replay-Analyzer/detectors/user.py` in
  sync; two catalog entries in `data/build_definitions.json` AND
  `apps/web/lib/build-definitions/pvp.ts`. 8 new tests in
  `test_strategy_detector_pvp_glaives.py`; self-contained
  strategy-detector suite 135/135 passing.

### Fixed

- **Live overlay · opponent Pulse/MMR misses at game start (agent
  0.9.1)**: during a real game the overlay often showed no opponent MMR
  / Pulse profile even though the on-demand diagnostics "Retry" resolved
  the same opponent instantly. The paths resolve by different keys — the
  diagnostics/post-game paths key off the replay's toon handle
  (`region-realm-bnid`, exact) while the live game-start path only has
  the display name (Blizzard's local `/game` API exposes no toon handle
  or MMR mid-game), so it ran a fuzzy, region-blind name search. The
  agent now (a) forwards the streamer's own region to the live Pulse
  lookup (in 1v1 the opponent shares that server, so it disambiguates
  cross-region name collisions), (b) accepts the `NA` region label as an
  alias for SC2Pulse's `US`/code 1 so the hint actually applies, and
  (c) strips a leading clan tag (`[oM]Cure` → `Cure`) before the name
  search, mirroring the post-game pipeline. Pure barcodes still can't be
  resolved by name mid-game — only the post-game toon-handle path can —
  because the local SC2 API never exposes the opponent's toon handle.
  Tests: 4 new cases; live + bridge suites 36/36.
- **Admin + per-user opponent identity/MMR diagnostics** (cloud): new
  "Identity & MMR diagnostics" panel (admin drill-down + the user's own
  opponent deep-dive) explains why a Pulse ID shows `TOON` or an MMR
  shows `—`, with a Retry that forces a fresh SC2Pulse resolve + MMR
  refetch. Toon-only opponents now also attempt an MMR fetch by toon
  handle at ingest instead of being skipped. See PR #404.
- **Strategy classifier · PvZ - Stargate into Glaives is order-based
  (0.8.7)**: user-reported misclassification — a `Stargate → Twilight
  → Glaives-first → Blink-later` build (a Phoenix / Oracle into Glaive
  Adept timing with a heavy Gateway count) was labelled `PvZ -
  Standard Blink Macro` instead of `PvZ - Stargate into Glaives`. Root
  cause: the rule required `4 <= gate_count_6min <= 8`, so a real
  Glaive Adept timing (9+ Gateways for mass Adepts) failed the upper
  bound, skipped the Glaives label, and fell through to the Blink-macro
  rule once Blink was researched second on a 3rd base. The sibling
  `PvT - Stargate into Glaives` rule never had a Gateway window. Fix
  removes the window from `PvZ - Stargate into Glaives` so it
  classifies purely on ordering (Stargate before Twilight + Glaives is
  the FIRST upgrade off the Twilight, before Blink AND Charge). The
  `SC2Replay-Analyzer/detectors/user.py` mirror — which was further
  behind, using a loose Glaives-*exists* check plus an even tighter
  `<= 6` cap — was brought back in sync to use the same
  `glaive_first_off_twilight` signal. Catalog description refreshed in
  `data/build_definitions.json` AND
  `apps/web/lib/build-definitions/pvz.ts`. 2 new regression tests in
  `test_strategy_detector_pvz_adept_glaives.py` (heavy 9-Gateway and
  low-Gateway Glaives builds); self-contained strategy-detector suite
  127/127 passing.
- **Strategy classifier · PvZ - Stargate into Robo + PvZ - Stargate
  Opener (0.8.5 → 0.8.6 cosmetic rename)**: user-reported regression
  (Ruby Rock LE 2026-04-01 10:39:06) — a Stargate-FIRST opener that
  produced Phoenix and added a Robotics Facility for Immortal /
  Observer / Disruptor support was labelled `PvZ - 2 Stargate
  Phoenix`. The build was a classic Stargate-into-Robo transition
  that the PvZ tree had no dedicated label for, so the count-by-10:00
  signature of 2 SG Phoenix won by default. The PvT classifier
  already had `PvT - Phoenix into Robo` and `PvT - Stargate Opener` —
  they were never mirrored into PvZ. Fix adds three things: **(1)**
  `not has_building("RoboticsFacility", 600)` guard on the three
  pure-Phoenix / pure-VR Stargate-rush rules (2/3 SG Phoenix, 2 SG
  VR) — a Stargate opener that adds Robo is a hybrid and shouldn't
  claim the pure label. **(2)** New `PvZ - Stargate into Robo` label
  (PvZ counterpart of the PvT - Phoenix into Robo rule; renamed in
  PvZ to use the generic "Stargate into" phrasing because the rule
  accepts any Stargate unit — Phoenix / Oracle / Void Ray — not just
  Phoenix specifically) that fires for `stargate_first_tech + Robo +
  >=1 real Phoenix / Oracle / Void Ray by 10:00`. **(3)** New
  `PvZ - Stargate Opener` catch-all for any Stargate-first build that
  didn't match a more specific Stargate-prefixed rule (e.g. a
  Stargate that got harassed off mid-construction, or an unusual
  midgame composition without a named bucket) — previously these all
  fell through to `Macro Transition (Unclassified)`. Both new entries
  shipped in `data/build_definitions.json` AND
  `apps/web/lib/build-definitions/pvz.ts`. Mirror in
  `SC2Replay-Analyzer/detectors/user.py` in sync. 5 new regression
  tests in `test_strategy_detector_opener_guards.py` cover the
  reported case, Oracle / VR variants, the new catch-all, and a
  positive control (pure 2 SG Phoenix still matches). Full
  strategy-detector test suite: 142/142 passing. The 0.8.6 bump on
  top of 0.8.5 is purely the cosmetic rename of the new label
  ("Phoenix into Robo" → "Stargate into Robo") -- no behaviour
  change.
- **Strategy classifier · PvZ 2/3 SG Phoenix + 2 SG Void Ray refinements
  (0.8.4)**: two follow-ups to the 0.8.3 Stargate-opener guard,
  shipped together. **(1) Glaives-disqualifier on the Stargate-rush
  rules** — user-reported replay (Taito Citadel LE, 2026-05-25
  10:05:36) opened with Stargate FIRST (so the 0.8.3
  `stargate_first_tech` guard correctly passed it) but the player
  added a Twilight Council after the Stargate and researched Glaives
  first — a textbook Stargate-into-Glaives Adept timing with Phoenix
  as scouting / harass support. The 2 SG Phoenix rule still mis-fired
  because its count-by-10:00 signature ran BEFORE
  `Stargate into Glaives` and had no signal that distinguished pure
  Phoenix builds from Glaives builds with Phoenix support. Fix hoists
  `glaive_first_off_twilight` and adds
  `AND not glaive_first_off_twilight` to all three Phoenix-/VR-count
  Stargate-rush rules (2 SG Phoenix, 3 SG Phoenix, 2 SG Void Ray).
  Carrier / Tempest / AlphaStar intentionally NOT guarded — their
  Fleet Beacon + capital-ship window is too tight for a
  Glaives-into-capital-ship transition. **(2) Every opener guard in
  `detect_pvz` is now pure tech-ordering, no time thresholds** —
  user feedback: an opener is defined by what tech building was
  committed FIRST, period. Applied symmetrically across
  `stargate_first_tech` (was `sg_time < 360`), `twilight_first_tech`
  (was `twilight_time < 480`), DT Opener (was `dark_shrine_time <
  480`), Robo Opener (was `has_building("RoboticsFacility", 420)`),
  and Stargate-into-Glaives (was `sg_time < 420`). The time
  thresholds were double-counting — tech-ordering already excludes
  transitions, so the only thing the time clauses ever excluded was
  slow-but-pure openers (which then fell through to "Macro Transition
  (Unclassified)"). Downstream constraints (gate count, unit count,
  upgrade research, base count) already filter inappropriate matches.
  Catalog prose for all six Stargate-rush rules + DT Opener + Robo
  Opener + Stargate-into-Glaives + Adept Glaives (Robo) + Adept
  Glaives (No Robo) updated to drop the "(built before X:00 ...)"
  / "by 9:00" qualifiers (the Adept Glaives rules actually use the
  `gate_count_6min` window, so the "Gateways by 9:00" wording was
  always stale). Updates applied to both the Python catalog
  (`data/build_definitions.json`) and the TS catalog that powers
  the `/definitions` page (`apps/web/lib/build-definitions/pvz.ts`).
  Mirror in `SC2Replay-Analyzer/detectors/user.py` in sync. 7 new regression
  tests in `test_strategy_detector_opener_guards.py` cover both
  refinements plus positive controls (slow Stargate, slow DT, slow
  Robo, slow Twilight Glaives all classify correctly; pure 2 SG
  Phoenix still matches; Stargate-first-into-Blink still matches
  because Blink ≠ Glaives). Full strategy-detector test suite:
  137/137 passing.
- **Strategy classifier · PvZ Stargate-rush labels now require Stargate
  to be the FIRST tech building + new PvZ - DT Opener path + Zerg
  Nydus check runs before Muta Rush (0.8.3)**: three user-reported
  mis-classifications in the same session, all rooted in
  count-by-10:00 rules with no opener-ordering check.
  1. **PvZ - Carrier Rush, Tempest Rush, 2/3 Stargate Phoenix, 2
     Stargate Void Ray, AlphaStar Style** all fired on "Stargate + X
     by 10:00" with no guard that Stargate was the FIRST tech
     committed. A DT opener (Dark Shrine first) that transitioned
     into Carriers / Mothership in the midgame mis-fired as Carrier
     Rush; a Glaive Adept timing (Twilight first) that added 2
     Stargates around 7:00 to counter Lurkers mis-fired as 2 Stargate
     Phoenix. Every Stargate-rush rule in
     `core/strategy_detector_pvz.py` now requires
     `sg_time < 360 AND sg_time < twilight_time AND sg_time <
     dark_shrine_time AND sg_time < robo_time` so the label means
     what it says: Stargate was the first tech building. Mirror of
     the same OPENER-ordering principle applied across PvT in 0.8.1.
  2. **New `PvZ - DT Opener` label**: a clean DT opener (Dark Shrine
     first, real Dark Templar lands, no Warp Prism) had no home in
     the PvZ tree — the only DT-related rule was
     `PvZ - DT drop into Archon Drop` which requires a Warp Prism,
     so plain DT builds fell through to
     `PvZ - Macro Transition (Unclassified)` (or, before fix #1,
     mis-fired as Carrier Rush when they added Stargate tech
     later). New rule fires when `DarkShrine` is built before
     8:00 AND before any Stargate / Robotics Facility, with ≥1
     real Dark Templar by 9:00. Catalog entry shipped in
     `data/build_definitions.json` and
     `apps/web/lib/build-definitions/pvz.ts`; the public catalog
     count goes from 101 to 102 entries. Mirrored in
     `SC2Replay-Analyzer/detectors/user.py`.
  3. **Zerg opponent classifier · Nydus check now runs BEFORE the
     Muta-rush check in both Hatch-First and Pool-First branches.**
     The Muta rule fired on any Spire by 7:00 with `<45` drones; a
     Nydus opener that also added a Spire (late air follow-up,
     Brood Lord prep) mis-fired as 2 Base Muta Rush because the
     Muta check ran first and the Nydus check was dead code. The
     Pool-First branch had NO Nydus check at all — a Pool-First
     Nydus opener silently fell through to "Zerg - Pool First
     Opener", a macro-flavored catch-all that hid the all-in.
     Both branches in `core/strategy_detector_opponent.py` now
     check `NydusNetwork` first and the Pool-First branch has a
     real Nydus check. Mirrored in
     `SC2Replay-Analyzer/detectors/opponent.py`.

  9 new regression tests in
  `tests/core/test_strategy_detector_opener_guards.py` cover all
  three mis-classifications plus positive controls (true Carrier
  Rush / true 2 Stargate Phoenix / true Muta Rush still match) plus
  the clean DT Opener path plus catalog presence. All 128
  strategy-detector tests pass.
- **Strategies drill-down · build × strategy comparison now describes
  the same N games on both sides** (`#StrategiesTabBuildVs`). When the
  user clicked a cell in the build × strategy matrix, the resulting
  side-by-side trajectory used to compare incomparable populations: the
  left ("WHAT YOU TYPICALLY DO") column filtered the user's games by
  `myBuild === build` only, while the right ("WHAT THEY TYPICALLY DO")
  filtered by `opponent.strategy === strategy` only. For a player with
  a narrow build label but a broad opp-strategy bucket this produced
  wildly asymmetric counts (e.g. 15 games on the left vs. 503 on the
  right for `PvZ - AlphaStar Style (Oracle/Robo)` × `Zerg - 3 Base Macro
  (Hatch First)`) and the trajectories meant different things on each
  side. The drill-down now passes the OTHER axis through as a query
  parameter on all three endpoints
  (`/v1/custom-builds/:slug/compositions?strategy=…`,
  `/v1/builds/:name/phases?strategy=…`,
  `/v1/strategies/:name/phases?build=…`); both
  `StrategyPhasesService.evaluate` /
  `StrategyPhasesService.evaluateByBuildName` and
  `CustomBuildsService.evaluateBuildPhases` accept the cross-axis filter
  and restrict the matched set to the build × strategy intersection. The
  route-layer phase cache keys include the cross-axis suffix so
  unscoped (BuildDossier) and cell-scoped (drill-down) payloads for the
  same slug never alias. Header copy updated to reflect the new
  semantics. 5 new regression tests in
  `apps/api/__tests__/builds.test.js` +
  `apps/api/__tests__/customBuildsMatches.test.js`; existing
  `BuildVsStrategyComparison.test.tsx` assertions updated for the new
  query string.
- **Strategy classifier · every PvT OPENER label now requires
  its labelled tech to be the FIRST tech building (0.8.1 full
  sweep)**: same principle from the Robo First fix (0.8.0) and
  the Standard Charge Macro fix earlier in 0.8.1, now applied
  to every remaining PvT rule that names a specific opener.
  `Phoenix into Robo` and `Phoenix Opener` now require
  `sg_time < robo_time AND sg_time < twilight_time` (Stargate-
  first). `7 Gate Blink All-in`, `8 Gate Charge All-in`,
  `2 Base Templar (Reactive/Delayed 3rd)`, and `2 Gate Blink
  (Fast 3rd Nexus)` now require `twilight_time < robo_time AND
  twilight_time < sg_time` (Twilight-first). Without these
  guards a Robo-first opener that ADDED a Stargate / Twilight /
  TA later in the midgame would mis-fire the named label and
  steal the replay from the Robo First branch. Catalog prose
  for all six rules updated. Mirror in
  `SC2Replay-Analyzer/detectors/user.py` in sync. 7 new
  regression tests (one per affected rule + a positive case)
  in `test_strategy_detector_pvt_gateway_opener_variants.py`.
- **Strategy classifier · `PvT - Standard Charge Macro` now also
  requires Twilight to be the FIRST tech building (0.8.1
  follow-up to the 0.8.0 fix below)**: 0.8.0 replaced the strict
  `not has_building("Stargate", 9999)` guard with
  `twilight_time < sg_time` so Twilight-opener Charge macros
  with a midgame Stargate transition would classify here. But
  that check is trivially satisfied by any build that researched
  Charge with no Stargate exists earlier — including Robo-first
  openers that add a Twilight Council later for Charge support
  on 3 bases. So a Robo-first opener with a later Twilight + Charge
  was mis-firing Standard Charge Macro before the Robo First branch
  below could claim it. The fix adds the missing
  `twilight_time < robo_time` ordering check, mirroring the
  symmetric Robo First rule which has BOTH `robo_time < sg_time`
  AND `robo_time < twilight_time`. Standard Charge Macro now means
  what the label says: Twilight is the FIRST tech building (before
  both Robo and Stargate). Robo-first openers correctly fall
  through to Robo First. Mirrored in
  `SC2Replay-Analyzer/detectors/user.py`. Catalog prose updated.
  Regression test
  `test_robo_first_opener_with_later_twilight_and_charge_is_robo_first_not_standard_charge_macro`
  pins the Tourmaline LE shape — Robo at 2:43, Twilight at 6:00,
  Charge at 7:00, 3rd Nexus at 7:30, no Stargate.
- **Strategy classifier · `PvT - Standard Charge Macro` now
  describes the OPENER, not the entire composition**: same
  anti-pattern as the Robo First fix below — Standard Charge
  Macro carried `not has_building("Stargate", 9999)` which
  excluded any Twilight-opener Charge macro with a later Stargate
  tech-switch from the bucket. Found during the post-fix audit
  for "ever" guards across PvT / PvZ / PvP / opponent rules.
  The guard is replaced with `twilight_time < sg_time` so a
  Twilight-first 3-base Chargelot macro that adds a Stargate
  later in the midgame (Skytoss tech-switch, end-game Tempests,
  late Phoenix harass) still classifies as Standard Charge
  Macro. Stargate-led openers remain correctly caught by
  Stargate-into-Charge earlier in the chain. Mirrored in
  `SC2Replay-Analyzer/detectors/user.py`. Catalog prose
  updated in three places. Regression test
  `test_standard_charge_macro_fires_with_twilight_opener_and_late_stargate`
  pins the new positive case; the existing
  Stargate-first-then-Charge test is renamed to
  `test_standard_charge_macro_does_not_fire_when_stargate_is_first_tech`
  and now asserts the build resolves to Stargate into Charge
  (the correct label for that ordering).
- **Strategy classifier · `PvT - Robo First` now describes the
  OPENER, not the entire composition**: the previous strict rule
  carried a `not has_building("Stargate", 9999)` guard that excluded
  any build with a Stargate at any point from the Robo First bucket
  (the 31c38df / "Robo+Sg hybrid" change). That produced false
  negatives on the natural case: a Robo-first opener that later
  transitions into Stargate tech in the midgame (Skytoss tech-switch,
  end-game Tempests, late Phoenix harass). User-reported example:
  Tourmaline LE 2026-05-20 16:48 replay opened Gateway → Cyber →
  Robo at 2:43 — textbook Robo First — but the midgame Stargate
  knocked it into `PvT - Macro Transition (Unclassified)`. Catch-all
  rules below (Phoenix into Robo / Stargate Opener) only fire on
  Stargate-led openers (Stargate before Robo), so Robo-first
  openers with later Stargate transitions had nowhere to land. The
  Robo First rule now keys solely on the opener:
  `Robo before Twilight Council AND Robo before any Stargate`,
  matching the user's mental model that "Robo First" describes
  what the player opened with — not what their full composition
  ends up looking like by minute 12. Catalog prose updated;
  regression tests added in
  `test_strategy_detector_pvt_stargate_variants.py` (the
  Robo+Stargate-hybrid case now asserts it IS Robo First) and
  `test_strategy_detector_pvt_gateway_opener_variants.py` (the
  Tourmaline LE replay shape). Mirrors the legacy
  `SC2Replay-Analyzer/detectors/user.py` behaviour, which never
  carried the strict guard. Supersedes the entry below under
  `### Changed` for the same rule.
- **Real-game-time timestamps everywhere** — all build-log and
  replay-event timestamps now reflect the real in-game clock.
  Previously every timestamp was emitted at sc2reader's hard-coded
  16fps scale (``Event.second = frame // 16``), which is 1.4× too
  high on LotV replays (the real frame-rate is 22.4 fps).
  Affects ``buildLog`` / ``oppBuildLog`` text lines, macroBreakdown
  ``time`` / ``born_time`` / ``died_time`` fields, ability-event
  timestamps, ``unit_timeline`` ticks, and APM-curve sample times.
  The fix lives in a new ``core/timebase.py`` utility that infers
  the true fps from ``replay.frames / replay.length.seconds`` (so
  legitimate HotS / WoL replays at the genuine 16 fps still resolve
  correctly) and falls back to LotV's 22.4 fps when the header is
  incomplete. Mirrored in both the SC2Replay-Analyzer and
  reveal-sc2-opponent-main extractor copies, and in the agent's APM
  curve fallback. Existing stored games will be migrated in a
  one-shot pass (see issue #308 / Prompt 15). PR #309.
- **Strategy classifier · Terran 1-base 1-1-1 was lumped into the
  composition fallback**: the opponent-side Terran detector treated
  the OrbitalCommand morph of the main Command Center as a "2nd
  base" event (along with PlanetaryFortress morphs), because
  `cc_events` flattened all three name variants into one sorted
  list. For a real 1-base 1-1-1 all-in (1 CC, OC morph at ~2:11,
  Factory in main, Starport in main, no expand for the whole game)
  this gave `second_cc_time ≈ 130 s`, which is BEFORE the
  Factory's start time — so the rule chain skipped
  `Terran - 1-1-1 One Base` and tried `Terran - 1-1-1 Standard`
  instead. With no Engineering Bay on the field by 7:30 the
  classifier then fell all the way through to the composition
  fallback (`Terran - Bio / Mech / Sky / Stargate Comp`),
  hiding the 1-base all-in inside a macro bucket. The detector now
  counts ONLY `name == "CommandCenter"` events when computing
  `second_cc_time`; OC / PF morphs emit under their own names and
  are correctly ignored as same-building events. Mirrored in the
  legacy SC2Replay-Analyzer copy.

### Changed

- **Strategy classifier · `PvT - Stargate into Charge / Glaives /
  Blink` now require Robo-AFTER-Twilight**: if a Robotics Facility
  (or anything that requires one — an Immortal / Robotics Bay) lands
  BEFORE the Twilight Council, the build committed to a Robo path
  and the Twilight-led label is the wrong call. Those replays were
  getting silently stolen from `PvT - Phoenix into Robo` because the
  Stargate-into-X rules sit above it in the chain. The three rules
  now skip on `robo_time < twilight_time || immortal_time <
  twilight_time || robobay_time < twilight_time` so Phoenix-into-Robo
  catches the replay correctly. Catalog prose updated.
- **Strategy classifier · `PvT - Robo First` and `PvT - Standard
  Charge Macro` now require NO Stargate**: a Stargate at any point
  in the build means the game is a Robo+Sg or Charge+Sg hybrid, not
  the canonical pure-Robo / pure-Gateway-macro opener. Both rules
  used to fire on hybrid replays that should have landed under
  Stargate-into-X / Phoenix-into-Robo / Stargate Opener instead.
  Catalog prose for both updated.
- **Strategy classifier · "Game Too Short" threshold raised 30 s →
  45 s**: replays that survived to 32-40 s usually still amount to
  one Pylon and a handful of starting workers — not enough to call
  a build order. The wider window captures more leavers / drops
  into the matchup-prefixed `Game Too Short` bucket and out of the
  `Macro Transition (Unclassified)` catch-all. The FilterBar
  tooltip and all 9 `<X>v<Y> - Game Too Short` catalog entries
  reflect the new threshold; the "Hide too-short games" toggle
  behaviour and persistence are unchanged.

### Added

- **Strategy classifier · "Game Too Short" bucket per matchup**: the
  desktop agent's strategy detector now emits a matchup-prefixed
  `<X>v<Y> - Game Too Short` label on BOTH `myBuild` and
  `opponent.strategy` for any replay that ended in under 45 seconds
  (no build order developed). Nine labels — `PvP`, `PvT`, `PvZ`,
  `TvP`, `TvT`, `TvZ`, `ZvP`, `ZvT`, `ZvZ` — ship in the catalog
  with prose on `/definitions`. The same string lands on both fields
  so the data view stays consistent and the cohort is filterable as
  one group instead of being absorbed by `Macro Transition
  (Unclassified)` or `Unclassified - <Race>`.
- **Analyzer · "Hide too-short games" toggle**: the global
  `FilterBar` now carries a checkbox that drops every
  `Game Too Short` bucket from the Opponents, Strategies, Trends,
  Maps, and Builds tabs in one shot. The toggle flips
  `exclude_too_short=true` on the shared filter context;
  `filtersToQuery` forwards it to the API and `gamesMatchStage`
  applies a negated `Game Too Short$` regex on whichever side
  (`myBuild` / `opponent.strategy`) the user hasn't already
  constrained. **Default on** so KPI strips / opponent profiles /
  aggregates aren't polluted by disconnects + insta-quits out of
  the box; the user's explicit opt-out persists in localStorage as
  a boolean so refreshes don't re-enable it.

- **Strategy classifier · eight new build labels** wired end-to-end
  through the desktop agent's `OpponentStrategyDetector` /
  `UserBuildDetector`, the `/definitions` catalog, the analyzer
  drill-downs, and the stream overlay icon registries:
  - **`Terran - Proxy Starport Hellion Drop`** — sub-classifies the
    Yoon-style expanding proxy Starport + Hellion drop out of the
    generic `Terran - Proxy 1-1-1` bucket. Fires when a proxy
    Starport sits beside a 2nd Command Center and the FIRST Starport
    unit is a Medivac (the bus for the Hellions).
  - **`PvZ - Adept Glaives (No Robo)`** — Twilight Council is the
    FIRST tech building after the Cybernetics Core, Resonating
    Glaives is the FIRST upgrade out of Twilight, 4-8 Gateways by
    9:00, no Robotics Facility.
  - **`PvZ - Adept Glaives (Robo)`** — same opening signature +
    Robotics Facility for Observer / Immortal support.
  - **`PvZ - Stargate into Glaives`** (refined) — Stargate first
    tech, then Twilight Council, Glaives FIRST off Twilight (not
    Blink — that's Stargate into Blink). Gateway range widened to
    4-8 and the rule now strictly enforces upgrade order.
  - **`PvT - Stargate into Charge`** — Stargate before Twilight,
    Charge is the FIRST upgrade out of the Twilight Council. The
    Stargate unit produced does NOT matter.
  - **`PvT - Stargate into Glaives`** — same but Glaives first
    (the old-school Phoenix-into-Glaive-Adept midgame timing).
  - **`PvT - Stargate into Blink`** — same but Blink first.
  - **`PvT - Stargate Opener`** — catch-all: Stargate is the FIRST
    tech building after the Core and the build didn't match any
    more specific Stargate-prefixed PvT rule. Custom builds can
    refine from here.
  - **`TvP - 1-1-1 One Base`** — Terran user-side label: Barracks +
    Factory + Starport all built BEFORE the 2nd Command Center,
    none of the three is proxied. The classic 1-base 1-1-1 all-in
    vs Protoss (Cloak Banshee / Marine-Tank / Marine-Medivac-Tank
    pressure off a single base).

### Fixed

- **Strategy classifier · Glaive upgrade substring**: the
  `OpponentStrategyDetector` calls `has_upgrade_substr("Glaive", …)`
  to spot Adept Resonating Glaives, but `sc2reader` emits the raw
  `upgrade_type_name` as `AdeptPiercingAttack` — so
  `"Glaive" in "AdeptPiercingAttack"` was always `False` and the
  `Protoss - Glaive Adept Timing`, `PvZ - 7 Gate Glaive/Immortal
  All-in`, and old `PvZ - Stargate into Glaives` rules silently
  never fired on real replays. All three call sites now accept both
  `AdeptPiercing` and `Glaive` substrings, so these labels will
  start appearing in production once agents pick up `0.6.6`.

### Changed

- **Arcade · Bingo: Ladder Edition**: card overhaul. The per-map
  "Win on …" cells are gone; the candidate pool is now built from
  ~50 deduplicated objectives covering races, race + time combos
  (e.g. "Win as Zerg in under 8 min", "Win vs Terran in 20+ min"),
  win streaks (3 / 5 in a row), volume goals (play 10, win 10),
  macro thresholds (70+ / 80+ / 90+, plus "win with macro under 40"),
  APM thresholds, MMR matchups (close-mirror, +200 upset), build-name
  keyword matches against `myBuild` (Cannon Rush, Proxy, All-in, DT
  Rush, Reaper, …), opponent-strategy defends (cheese / proxy /
  all-in / rush), unit-built objectives (Mothership, Battlecruiser,
  Brood Lord, 20+ Marines, etc.) and "beat-the-X" mirrors. Race-
  specific candidates are gated on races the user has actually
  played in the last 30 days so cells stay winnable. Cards persisted
  under the previous schema auto-regenerate on load instead of
  waiting for the Monday rollover.

### Fixed

- **Arcade · Bingo: Ladder Edition**: cells were not ticking for
  satisfied objectives in production. Root cause was a pair of
  field-name mismatches in the resolver: predicates read
  `g.duration` / `g.macro_score`, but the raw Mongo rows use the
  canonical `durationSec` / `macroScore` (only the client-side
  `normaliseGame` lifts them to the legacy aliases). The resolver
  now reads both shapes, and `macro_above` is inclusive at the
  threshold (`>=`, not `>`), so a macro score of exactly 70 ticks
  the "Hit macro score 70+" cell.
- **Analyzer dashboard**: "Games today" no longer flips to 0 once UTC
  rolls past midnight in zones west of UTC. The card scopes its
  `/v1/timeseries` request to today's local-tz window via `since=`, so
  the server's day-bucket cap can't widen the response to weekly
  buckets that never match `todayKeyIn(tz)` on the client.
- **Win rate by game length**: bucket-summary cards no longer break the
  bucket label at the en-dash (e.g. `0–3m` wrapping to two lines with
  the win-rate percentage floating beside the first half). The header
  spans are now `whitespace-nowrap` with `flex-wrap`, and the 8-column
  dense layout is gated on `2xl` (≥1536px) instead of `xl`, so each
  card has comfortable room on standard desktop widths.
- **Stats ticker**: the all-time facts (peak MMR, biggest scalp,
  longest win streak, first tracked game) now date-stamp with the
  year — "PEAK MMR: 5,842 on NA (Dec 29, 2024)" instead of a bare
  "(Dec 29)" that left viewers (and the streamer) guessing which
  year a record from a previous year was set in.
- **Historical dates carry their year everywhere**: the analyzer's
  time charts (matchup/mix over time, map trends, H2H match-by-match
  timeline, MMR progression by build) previously added `'YY` to axis
  ticks only when the data spanned multiple years, so a window that
  sat entirely in a past year showed bare "Dec 29"-style labels; the
  year now also appears whenever the plotted data ends in a year
  other than the current one. The H2H custom-range pill formats both
  endpoints with their year for the same reason.
- **Supporter wall / stats ticker**: the streamer no longer ranks on
  their own engagement boards. The broadcaster chats in their own
  channel and earned loyalty XP like any viewer, so an active
  streamer could headline their own "TOP SUPPORTER" ticker segment
  and supporter wall. The engagement service now resolves the
  configured channel/username per platform and excludes those
  identities from the wall and the oracle leaderboard (filtered at
  read time, so existing walls fix themselves immediately; `!rank`
  still answers the streamer's own stats).

### 2026 year in review

- Drop your StarCraft II replay folder at `/wrapped` to see a 2026 ladder recap and make a share card. The browser reads the files locally. The share card contains aggregate results and a link to the tool.

### Browser-first home page

- Start with browser replay analysis when it is publicly available, or download the Windows Agent. Public marketing pages skip live activity requests for signed-out visitors.

### Local replay selection and playback

- Browser replay analysis scans the selected files first, then analyzes up to 25 recent one-on-one games for the chosen player. Select Watch to open a local replay player.

### Replay report card links

- Copy a link to the aggregate rows you choose in your browser replay report. The recipient's browser redraws the card without receiving your replays, player names or account IDs.

### Replay report comparisons

- Compare a shared replay report with your own card link and share both selected game records side by side. Report and comparison links have separate social previews.

### Fingerprint and session images

- Share an image of your skill fingerprint or session report. Each image uses aggregate results from your own replay sample.

### Season recap image

- Long account labels and four-digit MMR changes fit beside the story on exported recap cards.

### Practice Links

- Owner-curated Practice Links support a synchronized video, a spoken drill, and local one-replay grading on desktop Chromium. The first links require a verified build and video pairing.

### Agent release notes

- Browse desktop app release notes by version on the changelog and subscribe to a dedicated Agent RSS feed.

### Chat command links

- Opt in to a published guide link for `!build`, or enable `!sc2tools` and add the site link. Preview the saved reply from Chat & alerts.

### Live overlay credit

- Change the credit for connected All-in-one sources and full-screen scenes from Overlay settings. A Browser Source URL with `credit=0` always hides the credit.

### Private ladder milestones

- Turn on **Milestones** in notification settings to receive private bell
  updates for newly synced ladder games, including recorded MMR marks, win
  streaks and marathon wins.

### Ladder balance tooling

- Preview normalized ladder counts offline with sample sizes and Wilson intervals
  for separate same-tier and cross-tier matchups.

### SC2 Daily

- Call the trade in five StarCraft II fights at /arcade. Play a seven-day
  practice set, keep a streak on this device and share a spoiler-free score.

### Match Rooms

- Create a StarCraft II best-of room, share player and watch links, run a timed map veto and copy the series score.

- After you make the last map veto, the keyboard and screen-reader focus
  always moves to the series score. On a slow device it could get lost.

- When the other player or the turn timer makes the last map veto, a focus on
  the map veto moves to the series score too. A focus anywhere else stays
  where it is, and the page does not scroll. If a veto is refused, its map
  button keeps the focus.

### Analytics page titles

- Google Analytics uses fixed page labels so browser titles with player names,
  build names or record identifiers stay on the site.

### Analytics consent across tabs

- Changing analytics consent updates other open SC2 Tools tabs, including the
  status page, without a reload.

### Opponent filter links

- New opponent list links keep filter text outside the query keys Google
  Analytics Site search reads. Older opponent links still open their saved filter.

### Local replay career

- See your ladder record from selected replay files at `/career`, including recorded play time, races and maps by year, expansion eras, and gaps between replays. Unchanged headers are reused in the browser when you select the folder again.

### Local replay pace

- Game detail in `/try` can compare opening workers and resources with an approved 5,300-MMR reference for the same matchup and patch era. If that reference is unavailable, the report says so.

### Homepage discovery

- Find SC2 Daily, Match Rooms, Wrapped and release notes from the top of the homepage.

### Local Commander ID

- Instant Analysis describes playstyle from your own ranked replay selection. Share a completed Commander ID as an optional label on your local report card.

### Milestone share cards

- Share a ladder milestone from Notifications as an image of its headline. Replay links and notification details stay private.

### Overlay scene QR credit

- Add a sc2tools.com QR code to the credit on Starting Soon and BRB from Settings → Overlay → Full-screen scenes. The option starts off and existing Browser Source URLs keep working.

### Live chat command replies

- Send a saved command reply as yourself from Chat command settings. Open live replies, then choose **Answer as me** on a Twitch, Kick or YouTube command. The reply uses your connected chat-send grant and targets the source chat.

### Delayed stream viewer page

- Share completed games from one Browser Source's Dock session from **Settings → Profile → Stream viewer page**. Sharing starts off. Choose a delay of 5–60 minutes, and viewers can see recent wins, losses, opponent races and known ladder maps.

### Browser notification choices

- Choose which private notifications can alert your phone or browser, including individual ladder milestones. New choices start off, and device alerts open the private inbox.

### Discord post privacy

- Discord embeds keep opponent names, ratings and replay identifiers private. Your own MMR starts off and needs a separate choice for each channel.
- Opt in to ladder milestones from the inbox, or manually post an active public battle report link with a short description.

### Discord build guides

- The Discord `/build` command shows published ladder openers for a chosen
  matchup in a private reply. The public help page explains how to add the
  command once the application is available.

### SC2 Daily crowd split

- After completing a recorded Daily, choose to send your five calls anonymously
  and see the crowd split once there are 20 votes. Share a link to any fight
  that opens before the result.

### Replay scoring in Match Rooms

- Choose a replay to report a game from your device. If the other seat reports
  the same replay result, the room marks it confirmed by both players. Keep
  scoring manually when needed, and undo the last score as host or by agreement.

### Match Rooms in OBS

- Copy a Browser Source link from a Match Room to show the map veto and
  series score with neutral seat labels. The overlay credit is optional.

### Ladder balance

- Compare the three non-mirror matchups by league tier on the free Balance
  page. Each same-tier win rate includes a game count, an uncertainty interval
  and the snapshot date. The page credits SC2Pulse and lists cross-tier
  results separately.
- Build a shareable balance claim with a receipt pinned to its source snapshot.
  Browse matchup and league pages, or compare your own record with the ladder
  in Whine Permit. Open Balance Court from a ranked loss in Instant Analysis
  for a replay verdict. The typed record and replay are processed in your browser.

### Stream tags and category

- Two optional switches next to the automatic stream title set Twitch and Kick
  channel tags at the start of each game (matchup, race and league, plus
  `ViewerGames` in a custom game when the live feed reports its map, and
  `Tournament` during a Series), and move
  the category to StarCraft II when a game starts under another one. Both start
  off, keep the tags you set by hand, never send a tag that breaks a platform
  rule, and cannot hold up the title update. Agent 0.26.0.

### Game chapters

- Ending a stream can write one chapter per game into your YouTube archive's
  description ("0:42:10 Game 4 · PvZ win vs 5.1k"), inside a marked block that a
  second run replaces without touching your own text. The switch is in the
  Stream Dock's Clips panel and starts off; nothing is written when YouTube's
  chapter rules (start at 0:00, three or more, ten seconds apart) cannot be met,
  and the Dock says why. The same chapters can be copied as text for Twitch and
  Kick descriptions. A new optional agent setting adds a chapter marker to the
  local OBS recording at each game start (OBS 30.2 or newer, Hybrid MP4).
  Server owners switch the YouTube write on with `YOUTUBE_CHAPTERS_ENABLED=true`
  (off by default); each video it touches leaves a small receipt. Chapters only
  cover games that started while that video was running. Agent 0.26.0. See ADR
  0105.

### Stream Guardian

- While OBS is live, the desktop app can warn you off-stream about four
  mistakes that ruin a stream: a microphone muted for two minutes, frames
  dropping or the stream reconnecting, a game started with OBS neither streaming
  nor recording, and a break scene left on long after your last game. Each has
  its own switch on the Streams page, all off by default, and you choose which
  OBS input is your microphone. A warning is a silent tray notice and a red
  banner in the Stream Dock, once per incident and cleared when the cause
  clears; it never appears on your stream and never plays a sound. OBS is read
  every few seconds while you are live, and only now and then while you are not. Agent 0.26.0. See ADR 0106.

### Randomizer on your own screen

- The desktop loading card shows a Randomizer pick's draw as a still, under the
  pick and in the Locked in bar: the build's first steps, then its opening
  Gateway unit, or both units of a 2 Gate build. It repeats the OBS widget's
  draw for that game, so the stream and your screen always agree, and it has no
  animation, sound or timer of its own. Catalog builds store no steps, so they
  show their name and units only. Agent 0.26.0. See ADR 0107.
- Lighter while you play: the end card's "Checking your replay" bar no longer
  animates (it repainted the card about 180 times a second), the agent stops
  asking Windows which window has focus while no overlay panel is open, the
  Companion's Randomizer page no longer redraws an unchanged pool every 3
  seconds, and the widget's opening-unit reveal stops re-rendering once both
  Gateways lock.

### Live streams

- A public page at `/live` lists every StarCraft II stream that is live now on Twitch
  and Kick, with title, channel, language and viewers. Filter by platform and
  language, and order by viewers or put small channels first. Cards open the
  channel on its own site, with no embedded players. The server keeps one copy
  for about a minute, so your browser never contacts a platform. See ADR 0108.

### Randomizer for every race

- Settings → Randomizer reads race, then matchup, then two switches: **Draw a
  build order** and **Draw opening units**. Either works alone; with both off a
  matchup draws nothing. Settings saved before keep their meaning.
- Terran and Zerg draw opening units the way Protoss draws Gateway units: one,
  or two for a two-building opener such as Reaper Hellion. Each matchup has its
  own units, the ones its pre-made builds are named for (TvZ offers Hellion and
  Widow Mine, ZvT the Queen), and each build keeps its own count and odds.
- With only the unit draw on, the OBS widget reveals the units alone, the
  desktop loading card shows them, and they hold for whatever build is played.
  The native randomizer and the channel-point reroll redraw builds, so they
  need the build draw.
- A streamer who queued Random gets the draw for the race the game reports,
  once it reports it, still once per game, on the OBS widget. The desktop card
  stays hidden in Random games, so it never rolls there.
- The widget's unit reveal loads on demand, so the overlay page loads less up
  front. Agent 0.26.0. See ADR 0109.

### Raid finder

- Pick **Stream ending** in the Stream Dock and a **Raid a channel** panel lists the live
  StarCraft II channels: small channels first, then channels you raided or that raided
  you, then the rest, never your own. **Start raid** and **Cancel raid** each ask first and
  show Twitch's answer in place; a raid Twitch accepted is reported as queued, not done.
  The Dock keeps a history of raids sent and received.
- Raids use their own Twitch permission (**Connect raids** in Settings, Chat & alerts) and
  start off, and the server owner turns them on separately. Without the permission the list
  still shows, with links. Kick has no raid call, so its channels are links only. See ADR 0110.

### Landing page: what's new

- A What's new section sits directly above Humdingers on the home page. It
  groups the latest additions (Randomizer, Stream tools, Live), each with a
  short benefit, a picture of the real interface and a link to its guide. Cards
  for the desktop app say Desktop app 0.26.0, and the Live streams page and
  YouTube game chapters are marked coming soon until they are switched on.

### Ladder VODs

- A public Ladder VODs page at `/ladder-vods` finds recent ladder games with a
  Twitch VOD by matchup, rating, game length and map, and opens the VOD at the
  start of the game. Results show the streamer's channel, both races, a rating
  rounded to 100, the map, the length and the age, and never name the other
  player. The finder ships closed: until `SC2TOOLS_LADDER_VODS_ENABLED` is set
  the page says it is not available yet and nothing calls SC2Pulse. Searches
  are cached for five minutes and leave at most once a second. See ADR 0111.

### Pros on Ladder

- A public Pros on Ladder page at `/pros-on-ladder` lists the Grandmasters who
  played a ladder game in the last hour by race, league and rating rounded to
  100. A second setting adds the known pros, named, with their last games and a
  link when they are live. The board ships closed: until
  `SC2TOOLS_PROS_ON_LADDER_ENABLED` is set the page says it is not available
  yet and nothing calls SC2Pulse, and names stay off until
  `SC2TOOLS_PROS_ON_LADDER_NAMES` is set. One timer refreshes it every five
  minutes; visitors never reach SC2Pulse. The ladder VOD finder and the board
  now share one paced SC2Pulse client. See ADR 0112.

### Clips without Twitch

- An optional **Save an OBS replay-buffer clip** switch on the desktop app's
  Streams page, under a new **After each game** heading, saves OBS's replay
  buffer when a game ends and its result is known. The clip moves into a
  `Highlights` folder inside the folder OBS saved it in, named from the game once its replay
  syncs, and appears as a **Clip** entry in the Stream Dock's Clips panel. It
  is for Kick, YouTube and offline recording, which have no clip call. The
  switch starts off, the buffer must already be running in OBS (a stopped one
  shows a hint and is never started for you), and no video leaves the PC.
  Agent 0.26.1. See ADR 0114.

## [agent-v0.5.13] - 2026-05-09

Released as `agent-v0.5.13` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.5.13.exe`.


### Why the version jumps from 0.5.10 to 0.5.13

`agent-v0.5.11` and `agent-v0.5.12` were tagged but the corresponding
``__version__`` bump in ``apps/agent/sc2tools_agent/__init__.py``
never landed on ``main``. The installer filename derives from the tag
(workflow's "Resolve version" step) so the artifacts published as
0.5.11 / 0.5.12 had the right names — but the binaries inside still
reported themselves as 0.5.10 in heartbeats, crash reports, and the
updater's "what version am I on" check, putting users in a soft
update loop. v0.5.13 is the first release in this stream where the
on-disk ``__version__`` matches the tag, so the agent and the cloud
finally agree on the running version.

### Fixed (web + agent) — Active Army chart no longer renders a phantom
late-game opponent spike (PR #157, originally targeted at v0.5.11)

A streamer's Jagannatha LE PvZ replay (10/22/2020) showed the
opponent army line stay near zero for ~13 minutes and then jump
**vertically to ~9 200** in seconds — a number that didn't reflect
actual gameplay. Worker counts and the Unit & Building Roster also
disagreed with the chart's tooltip at the same hovered tick.

The chart's army value was being reconstructed in the SPA via a
fragile cascade (``unit_timeline`` → build-order cumulative +
timeline-derived deaths → ``(food_used - food_workers) * 50``
heuristic). When ``unit_timeline.opp`` was empty for late-game
samples the path fell through to the build-order cumulative count
WITHOUT applying any deaths, yielding the *total ever built* on the
opp side as the army number for that one sample.

Now:

  1. The agent emits ``army_value`` per ``PlayerStatsEvent`` row in
     ``stats_events`` / ``opp_stats_events`` (sc2reader's
     ``minerals_used_active_forces + vespene_used_active_forces``,
     the same number the in-game Army graph and sc2replaystats's
     Army Value chart use), with a ``*_used_current_army`` legacy
     fallback for older sc2reader builds.
  2. The SPA chart binds the army line to ``army_value`` directly.
     The build-order and food-supply paths that used to produce the
     spike are now hard-clamped to ``ARMY_FALLBACK_CAP`` (9 000) so
     neither can synthesise a vertical line.
  3. Tooltip and roster share a single ``SeriesPoint`` per hovered
     tick so they cannot disagree on army value, worker count, or
     alive composition.

### Fixed (extractor) — WarpGate warp-ins no longer dropped from the
roster (PR #159, originally targeted at v0.5.12)

A streamer's PvZ replay (Tourmaline LE, 2026-05-08) had 41 Adepts
warped in via WarpGate — every one was missing from the SPA's
"Unit & Building Roster" because ``extract_macro_events`` populated
``unit_lifetimes`` only on ``UnitBornEvent``. WarpGate-warped units
(Adept, Stalker, Sentry, Zealot, Templar) emit ``UnitInitEvent``
(warp-in start) + ``UnitDoneEvent`` (warp-in complete) and NEVER
fire ``UnitBornEvent``. The extractor now accepts EITHER event as
the canonical "alive" tick, deduped by uid so the rare case where
sc2reader fires both can't double-count.

Same PR fixed ``_clean_building_name`` corrupting ``"Zergling"`` to
``"ling"`` (the helper used a global ``raw_name.replace("Zerg", "")``;
"Zergling" literally starts with the substring "Zerg" so the prefix
was eaten mid-name). The corrupted name fell out of every downstream
lookup so opp's roster showed ``"li"``-fallback chips with zero
mineral contribution for every Zergling. The prefix-strip now
requires a CamelCase boundary — ``"Zergling"`` and ``"SprayZerg"``
preserved, legacy ``"ZergHatchery"`` still folds to ``"Hatchery"``.

### Fixed (extractor) — Overlords + Overseer + ability-cast cleanup
(PR #160)

Audit pass over 3 additional reference replays (PvT × 2, ZvP)
surfaced four more unit-tracking edge cases on top of the warp-in
work:

  1. **Overlords now count.** sc2reader's ``army_value`` includes
     Overlord supply cost, and so does sc2replaystats's Army Value
     chart. Pre-fix, ``Overlord`` was in ``SKIP_UNITS`` so the
     roster's Σ(unit_cost × count) drifted ~100/Overlord below the
     chart's army number for every Zerg game (~1 400 mineral+gas
     gap on the ZvP audit replay). Removing the skip makes the
     chart and the derived roster sum agree.
  2. **Overseer (and any morph-from-supply unit) now appears.**
     With Overlord tracked, the existing UnitTypeChange rename path
     handles Overlord → OverlordCocoon → Overseer automatically.
     A defence-in-depth ``elif`` was added that creates a fresh
     ``unit_lifetimes`` entry on a UnitTypeChange when the uid was
     never tracked AND the new name is army-relevant.
  3. **Ability/projectile names skipped.** Reaper KD8Charge,
     Sentry ForceField, Oracle StasisTrap, and Disruptor Phased
     Nova all fire ``UnitBornEvent`` with a player pid but have no
     meaningful cost-catalog entry. Added all four to ``SKIP_UNITS``.
  4. **Building stance forms can't leak through morph creation.**
     The ZvP audit caught ``SporeCrawlerUprooted`` showing up as a
     "unit" chip. The new morph-creation handler in the
     UnitTypeChange branch is now gated against ``lifetimes`` /
     ``opp_lifetimes`` membership AND against the ``Uprooted`` /
     ``Flying`` / ``Lowered`` suffix family.

### Re-import note

Previously-uploaded replays will keep using the on-disk
``unit_timeline`` until they're re-extracted. Re-import (or click
Recompute on the Macro Breakdown panel) for the full fix:

  - chart's army number switches from the derived cascade to
    sc2reader's authoritative ``army_value``;
  - roster picks up Adepts / other warp-in units;
  - opp Zerglings / Overseers / Overlords show with correct chips
    and cost contributions.

The SPA's clamped derived path means even on legacy uploads the
chart will not produce a 9 200-style vertical spike — the number
just stays an approximation.

Tag this commit as ``agent-v0.5.13`` after merge to trigger
``.github/workflows/agent-installer.yml`` and produce
``SC2ToolsAgent-Setup-0.5.13.exe``.

## [agent-v0.5.7] - 2026-05-08

Released as `agent-v0.5.7` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.5.7.exe`.

### Added (agent) — date-range sync filter (Settings → "Sync date range")

Mirrors the website's filter bar (`apps/web/lib/datePresets.ts`) so
the agent only uploads replays played within a chosen window. Vital
for new installs on PCs with thousands of historical replays — a
streamer scoping the filter to "Current season" no longer grinds
through years of old games to hydrate today's stats.

Modes:

  * `All time` (default; matches v0.5.6 behaviour)
  * `Current season` — auto-anchored to the in-progress ladder
    season using the same approximation the web app uses
  * `Season N` — last six seasons exposed as quick picks
  * `Custom date range` — explicit since/until pickers

Two-stage gating in the watcher:

  1. **mtime pre-check** during the sweep walk. Files whose
     filesystem mtime is well outside the window are skipped
     without parsing — saves ~200ms per file × 12k replays during
     a backfill. A 7-day slack window absorbs OneDrive sync
     timestamps and the case where a user copies a backup of old
     replays into the watched folder (mtime gets the copy time).
  2. **Post-parse date check** against the authoritative
     `cloud_game.date_iso`. Catches the false positives mtime let
     through. Replays outside the window are recorded as
     `"filtered"` in `state.uploaded` so the next sweep skips them
     without re-parsing.

Changing the filter triggers a sweep + drops every `"filtered"`
entry from state so the previously-hidden replays get a fresh shot.
`"skipped"` (parse failure / AI / corrupt), `"rejected"` (server
schema rejection) and successful upload timestamps are NOT touched.

Tag this commit as `agent-v0.5.7` after merge to trigger
`.github/workflows/agent-installer.yml` and produce
`SC2ToolsAgent-Setup-0.5.7.exe`.

## [agent-v0.5.6] - 2026-05-07

Released as `agent-v0.5.6` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.5.6.exe`.

### Added (agent + api) — sticky "last known MMR" anchored on the user profile

The cloud session widget now has a fourth fallback tier that survives
even a games-collection wipe. The agent pings
`POST /v1/me/last-mmr` on every successful upload that carries a
fresh streamer MMR; the cloud stores it on the user profile as
`lastKnownMmr` / `lastKnownMmrAt` / `lastKnownMmrRegion`, and
`GamesService.todaySession` reads it as a tier between `games_anytime`
and the SC2Pulse network calls. The new tier is cheaper than
SC2Pulse (one user-row read, no HTTP) and covers the case where the
streamer's whole game history pre-dates the v0.5.6 MMR-extraction
fix — they see a real number on the overlay immediately on the next
ranked replay parse, without waiting for a re-sync to backfill
`myMmr` across every old row.

The push is gate-kept on the GAME date so a backfill of older
replays can't reset the sticky MMR to a season-old rating; the
server further dedupes same-value writes to keep the Mongo write
rate flat during a 12k-replay re-sync. The route is narrow on
purpose — it accepts only `mmr` / `capturedAt` / `region`, never
the user-editable profile fields — so the agent can't accidentally
clobber what the streamer typed into Settings → Profile.

### Fixed (agent + api) — session-widget MMR really populates this time

The v0.5.5 patch claimed to fix the streamer's own MMR by preferring
`me.scaled_rating` over `me.mmr`, but `me` in `replay_pipeline.py` is a
`PlayerInfo` dataclass that surfaces only `mmr` (already prefers
`scaled_rating` then `mmr` from the raw sc2reader player via
`_get_player_mmr`). The added `getattr(me, "scaled_rating", None)` call
always returned `None` and the codepath fell through to the original
`me.mmr` — i.e. v0.5.5 was a behavioural no-op. Streamers kept seeing
`NA — MMR` on the overlay (per a user-reported screenshot at
`v0.5.5`, 18 lifetime games, 3 ranked today).

This release fixes the actual problem in three places:

- `apps/agent/sc2tools_agent/replay_pipeline.py` introduces
  `_resolve_my_mmr(ctx, me)`, a layered fallback that first reads the
  PlayerInfo wrapper, then falls back to walking `ctx.raw.players` and
  reading `scaled_rating` / `mmr` directly off the matching raw
  sc2reader player. This rescues the case where the analyzer silently
  fell back from `load_level=4` to 3 on a problematic replay and left
  `scaled_rating` unset on the wrapper. One INFO log line per parse
  (`my_mmr_resolved` / `my_mmr_unresolved`) documents which source
  supplied the value so a streamer can grep their agent log to see
  exactly why the overlay says `—`.

- `apps/api/src/services/pulseMmr.js` makes `_resolveCharacterIdFromToon`
  walk a list of `term=` candidates instead of giving up after the
  first miss. The bare toon handle (which SC2Pulse's `TOON_HANDLE`
  term type matches directly) is tried first, then the `starcraft2.com`
  profile URL (the current canonical Blizzard host), then the legacy
  `starcraft2.blizzard.com` URL. The response parser now also accepts
  `members[*].character`, `member.character`, and `character` shapes
  for the canonical id (older Pulse responses occasionally omit `id`
  and only ship `battlenetId`; that still keys the team scan fine).

- `apps/api/src/services/games.js` `todaySession` tags every resolution
  with a structured `mmrSource` (`games_today` / `games_window` /
  `games_anytime` / `pulse_pulseid` / `pulse_toon` / `unresolved`) and
  emits a single pino INFO line per resolve. An operator triaging a
  stuck overlay can now grep `session_mmr_resolved` to see which tier
  fired (or that nothing did).

Net effect: streamers who never set their Pulse ID in Settings get
their MMR back via the more permissive SC2Pulse `term=` fallback, AND
new replay uploads carry the streamer's `myMmr` correctly so the
cheaper games-row path fires first on the next session. Existing rows
stay `myMmr`-less until a re-sync (or a future backfill) — but the
SC2Pulse-by-toon fallback covers them in the meantime.

Tag this commit as `agent-v0.5.6` after merge to trigger
`.github/workflows/agent-installer.yml` and produce
`SC2ToolsAgent-Setup-0.5.6.exe`.

## [agent-v0.5.5] - 2026-05-07

Released as `agent-v0.5.5` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.5.5.exe`.

### Fixed (agent) — streamer's own MMR now extracted from `scaled_rating`

A streamer running a 13k-replay resync reported `NA — MMR` on the
session widget despite agent v0.5.4 and a healthy backlog of ranked 1v1
games landing in the cloud DB. Opponent MMR rendered everywhere
correctly; only the streamer's own MMR was missing. Root cause was an
asymmetry in `replay_pipeline.py`: the opponent extractor walked both
`mmr` and `scaled_rating` on each `Player` (preferring the latter), but
the local-player extractor read only `me.mmr`. Blizzard populates the
profile/init-data block (where `mmr` lives) inconsistently for the
recorder of the replay — it's frequently `None` for the local player
even on ranked ladder games — while the tracker-events stream (where
`scaled_rating` lives) carries every player's displayed MMR
symmetrically. The result: every uploaded game shipped `myMmr=null`,
both Tier-1 (today's games) and Tier-2 (any historical game with
`myMmr`) fallbacks in the session resolver returned empty, and the
overlay sat on `— MMR` forever for any streamer who hadn't manually
pasted a Pulse ID into Settings → Profile.

Fix is symmetric with the opponent path: prefer `scaled_rating`, fall
back to `mmr` only if absent. New replays carry the streamer's MMR on
upload, and the session widget populates from Tier-1 immediately on
the first ranked game ingested after the agent upgrade. Existing rows
in the DB stay `myMmr`-less until a re-upload (or a future backfill).

## [agent-v0.5.4] - 2026-05-07

Released as `agent-v0.5.4` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.5.4.exe`.

### Fixed (agent) — macro breakdown now ships even when the score engine fails

A streamer reported the macro card going blank ("Macro breakdown not
available") for a game that had clearly uploaded successfully. Root
cause: any exception inside `analytics.macro_score.compute_macro_score`
— a new race-specific leak rule, a divide-by-zero on a 30 s sub-game,
an edge case the engine hasn't seen yet — bailed `_compute_macro_breakdown`
entirely and returned `(None, None)`. The chart half of the breakdown
only needs `stats_events` + `unit_timeline`, both of which had already
been extracted successfully at that point, but the all-or-nothing
fail-soft sent zero data over the wire and the SPA had nothing to
render.

The fail-soft now degrades gracefully. When the score engine raises,
the agent logs `compute_macro_score_failed` at WARNING and ships a
partial payload: `raw={}`, `all_leaks=[]`, `top_3_leaks=[]`, but a
fully-populated `stats_events`, `opp_stats_events`, `unit_timeline`,
and `player_stats`. The Active Army & Workers chart and the unit
roster render unchanged; the headline score shows "—" rather than
nothing-at-all. Locks the SPA's render-blocking dependency on the
score-engine output.

### Fixed (web) — Active Army chart no longer dives to zero on sparse unit_timeline samples

A streamer's chart showed "you army" basically flat at 0 for the first
10 minutes of a 17-minute game, then a single spike at the end — even
though the in-game graph showed steady army value throughout. The unit
roster below the chart was death-aware and correct, so the divergence
came from the chart's series builder.

Two bugs in `compositionAt.ts` produced the dive:

1. ``derivedDeathsFromTimeline`` treated an empty per-side map at a
   sample tick as "every alive unit died this tick" and generated
   `cumulative-built` spurious deaths. When `unit_timeline` had legit
   data gaps (one sparse sample mid-game), the chart's death
   subtraction nuked the build-order cumulative count down to zero.
2. ``deriveUnitComposition`` short-circuited on a populated-but-empty
   timeline entry as if the player legitimately had no alive units —
   it preferred the timeline's "0 alive" reading even when the
   build-order cumulative said the player had clearly built units.

The fix makes both functions defensive against extractor gaps: a
populated→empty transition where *both* sides go empty in the same
step is treated as a data gap, not a wipe (real wipes leave the
opposing side's army intact). Genuine total wipes (one side empty,
opponent's army still on the field) still register as deaths.

### Fixed (agent + cloud) — overlay session widget MMR now resolves automatically via SC2Pulse

A streamer whose session-widget panel kept showing the bottom row as
``EU —`` (or ``NA —``) instead of their current ladder MMR fell into
a coverage gap between the existing fallback tiers:

1. ``games[].myMmr`` is the fastest path but `sc2reader` only fills it
   for ranked replays where the engine surfaces ``scaled_rating``.
   Streamers whose recent replays were uploaded before the v0.4.x MMR
   extraction landed had every cloud row missing the field.
2. Tier-3 (SC2Pulse) was added in v0.4.x but only fires when the user
   has typed a **numeric** SC2Pulse character id into Settings →
   Profile → Pulse ID. The hint ("Auto-detected by the agent on the
   first sync") is aspirational — the agent reads the field but never
   writes it. New users see "EU —" indefinitely.

The fix forwards the streamer's own raw `toon_handle` (e.g.
``"2-S2-1-267727"``) on each game upload — the agent already has it
from the parsed replay's ``me.handle``. The cloud's `todaySession`
aggregator tracks the most recent value across the 14-day window and,
when neither stored MMR nor the profile's `pulseId` resolved, calls a
new `PulseMmrService.getCurrentMmrByToon` that:

- Decodes the toon handle into the legacy battle.net profile URL
  (`https://starcraft2.blizzard.com/profile/<region>/<realm>/<id>`).
- Hits SC2Pulse's `/character/search?term=<url>` to map it to the
  canonical numeric character id.
- Forwards that id to the existing `getCurrentMmr` so the per-region
  team scan, 5-minute cache, and stale-while-error semantics all
  apply unchanged.

The toon→characterId mapping is cached process-wide so repeat session
ticks pay only the team scan, not another search round-trip. The
`getCurrentMmr` entry point also now accepts toon handles directly,
which rescues users who pasted their raw handle into Pulse ID instead
of the numeric id.

`gameRecord.js` validation accepts the new optional `myToonHandle`
field. Pre-cutover replays that lack the parser attribute still upload
fine — the field is optional both on the agent dataclass and the
cloud schema.

Tests: 5 new pulseMmr.test.js cases (toon-handle fallback, character
search response shapes, cache, garbage rejection), 4 new
overlaySession.test.js cases (toon-handle Tier-3 fires when pulseId is
unset, when pulseId fails to resolve, short-circuits when myMmr is
present, survives a thrown error), 2 new test_replay_pipeline.py cases
(payload includes/omits myToonHandle). All 390 API tests + 27 agent
replay-pipeline tests pass.

### Fixed (agent v0.5.3 + cloud) — Map Intel "Request resync" actually backfills heatmaps now

The Map Intel heatmap viewer's "Request resync" button on the website
appeared to do nothing for users with substantial replay history — they
saw "no spatial extracts on this map yet" indefinitely no matter how
many times they clicked it, even with the desktop agent online. The
modal showed counts like "239 games · 179W · 60L" with an empty
heatmap underneath; toggling between My proxies / Opp. proxies /
Battles / Death zones / Buildings layers showed the same empty state
on every layer.

Root cause: the cloud's resync flow was wired exclusively through the
``macro:recompute_request`` socket event. That event carries a list of
gameIds, and the agent translates each into a local replay path via
``state.path_by_game_id`` — a reverse index added in agent v0.4.0.
Anyone whose state file was written by an earlier agent had an empty
``path_by_game_id``, every gameId resolved to zero local files, and
the agent's ``make_recompute_handlers.on_macro`` callback silently
returned without queueing anything for re-upload. Meanwhile the web
UI cheerfully reported "Resync requested. If your desktop agent is
online, heatmap data will refresh shortly." — a message that was
simply never going to come true for those users.

The wiring fix is a dedicated ``resync:request`` socket event:

- The cloud now emits ``resync:request`` (in addition to
  ``macro:recompute_request``) whenever ``/v1/macro/backfill/start``
  is called with ``force: true``. A free-form ``reason`` string rides
  along for diagnostics. Targeted recomputes (``force`` omitted /
  false, used by per-game "Recompute now" buttons) still fire only
  the per-game event so a single missing macroBreakdown doesn't
  trigger a multi-thousand-replay walk.
- The agent's ``SocketClient`` subscribes to ``resync:request`` and
  invokes the same flow the GUI's "Re-sync" button does:
  ``state.uploaded`` is cleared, ``upload.request_full_resync()`` is
  called, and the watcher re-walks every replay folder. Each replay
  re-parses with the latest extractor — including
  ``_compute_spatial_extract`` — and re-uploads with
  ``spatial.{map_bounds, my_proxies, opp_proxies, buildings,
  battles, deaths}`` attached. SpatialService picks up the data on
  the next read and the heatmaps populate.
- ``make_recompute_handlers.on_macro`` also gained a belt-and-braces
  fallback: when a bulk request (≥ 5 gameIds) resolves to zero local
  paths, it triggers the same full-resync. This rescues any agent
  that misses the new event entirely (e.g. a fork or a stale build).

The web Map Intel viewer was polished in the same pass:

- Per-layer empty-state copy. Each of the five heatmap layers
  (proxies, opp proxies, battles, death zones, buildings) now shows
  guidance specific to what that layer measures, instead of a
  generic "play more games" line.
- Auto-revalidation after a resync: the viewer polls
  ``/v1/spatial/*`` on a 12 s cadence (capped at 12 ticks) so
  newly-uploaded extracts surface without a page reload, then stops
  the moment data lands.
- A manual ``Refresh`` button alongside ``Request resync`` for users
  who want to force a fetch.
- When spatial data is already present, the action button changes
  to ``Re-extract`` (ghost variant) so it doesn't read as redundant.
- Heatmap rendering polish: SVG ``mix-blend-mode: screen`` for
  warmer compositing on dark minimaps, opacity that scales with
  cell intensity, a vignette ring on the canvas, and stable
  per-layer gradient IDs (no more colour-hash collisions).
- Error-tone banner (red border + bg) for failed requests vs
  info-tone for success.

To apply this fix, users must update the desktop agent — auto-update
will deliver v0.5.3 within ~24 hours of release. After updating, click
"Request resync" on any Map Intel map (or the GUI's "Re-sync" button
directly) and the heatmaps will populate as the agent re-uploads each
replay. Users still on v0.5.2 or earlier won't see heatmaps populate
even after clicking "Request resync" because their agent doesn't
subscribe to the new event.

Tests: 6 new agent-side tests in ``test_socket_client.py`` lock down
the happy path, the single-gameId no-fallback policy, the bulk
fallback to full resync, the no-callable safety net, the explicit
``resync:request`` handler, and exception swallowing inside the
recompute callbacks. Two new API tests in ``perGameCompute.test.js``
verify ``force=true`` emits BOTH events with the reason field and
``force=false`` emits ONLY the per-game event.

### Fixed (agent v0.5.2) — Macro breakdown now uploads on every replay again

A regression introduced when the agent started pinning the macro
extractor to ``SC2Replay-Analyzer/`` (v0.5+ surface) caused every
recorded replay to ship without a ``macroBreakdown`` field. The SPA
fell through to the ``Macro breakdown not available for this game
yet`` empty state, so the macro card never populated for newly-uploaded
games and the dashboard's Macro column showed em-dashes.

Root cause: ``replay_pipeline._load_sc2ra_module`` honored a
``sys.modules[dotted_name]`` entry whenever one was present, intending
to support test stubs. But ``parse_replay_for_cloud`` calls
``from core.sc2_replay_parser import parse_deep`` BEFORE
``_compute_macro_breakdown``, and reveal-sc2-opponent-main's
``sc2_replay_parser`` runs ``from .event_extractor import …`` which
populates ``sys.modules['core.event_extractor']`` with reveal's older
copy. The reveal copy's signature is ``(replay, my_pid)`` — no
``opp_pid`` parameter — so the agent's three-arg call raised
``TypeError`` before any extraction ran. The exception was caught and
logged at WARNING (``extract_macro_events_my_failed: ...``), and
``_compute_macro_breakdown`` returned ``(None, None)``. Since the
warning is the only signal and the upload still succeeds without a
breakdown, the regression was invisible from the user's
side except for the empty macro card.

The fix adds ``_is_safe_cached_module`` to distinguish a deliberate
test stub (no ``__file__`` attribute) from the real reveal copy
(``__file__`` containing ``reveal-sc2-opponent-main``). The loader
now rejects reveal entries and falls through to disk load via
``importlib.util.spec_from_file_location`` against
``SC2Replay-Analyzer/``. Test stubs are still honored via the same
sys.modules path. Three regression tests lock the behavior down:
``test_load_sc2ra_module_skips_reveal_copy_pre_registered_in_sys_modules``,
``test_load_sc2ra_module_honors_test_stubs_without_file``, and
``test_load_sc2ra_module_uses_internal_cache_on_repeat_calls``.

To get the breakdown for replays uploaded under v0.5.0–v0.5.1, open
the agent app and click Resync. The agent will re-parse every replay
on disk and re-upload it, this time including the
``macroBreakdown``. Per-game ``Recompute now`` from the SPA also
works once the user is on v0.5.2.

### Added (cloud v0.5.0) — Trends tab gains four enrichment charts + Map Intel modal + start-time build-order display

The Trends tab previously answered exactly one question — "did I win
more this week than last week?" — and that's barely useful. This
release adds four new lenses on the same dataset, each backed by a
single-pipeline aggregation so the cost stays linear in the user's
own history:

- **Win-rate by matchup over time.** Small-multiples chart with one
  panel per opponent race (P / T / Z / R), 50% reference baseline,
  bucketed at the user's chosen day / week / month interval. Powered
  by ``GET /v1/timeseries/matchups``.
- **Performance by time of day.** 7×6 day-of-week × 4-hour-block
  heatmap with WR / Volume colour modes. Times are in the user's
  IANA timezone. Powered by ``GET /v1/timeseries/day-hour``.
- **Win rate by game length.** Composed bar+line chart with
  ``<8m / 8–15m / 15–25m / 25m+`` buckets and a 50% reference line,
  plus per-bucket summary tiles below. Powered by
  ``GET /v1/length-buckets``.
- **Activity calendar.** GitHub-style contribution graph; cell hue
  carries win rate, saturation carries games-played. Doubles as a
  consistency indicator. Powered by ``GET /v1/activity-calendar``.

Implementations live in
``apps/api/src/services/trendsAggregations.js`` so
``aggregations.js`` stays under the per-file size budget. The four
new chart components live under
``apps/web/components/analyzer/charts/``; the Trends tab now renders
on a 2-column grid (single column on mobile) with the matchup
small-multiples and activity calendar spanning both columns.

### Changed — Map Intel viewer renders inside a modal

Selecting a map in the Map Intel tab used to mount the heatmap
viewer inline at the bottom of the page, which on mobile pushed it
below the table out of view (looked like clicking did nothing).
The viewer now opens in the existing portal-based ``Modal`` so it
overlays the page on every breakpoint. ``MapIntelViewer`` gained an
``embedded`` prop that drops the outer Card chrome when a parent
already provides it.

### Changed — Build-order timelines display construction-START times

Players reason about openings in start-time terms ("I started Cyber
at 1:50") but sc2reader records different events at different points
in construction:

- Protoss/Terran structures (UnitInitEvent) — already at the
  construction-start moment.
- Zerg structures (UnitBornEvent on drone consumption) — already at
  start.
- Structure morphs (Lair / Hive / OrbitalCommand / WarpGate /
  GreaterSpire / PlanetaryFortress, via UnitTypeChangeEvent) —
  recorded at FINISH.
- Units (UnitBornEvent at emergence) — recorded at FINISH.
- Upgrades (UpgradeCompleteEvent) — recorded at FINISH.

The old timeline was a mix of those semantics, so a Lair would show
up "later" than the Cybernetics that actually came after it. The
v0.5 timeline applies a uniform start-time conversion at the API
response layer (``eventsToStartTime`` in
``apps/api/src/services/perGameCompute.js``) using build / morph /
research durations sourced from
``apps/api/src/services/buildDurations.js``. The same offset is
applied to the median-timings card via
``dnaTimings.firstOccurrenceSeconds``.

**Custom-build rule evaluator follows the same start-time
semantic.** The Save-as-Build button on the BuildOrderTimeline and
the BuildEditorModal both author rules off the start-time view the
user sees on screen. To keep "what you see is what fires", the
cloud rule evaluator now matches against start-time events too —
``eventsToStartTime`` is applied inside
``customBuilds.tagSingleGame`` and inside
``perGame.listForRulePreview``, the two event sources every rule-
evaluator code path reads from (post-write classification, the
``/v1/custom-builds/preview-matches`` endpoint, the per-slug
``reclassify`` flow, and ``reclassifyAll``). New saves are coherent
with their matches end to end.

Existing user-saved custom builds were authored against the legacy
mixed-semantic timeline. Their ``time_lt`` thresholds will now match
slightly more games than before — events appear earlier under the
start-time semantic, so a "Lair before 6:00" rule that previously
required Lair-finish-by-6:00 now requires Lair-start-by-6:00 (which
allows games where Lair finished as late as ~6:57). The shift is at
most one entity's build duration; for upgrades this is up to ~100s.
Re-saving a build via the editor recalibrates it against the new
view.

**What does NOT change:** the ML training surface
(``MLService.recentEventsForUser``) and the agent's local detection
(``detectors/opponent.py``, ``detectors/user.py``) continue to
operate on recorded timestamps. ML models stay valid against their
training distribution, and ``BUILD_DEFINITIONS`` descriptions in
``SC2Replay-Analyzer/detectors/definitions.py`` still describe
agent-side detection that runs off the same recorded-time data it
always did.

### Fixed + Added (cloud v0.5.0 + agent v0.5.0) — overlay widgets are fully cloud-driven, with a Test button per widget

The hosted OBS overlay was bleeding through with most widgets blank
because the agent's ``push_overlay_live`` helper had been wired in
``api_client.py`` but never actually invoked from any pipeline path.
Streamers using only the website (no desktop agent) saw nothing for
every widget except the Session card, which had no socket data flow at
all. This release closes both gaps and adds a per-widget Test button
so streamers can validate their OBS layout without needing a real
ladder match.

- **New ``OverlayLiveService``** (``apps/api/src/services/overlayLive.js``)
  derives a complete ``LiveGamePayload`` from one freshly-ingested
  game plus the user's broader cloud history. Cloud-side derivation
  means every widget — Opponent identity, Match result, Post-game,
  MMR delta, Streak, Cheese alert, Rematch, Rival, Rank, Meta, Top
  builds, Favourite opening, Best answer, Scouting tells — renders
  off the same data the dashboard already holds. The agent no longer
  needs an overlay socket of its own; it just uploads games as
  before.
    - **Per-widget data sources.** ``buildFromGame`` reads ``streak``
      from the most-recent 20 games, ``mmrDelta`` from the previous
      game's ``myMmr``, ``rank`` (league + tier) from a Blizzard
      cutoff table indexed by MMR, ``rival`` / ``headToHead`` /
      ``favOpening`` / ``predictedStrategies`` / ``scouting`` /
      ``rematch`` from the opponents row, ``topBuilds`` and
      ``bestAnswer`` from the games collection cross-tabbed by
      matchup, and ``meta`` from opponent-strategy share for the
      matchup. Cheese probability is derived from the opponent's
      stored strategy via a small keyword set ("Pool first", "Proxy",
      "Cannon rush", "All-in", etc.) so the alert lights up without
      a separate detector pass.
- **New ``POST /v1/overlay-events/test``** route fires a synthetic
  ``overlay:live`` (and ``overlay:session`` for the session widget)
  payload at one specific widget — or all widgets at once — so the
  streamer can preview the OBS layout. Reuses the per-token rate
  limiter the agent's live route uses, so a Test mash can't flood the
  socket.
- **Settings → Overlay UI rewrite.** Each widget URL now has a Test
  button beside Copy. A "Test all" button on the active token header
  lights every enabled widget at once. Disabled widgets show a
  greyed-out Test button (it would no-op anyway). The previous
  "needs agent" / "cloud" badges are removed because every widget
  now works from cloud-derived data — the only remaining requirement
  is that games actually exist in the cloud, which the desktop
  agent provides.
- **Cloud-driven Session widget** (carries forward from the same
  PR's earlier work). The ``games`` collection picks up the new
  ``overlay:session`` socket event; the route layer recomputes
  per-overlay-socket on every successful ingest so today's W-L
  ticks live.
- **Agent now uploads ``myMmr``** alongside every game so the cloud
  derivation can compute MMR delta and rank without an external
  pulse lookup. ``CloudGame.my_mmr`` defaults to ``None`` for non-
  ranked replays where sc2reader doesn't surface it. Game schema
  now allows the field on the ingest path.
- **Coverage.** ``overlayLive.test.js`` (28 cases) locks the
  ``buildFromGame`` derivation, the sample-payload helpers, the test
  endpoint behaviour, and the post-ingest fan-out to active tokens.
  ``overlaySession.test.js`` (10 cases) and ``socketAuthOverlay.test.js``
  (7 cases) cover the session-card and overlay-handshake paths
  introduced in the same PR. All 306 API tests pass.
### Added (agent v0.5.0 + cloud v0.4.6) — sc2replaystats-style macro breakdown

- **Macro Breakdown reordered.** The Active Army & Workers chart now
  sits between the top-3 KPI cards and "Where the score went" —
  what the user looks at first instead of last. The penalty bars
  and leaks lists move down accordingly.
- **Interactive chart with hover crosshair + tooltip.** Mirrors
  sc2replaystats: a vertical line tracks the cursor, dots highlight
  each side's value at the hovered tick, and a floating tooltip
  shows army value (Σ minerals + gas across non-worker units) and
  worker count for both players. Hovered time is also lifted into a
  shared section state so the unit-composition strip below the
  chart stays in sync.
- **"Live" unit composition snapshot below the chart** — race-correct
  worker pill plus army units sorted by mineral+gas cost descending,
  rendered with the existing SC2 unit icon registry. Each side gets
  its own card with the player name, race chip, and total army
  value. Falls back to a friendly "re-sync your agent" hint on
  payloads without ``unit_timeline``.
- **Replay Player Unit Statistics table.** Player / Team / MMR /
  Units Produced / Units Killed / Structures Killed / Workers Built
  / Supply Blocked / APM / SPM. Switches to a stacked card layout
  on mobile so the long column list stays legible without
  horizontal scroll.
- **Army value uses real unit cost catalog instead of food × 8.**
  New ``apps/web/lib/sc2-units.ts`` carries the LotV mineral / gas /
  supply table for every unit and building. ``computeArmyValue``
  sums (minerals + gas) across non-worker, non-building units in
  the unit_timeline composition map — matching how
  sc2replaystats's "army value" headline is computed. Pre-v0.5
  payloads fall back to ``food_used × 8`` so the chart line shape
  stays continuous while users re-sync.
- **Agent v0.5.0 wire-payload additions:**
    - ``unit_timeline`` (downsampled to the same 30 s ticks as
      ``stats_events``) carries per-tick army composition for both
      players. Powers the chart's army-value series, the hover
      tooltip, and the unit-composition snapshot.
    - ``player_stats`` summary records the cumulative born/died
      counters the event extractor populates during its tracker
      walk (units produced / killed / lost, workers built,
      structures built / killed / lost), merged with average
      APM/SPM from the ``apm_curve``. Drives the new stats table.
- **Event extractor counters.** ``SC2Replay-Analyzer/core/event_extractor.py``
  now tracks per-player cumulative counters and a mirrored opponent
  building lifetime dict so structure-kill attribution works in
  2-player games. Uses sc2reader's ``UnitDiedEvent.killing_player_id``
  when present and falls back to "the other player got the kill"
  for replays where the engine couldn't attribute. Additive only —
  existing scoring and unit_timeline outputs unchanged.
- **Schema:** ``apps/api/src/validation/gameRecord.js`` declares the
  new ``unit_timeline`` and ``player_stats`` fields on
  ``macroBreakdown`` (both already passed through
  ``additionalProperties: true``; explicit declarations help
  validation errors and documentation).

### Fixed + Added (cloud v0.4.5) — opponent counter dedupe + admin dashboard

- **Per-opponent counters no longer double-count on re-upload.** The
  ``games`` ingest path used to call ``opponents.recordGame``
  unconditionally, which $inc-ed ``gameCount`` / ``wins`` /
  ``losses`` / ``openings.<X>`` on every call. Re-syncs (which clear
  the agent's local ``state.uploaded`` and re-walk every replay)
  would re-upload existing gameIds — the slim ``games`` row deduped
  on ``(userId, gameId)`` correctly, but the opponent counter
  silently inflated. Fix: gate ``recordGame`` on the ``created``
  flag returned by ``games.upsert``. Re-uploads now route through a
  new ``opponents.refreshMetadata`` method that $sets the
  legitimately-drifting fields (mmr, lastSeen, displayName,
  pulseCharacterId) without touching counters. Regression tests in
  ``opponentsRecount.test.js`` lock the behaviour down.
- **New ``AdminService`` + ``/v1/admin/*`` routes** for operational
  admin tasks. Every route gated by the existing
  ``SC2TOOLS_ADMIN_USER_IDS`` allowlist:
    - ``GET /admin/storage-stats`` — per-collection size, document
      counts, and totals.
    - ``GET /admin/users`` — paginated list (cursor on lastActivity)
      with game + opponent counts, optional userId search.
    - ``GET /admin/users/:userId`` — detail snapshot with totals,
      first/last activity, top-5 opponents.
    - ``POST /admin/users/:userId/rebuild-opponents`` — drop +
      re-derive that user's opponents from games (the counter-fix
      recovery tool).
    - ``POST /admin/me/rebuild-opponents`` — same op against the
      caller's own userId (the most common admin action).
    - ``POST /admin/users/:userId/wipe-games`` — admin-side GDPR
      purge; cascades through ``GdprService.wipeGames``.
    - ``GET /admin/health`` — Mongo ping latency, server uptime,
      Node version, configured ``GAME_DETAILS_STORE`` backend.
- **Admin SPA refactored from a single moderation queue to a
  multi-tab dashboard** (``apps/web/app/admin/*``):
    - Responsive shell with desktop sidebar / mobile drawer.
    - **Dashboard** — per-collection storage stats; primary view.
    - **Users** — paginated list with detail drawer, search, and
      one-click "Rebuild opponents" / "Wipe games" actions.
    - **Tools** — "Fix my counters" + targeted rebuild + targeted
      wipe-games. Inline confirmation prompts for destructive
      actions (no modal).
    - **Moderation** — existing community reports queue.
    - **Health** — auto-refreshing dependency status (Mongo ping,
      uptime, configured backend).

### Changed (cloud v0.4.4) — heavy-field cutover + pluggable storage backend

The v0.4.3 dual-write infrastructure ships its read-side cutover in
this release. Every consumer of the four heavy fields (``buildLog``,
``oppBuildLog``, ``macroBreakdown``, ``apmCurve``) now goes through
``GameDetailsService``; the inline copies on the ``games`` collection
are scheduled for removal by a migration script.

- **All readers and writers cut over.** ``perGameCompute`` (build
  order, macro breakdown, APM curve, custom-build preview cursor),
  the ``opponents`` profile loader (via batched ``findMany``), and
  the ``ml._writeTrainingNdjson`` pipeline now hydrate heavy fields
  through ``GameDetailsService`` instead of reading them inline. The
  ``writeMacroBreakdown``, ``writeApmCurve``, and
  ``writeOpponentBuildOrder`` paths persist to the detail store and
  ``$unset`` the legacy inline copies in the same update so each
  recompute incrementally trims the games doc.
- **Pluggable storage backend.** ``GameDetailsService`` no longer
  talks to MongoDB directly — it delegates to a backend implementing
  the contract in ``services/gameDetailsStore.js``:
    - ``MongoDetailsStore`` (default): in-database, queryable, no
      external dependency.
    - ``R2DetailsStore``: Cloudflare R2 / AWS S3 / Backblaze B2 via
      ``@aws-sdk/client-s3``. Stores each game's heavy blob as a
      single gzip-compressed JSON object at
      ``${prefix}/${userId}/${gameId}.json.gz``. Build logs compress
      ~6× on real payloads (~30 kB raw → ~5 kB at rest).
- **Backend selected at runtime.** Set ``GAME_DETAILS_STORE=r2`` plus
  ``R2_ENDPOINT`` / ``R2_BUCKET`` / ``R2_ACCESS_KEY_ID`` /
  ``R2_SECRET_ACCESS_KEY`` (and optional ``R2_REGION`` / ``R2_PREFIX``)
  to flip backends without a code change. Partial R2 configuration
  fails at boot with a clear error rather than silently falling back
  to Mongo.
- **Spatial extracts deliberately stay inline on ``games``.** They
  drive the heatmap aggregations in ``services/spatial.js`` which
  filter on ``spatial.*`` fields server-side; an object-storage
  backend can't serve those queries. Spatial is small (~5 kB / game)
  so the savings would have been marginal anyway.

#### Migrations (run in this order)

1. ``2026-05-07-trim-early-build-logs.js`` — drops ``earlyBuildLog`` /
   ``oppEarlyBuildLog`` from existing docs (v0.4.3 carry-over).
2. ``2026-05-07-backfill-game-details.js`` — populates the
   ``game_details`` collection from existing inline heavy fields.
3. ``2026-05-08-unset-heavy-from-games.js`` — drops the four heavy
   fields from ``games``. Refuses to run unless step 2 has populated
   the matching detail rows; pass ``--force`` to override.
4. ``2026-05-08-mongo-to-r2.js`` (optional) — copies every detail
   blob into R2 and rewrites the Mongo row to a slim
   ``storedIn: 'r2'`` stub. Run before flipping
   ``GAME_DETAILS_STORE=r2`` so back-history is reachable through the
   new backend.

#### Storage projection update

After the v0.4.4 cutover plus R2 offload, per-game cost decomposes:

| Surface | Bytes / game |
|---|---|
| ``games`` slim row | ~3 kB on disk |
| ``game_details`` Mongo metadata stub (when R2-backed) | ~120 B |
| R2 object (gzip-compressed) | ~5 kB |

For 1M games:

| Stack | Atlas storage | R2 storage | Estimated monthly |
|---|---|---|---|
| Mongo-only (v0.4.4) | ~9 GB | — | M10 / $60 |
| Mongo + R2 (this release, R2 enabled) | ~3 GB | ~5 GB | M2 + R2 / **~$10** |

### Changed (agent v0.4.3 + cloud) — storage trim, ~37% smaller per-game payload

- **`earlyBuildLog` / `oppEarlyBuildLog` removed from the wire shape.**
  Both arrays were exactly `buildLog` / `oppBuildLog` filtered to
  `time < 5:00`, costing roughly 6 kB of redundant storage per game.
  The agent stops sending them; the cloud derives them on read in
  the three services that need the early window
  (`perGameCompute.buildOrder`, `dnaTimings`, `ml._writeTrainingNdjson`)
  via the new `readEarlyBuildLog` / `readOppEarlyBuildLog` helpers.
  Pre-v0.4.3 docs are unaffected — the readers fall back to the
  stored field when present, derive from the full log when absent.
- **`stats_events` / `opp_stats_events` downsampled to 30 s buckets.**
  sc2reader fires `PlayerStatsEvent` every ~10 s, which is finer
  resolution than the SPA's `ResourcesOverTimeChart` and
  `ActiveArmyChart` ever render — chart pixels are 5–10 s wide at
  typical widths, so the 10 s grid is invisible. The agent now keeps
  only the first event in each 30 s game-time bucket before shipping
  the macroBreakdown payload, cutting each array to roughly a third
  of its original size (~12 kB / game saved). `compute_macro_score`
  still runs on the FULL stream so leak detection / SQ / penalties
  are unaffected by the wire-level downsample.
- **`game_details` collection introduced (dual-write, read cutover deferred).**
  Heavy per-game fields (`buildLog`, `oppBuildLog`, `macroBreakdown`,
  `apmCurve`, `spatial`) are mirrored into a new `game_details`
  collection keyed on the same `(userId, gameId)` tuple as `games`.
  Existing readers continue to read heavy fields from `games` — the
  read-side cutover (which lets us $unset the duplicates from `games`
  to actually reclaim ~40 kB / doc) is the next storage refactor and
  ships separately. The split sets up Option C (object-storage offload
  of the heavy fields) cleanly: once readers cut over, swapping the
  `gameDetails` backend from MongoDB to R2/S3 is a service-level
  change without touching the rest of the codebase.

#### Migrations

Two one-shot scripts ship with this release. Both are idempotent and
support `--dry-run`.

- `apps/api/src/db/migrations/2026-05-07-trim-early-build-logs.js`
  $unsets `earlyBuildLog` / `oppEarlyBuildLog` from every existing
  game document. Reclaims the ~6 kB / doc immediately (after the
  next WiredTiger compaction).
- `apps/api/src/db/migrations/2026-05-07-backfill-game-details.js`
  copies the heavy fields from existing games into the new
  `game_details` collection so the dual-write history is complete.
  Read-side cutover follow-up will then rely on this row existing
  for every game.

#### Storage projection

For 5k games (current scale): 237 MB → ~150 MB data size
(~70 MB → ~45 MB on disk).

For 30k games (the ceiling we're trending toward): ~1.5 GB → ~900 MB
data size (~430 MB → ~270 MB on disk) — comfortably inside Atlas M2
Shared (2 GB) instead of pushing past M5.

For 1M games (long-horizon target): ~9 GB on disk after the read-side
cutover lands; layering Cloudflare R2 / S3 on top of `game_details`
drops Atlas-side storage to ~1 GB and shifts ~8 GB to ~$0.12 / month
of cold object storage.

### Fixed (agent v0.4.2)

- **Replays with very long event streams no longer get rejected by
  the cloud and starve the upload queue.** Long Zerg games routinely
  produced opponent build logs of 8k–14k entries (every Zergling /
  Drone / Overlord birth becomes its own line), well past the API's
  ``maxItems: 5000`` cap on ``oppBuildLog``. The server returned a
  validator rejection (``"/oppBuildLog must NOT have more than 5000
  items"``), the upload worker treated it as a transient error and
  re-enqueued the same job every 2 s, and the bounded queue then
  filled up and silently dropped every fresh replay with
  ``upload_queue_full; dropping ...``. The agent now caps each build
  log at the schema limit (5000 for ``buildLog`` / ``oppBuildLog``,
  1000 for the ``early`` variants) before upload — chronological
  truncation, so the build-order timeline and rules engine still see
  the early/mid game window they care about. A one-line
  ``build_log_truncated ...`` is logged whenever truncation actually
  happens, so this isn't silent.
- **Schema rejections no longer loop.** The upload worker now
  distinguishes a permanent server rejection (200 OK with
  ``rejected: [...]``) from transient transport errors. Permanent
  rejections are recorded in ``state.uploaded`` as ``"rejected"`` so
  the next sweep skips the file instead of re-parsing and re-failing,
  and the worker returns to draining the queue immediately rather
  than sleeping 2 s per failure.

## [agent-v0.4.0] - 2026-05-06

Released as `agent-v0.4.0` on GitHub. Installer:
`SC2ToolsAgent-Setup-0.4.0.exe` (~305 MB).

### Added (agent v0.4.0)

- **MacroBreakdown + APM curve uploaded with each replay.** The agent
  now runs `extract_macro_events` + `compute_macro_score` on every
  parse and ships the structured breakdown (top-3 leaks, all leaks,
  per-sample stats events for both players, SQ/penalties in `raw`)
  alongside the slim game record. Same goes for the windowed APM/SPM
  curve. Without this, the SPA's macro drilldown and Activity-tab APM
  chart fell back to "Macro breakdown not available for this game yet"
  even on freshly uploaded games — the cloud doesn't store .SC2Replay
  binaries, so anything not in the agent payload is unrecoverable
  later. Upload pipeline is fail-soft: if the analyzer imports fail
  (frozen-exe DATAS missing) or `compute_macro_score` raises on a
  malformed replay, the breakdown field is omitted but the game still
  ingests.
- **Opponent build-order timeline derived from `opp_events`.** The
  parser was already extracting opponent buildings/units/upgrades for
  strategy detection (the `opp_strategy` field has worked since
  v0.3.0), but the agent never converted that event stream into the
  `[m:ss] Name` lines the cloud expects. Result: the dual-build
  timeline always rendered the opponent panel as "No opponent build
  extracted yet" even when the strategy detector had clearly walked
  the same data. `_build_log_from_events` now formats both the full
  log and the 5-minute early-game cap. Same fail-soft policy as
  macroBreakdown — empty list on failure, never blocks the upload.
- **Live recompute via Socket.io.** The agent listens for
  `macro:recompute_request` and `opp_build_order:recompute_request`
  events from the cloud and re-uploads the requested replay(s)
  on demand. Drives the SPA's per-game "Recompute now" button and
  the bulk `/macro/backfill/start` flow. Auth is the existing device
  token; the cloud joins the socket into the user's room so events
  fan out to every paired device. Connection is reconnect-on-drop;
  the agent works fine without `python-socketio` installed (degrades
  to "click Resync to apply changes" rather than blocking startup).
- **Per-replay spatial extracts for Map Intel heatmaps.** Each upload
  now includes building positions, proxy classifications (using the
  same 50-world-unit threshold as the offline `BaseStrategyDetector`),
  battle/death markers, and the map's bounding rectangle so the cloud
  can rasterise across N games per map without re-parsing replays.

### Fixed (agent v0.3.4)

- **Dashboard "Active" card showed only one folder.** When the Settings
  tab was configured with multiple `Replays/Multiplayer` directories
  (one per region or BattleTag), the dashboard's status line still read
  `Folder: <first folder only>` — giving the false impression the agent
  was ignoring the rest. `_format_status_lines` in `ui/gui.py` now
  enumerates every watched folder, pluralises the headline
  (`Watching 2 replay folders`), and the status sub-label uses
  `setWordWrap(True)` so long path lists render cleanly.
- **Auto-detect button erased the list instead of populating it.** The
  Settings tab's Auto-detect previously called `self._folder_list.clear()`
  on the assumption the runner would rediscover on next start — but
  the user couldn't see the result, and any folders the auto-scan
  missed would silently disappear. The button now actively scans
  `find_all_replays_roots()` + `all_multiplayer_dirs_anywhere()` and
  populates the list inline, preserving any user-added entries that
  the scan didn't find.
- **Auto-discovery only saw the first Documents location.** The legacy
  `find_replays_root()` returned the FIRST matching `Documents` folder
  and stopped, so a user with both regular `Documents` AND a OneDrive
  copy of the SC2 tree only had one root watched. Replaced with
  `find_all_replays_roots()` (returns every match, deduped by resolved
  path) and `all_multiplayer_dirs_anywhere()` (unions every Multiplayer
  dir across every root). Probed extra Windows locations:
  `Pictures\Documents`, `%USERPROFILE%\Documents`, and
  `%USERPROFILE%\OneDrive\Pictures\Documents`. Both the runner's
  startup discovery and the watcher's `_discover_roots` now use the
  union helper.
- **Replay-parser import error permanently skipped every replay.**
  When `parse_replay_for_cloud` failed to import
  `core.sc2_replay_parser` (frozen-exe DATAS missing, race during
  PyInstaller extract, or a broken install), it returned `None` and
  the watcher's `_handle_replay` recorded the path as `"skipped"` in
  `state.uploaded`. Even after a fix or restart that resolved the
  import, those replays would never re-enter the queue. Introduced
  `AnalyzerImportError` so the watcher can distinguish a systemic
  import failure (don't skip; throttle the log to once per minute;
  retry on next sweep / restart) from a per-replay parse failure
  (skip as before). On recovery the watcher emits
  `analyzer_recovered`. Made `_ensure_analyzer_on_path` more robust:
  it now probes `_MEIPASS`, the exe parent, the exe grandparent, and
  several `parents[n]` levels for source mode, then retries the
  import once after re-probing in case the bundle DATAS finished
  extracting between the first attempt and the retry.

### Fixed (agent v0.3.3)

- **Replay parsing in the frozen exe.** The PyInstaller bundle did not
  ship `reveal-sc2-opponent-main/core/sc2_replay_parser.py`, and even if
  it had, the runtime `sys.path` patcher used a `parents[3]` walk that
  pointed outside `_MEIPASS` once frozen. Result: every `.SC2Replay`
  the watcher saw failed to parse with a flooding `Could not import
  sc2_replay_parser` error and nothing ever uploaded. The spec now
  bundles the reveal package alongside `SC2Replay-Analyzer`, and
  `replay_pipeline._ensure_analyzer_on_path` switches to `_MEIPASS` in
  frozen mode and the repo root in source mode.
- **Open dashboard sent users to a dead domain.** The runner's
  `_dashboard_url_from_api` fallback hard-coded `https://sc2tools.app`,
  which is no longer authoritative. The marketing + dashboard origin is
  `sc2tools.com`. Updated the runner default, the console UI's pairing
  text, the GUI's API-base placeholder, and the NSIS installer's
  `URLInfoAbout` registry value.
- **Dashboard action row clipped its button labels.** Five buttons in
  one row at the window's minimum width forced Qt to shrink each
  button below its natural size, so `Re-sync from scratch` rendered
  with the trailing word past the button border. Split into two rows
  (local vs. external actions), gave each button a `Maximum, Fixed`
  size policy, and used shorter labels with explanatory tooltips so
  the layout stays readable at 820 px wide.

### Added (agent v0.3.3)

- **Multi-folder replay watching.** StarCraft II writes a separate
  `Replays/Multiplayer` directory per (region, battle.net handle)
  pair, so a player on multiple regions or alts needed more than one
  override. State now stores `replay_folders_override` as a list and
  forward-migrates the old `replay_folder_override` string. The
  Settings tab presents a real list with **Add folder…**, **Remove
  selected**, and **Auto-detect** buttons; the dashboard's "Add replay
  folder…" appends rather than replaces; the tray menu shows
  `(+N more)` when more than one folder is being watched. The watcher
  picks up new entries on its next sweep without a restart.

## [Unreleased]

### Coaching notifications

- Read booking notices in Sessions or the shared notifications inbox to clear
  the same alert. A newer cancellation remains unread until you see it. - 2026-05-04

### Added

- **Cloud SaaS foundation (Stage A + D + E + F + G slice).** New monorepo
  layout under `apps/`:

  - **`apps/api/`** — Express + MongoDB cloud API (Render-deployable via
    `apps/api/render.yaml`). Clerk JWT auth + long-lived device-token
    auth so the local agent and the web SPA share routes. Per-user
    storage of opponents, games, custom builds. HMAC-pepper hashing of
    opponent battle-tags so PII never lands in the cloud DB. Routes:
    `/v1/health`, `/v1/me`, `/v1/opponents{,/:pulseId}`,
    `/v1/games{,/:gameId}` (POST ingest), `/v1/custom-builds`,
    `/v1/device-pairings/{start,:code,claim}`, `/v1/devices`,
    `/v1/overlay-tokens`. Socket.io live `games:changed` push.
  - **`apps/web/`** — Next.js 15 (App Router) frontend, Vercel-ready.
    Clerk-hosted sign-in (Google + Discord + email/password). Real
    pages: landing, sign-in/up, `/app` analyzer (with live SyncStatus
    pill), `/devices` pairing flow, `/streaming` overlay-token mgmt,
    `/builds` library, public `/overlay/[token]` for OBS Browser
    Source. SWR-driven data fetching with per-request Clerk JWTs.
  - **`apps/agent/`** — Python single-file agent (PyInstaller-ready).
    Watches the user's SC2 Replays folder (watchdog FS events +
    periodic OneDrive sweep), parses each replay through the existing
    `SC2Replay-Analyzer` parsers (chrono fix preserved), uploads to
    `/v1/games`. Tray UI (pystray) with live status + console
    fallback. Atomic state writes for the device token + dedupe
    cursor. Pairing-code flow.

- **`docs/cloud/SETUP_CLOUD.md`** — top-to-bottom 60-90 min setup
  walkthrough covering MongoDB Atlas, Clerk (with optional custom
  Google OAuth credentials), Render, Vercel, custom domain wiring,
  agent install on the gaming PC, OBS overlay configuration, and
  troubleshooting.

### Performance

- **Opponents tab no longer freezes when new replays land.** The
  4-second `setInterval` in `analyzer.js#startWatching` was calling
  `fs.readFileSync` + `JSON.parse` on `MyOpponentHistory.json`
  (~27 MB) and `meta_database.json` (~137 MB) on the main event loop —
  blocking GET `/api/opponents` for hundreds of milliseconds every
  cycle. Replaced with a worker-thread-backed background loader
  (`stream-overlay-backend/lib/background-loader.js{,.worker.js}`)
  that:
  - Detects file changes via the same cheap mtime+size+head/tail
    signature as before.
  - Off-loads the 27 MB JSON parse to a `worker_threads` worker so
    HTTP requests stream through unimpeded.
  - Atomically swaps `dbCache.meta.data` / `dbCache.opp.data` once the
    parse returns.
  - Salvages the valid prefix on truncated mid-write reads (matches
    the existing `salvageJsonObject` algorithm so behaviour parity is
    maintained).
  - Emits the same `analyzer_db_changed` Socket.io event so live SPA
    tabs continue to refresh in real time.

### Tests

- New: `apps/api/__tests__/{hash,gameRecord}.test.js` — 10 cases
  covering HMAC pepper determinism, token randomness, validator
  enums and required fields.
- New: `apps/agent/tests/{test_state,test_config,test_api_client}.py`
  — atomic-write round-trip, env handling, retry/auth behaviour.
- New: `stream-overlay-backend/__tests__/background-loader.test.js`
  — 4 cases asserting worker-driven reload, signature change
  detection, and stable-signature no-op.
- All `tsc --noEmit --strict` clean for `apps/api/`. Unit suites
  green: 10/10 (api), 4/4 (analyzer background loader).

## [1.4.7] - 2026-05-02

### Fixed (critical)

- **``meta_database.json`` mid-write truncation (139 MB) lost ~14 game
  records and silently failed strict parse.** Same corruption family as
  the v1.4.6 ``MyOpponentHistory.json`` issue, different mode: the file
  ended abruptly inside a half-written game record (3 unclosed opening
  braces at EOF, ~100 KB of trailing partial data), failing strict
  ``JSON.parse`` at byte 136,981,034 of 136,981,633. Builds tab still
  worked because the SPA tolerates an empty ``dbCache.meta.data`` for
  some queries, but per-build / per-game drilldowns degraded silently.

  Two-part fix:

  1. **Recovery script**: ``data/recover_meta_database.py`` salvages the
     current file by walking backward through ``},\n`` record boundaries
     until parse succeeds (recovers ~99.92%, 11,501 game records),
     loads the latest cleanly-parseable backup
     (``meta_database.json.pre-reclassify-2026-05-01T19-02-22-861Z``,
     11,515 records) as the base, and merges per-build with games
     deduped on the ``id`` field (``date|opponent|map|game_length``).
     When the same id appears in both, the SALVAGED-CURRENT version
     wins (carries post-reclassify enrichment + same-day updates).
     Quarantines the corrupt original + backup-of-record under
     ``data/.recovery-meta-<UTC>/`` with a README.
  2. **Backend salvage hardening**: fixes a bug in
     ``stream-overlay-backend/analyzer.js`` ``salvageJsonObject`` where
     the ``bounds.length < 50`` cap inside the boundary-collection loop
     kept only the FIRST 50 ``},\n`` boundaries (from the *start* of
     the file). For any file with more than 50 record boundaries (e.g.
     ``meta_database.json`` at ~72,000) the truncated tail was never
     reached and salvage silently failed. v1.4.7 collects ALL
     boundaries then attempts the LAST 500 (walking backward from end
     of file). In practice salvage of a single mid-record truncation
     succeeds in fewer than 100 attempts; the 500-cap is a fast-path
     safeguard so we don't try tens of thousands of attempts on a
     totally garbage file.

  Net effect: any future ``meta_database.json`` mid-write truncation
  is recovered transparently on backend boot instead of returning
  empty data.

## [1.4.6] - 2026-05-02

### Fixed (critical)

- **Opponents page silently lost full game history (data corruption).**
  Production user reported the Opponents tab only showed today's matches
  while Builds correctly showed full history. Investigation revealed
  ``data/MyOpponentHistory.json`` was a 27.7 MB file whose first 45,184
  bytes were a complete top-level JSON dict (6 opponents only) followed
  by ~27 MB of pure trailing whitespace -- the corruption signature of
  an in-place re-write that produced a shorter payload but did NOT
  truncate the destination file before writing the new content. The
  backend's existing ``salvageJsonObject`` always APPENDED ``\n}\n`` to
  the trimmed content, producing ``{...}\n}\n`` (extra closing brace,
  parse fails). With every salvage strategy missing, ``dbCache.opp.data``
  fell back to ``{}`` and the Opponents tab silently showed nothing
  beyond what the live PowerShell scanner had written that session.

  Two-part fix:

  1. **Recovery of the live file.** Performed an offline merge of the
     6 surviving opponents (sliced to the first balanced top-level
     brace pair) with the most recent large parseable backup
     (``MyOpponentHistory.json.pre-merge-unknown-20260501T143757Z``,
     3,178 opponents / 11,020 game records). Per-opponent merge took
     the union of games (deduped on ``(Date, Map, Result)``) and
     ``max(Wins, Losses)`` per matchup. Result: 3,183 opponents /
     11,033 game records, atomically written via tmp + ``os.replace``,
     verified to parse cleanly. Corrupt original + backup-of-record
     quarantined under ``data/.recovery-<UTC-timestamp>/`` with a
     README explaining root cause + restoration approach.
  2. **Backend salvage hardening.** ``stream-overlay-backend/
     analyzer.js`` ``salvageJsonObject`` rewritten with three ordered
     strategies (cheapest -> most aggressive): trim-trailing-whitespace
     (catches the exact production corruption above), slice-to-first-
     balanced-brace-pair (string- and escape-aware so quoted braces
     don't fool the depth counter -- catches the "well-formed dict
     followed by non-whitespace garbage" case e.g. a half-written
     second copy appended after the first object), then the original
     append-close-brace + drop-trailing-records strategies (catches
     "write was interrupted mid-record"). Returned dict carries a
     non-enumerable ``__salvageStrategy`` hint so the reload path can
     log which strategy hit. This means a future occurrence of the
     same corruption mode is recovered transparently on backend boot
     instead of returning empty data.

## [1.4.5] - 2026-05-02

### Fixed (critical)

- **Session double-counting wins/losses.** ``/api/replay`` had no
  idempotency check, so any duplicate POST for the same replay
  (real-world causes: OneDrive sync emitting 2-3 ``on_created`` events
  for one ``.SC2Replay`` file as it's uploaded; watcher restart picking
  up a replay that landed mid-restart in both the live event and the
  catch-up sweep) would increment ``session.wins`` / ``session.losses``
  / streak / MMR delta twice. Symptom: session widget showed 0-2 when
  only one game was actually lost. Adds a bounded LRU cache (200 entries)
  keyed on ``gameId`` at the top of the handler; duplicates respond
  ``{ ok: true, duplicate: true }`` and bypass all state mutations.
  Payloads missing ``gameId`` (legacy callers, manual POSTs from
  ``/static/debug.html``) fall through unchanged.

### Added

- **Browser auto-open in unified launcher.** Both ``START_SC2_TOOLS.bat``
  copies (repo-root and ``reveal-sc2-opponent-main/``) now have a
  ``[5/5]`` step that polls ``http://localhost:3000/api/health`` for up
  to 30 seconds and then opens ``http://localhost:3000/analyzer/`` in
  the user's default browser via ``Start-Process``. The legacy
  ``SC2ReplayAnalyzer.py`` shim used to do this with
  ``webbrowser.open()``; now that the unified launcher is the only
  supported entry point, the SPA-launch step lives there too. If the
  health probe times out the launcher prints a yellow warning and
  opens the browser anyway -- worst case the user gets a refreshable
  "site can't be reached" page instead of nothing happening.

### Fixed

- **Multi-region opponent matching with MMR-band disambiguation.**
  Replaces the v0.9.5 "first user region with a name hit wins" loop in
  ``Reveal-Sc2Opponent.ps1``. The old logic had two failure modes that
  showed up the moment a player had identities on more than one region
  (e.g. ``us`` + ``eu``):

  1. Opponent name collisions across regions made the script lock onto
     whichever region Pulse's lagged ``lastPlayed`` happened to point
     at -- typically NOT the region the user was actually on after
     switching servers. Symptom: ``[Pulse] Active region detected: EU``
     followed by an MMR for the wrong "John#1234".
  2. When the strict ``caseSensitive=true`` probe missed in every user
     region, the script logged ``"Opponent name not found in any user
     region"`` and then silently fell back to ``Find-PlayerProfile`` +
     ``Get-OpponentTeams`` -- which often DID find a match using the
     same query shape, in a region the user was never told about.
     Symptom: log says "not found" but the next line shows a real MMR
     and head-to-head record (potentially for the wrong player).

  The new logic probes EVERY user region (strict pass, then a
  case-insensitive retry across every region if strict misses
  everywhere), fetches each Pulse hit's team data (rating + last
  played), and scores each candidate by MMR delta against the user's
  rating ON THAT REGION. A 400-MMR band rejects out-of-band collisions.
  The region containing the best in-band candidate wins; tiebreak on
  recency. If no region has an in-band match the fallback prefers the
  user's highest-MMR team for the current race instead of stale
  Pulse-recency. Every decision prints a transparent diagnostic line
  (``[Pulse] Active region: us (in-band MMR match (delta=72,
  case-sensitive))``) so the user can see exactly which signal won.

  Also bumps the embedded ``Reveal-Sc2Opponent.ps1`` ``PSScriptInfo``
  ``.VERSION`` from ``0.9.5`` to ``0.9.6``.

- **``-ActiveRegion`` rejected multi-region configs from subprocess
  launchers.** ``Reveal-Sc2Opponent.ps1``'s parameter declared
  ``[ValidateSet("us", "eu", "kr", "cn")] [string[]]$ActiveRegion``,
  which validates each array element against the set. When the Python
  launcher (``scripts/poller_launch.py`` -> ``core/launcher_config.
  build_poller_argv``) passed ``-ActiveRegion us,eu`` via
  ``subprocess.Popen``'s argv list, ``powershell.exe -File`` bound it
  as a single string ``"us,eu"`` and ValidateSet rejected it before
  the script body ran. Removes the ``ValidateSet`` attribute and
  validates manually after splitting on comma -- both shapes
  (``@("us","eu")`` and ``"us,eu"``) now work, bad codes still
  produce a clean error and ``exit 1`` instead of a noisy parameter
  binding error.

### Removed (Stubbed)

- **``SC2Replay-Analyzer/SC2ReplayAnalyzer.py`` retired.** The legacy
  standalone launcher used to spawn its own ``npm start`` /
  ``replay_watcher`` / ``Reveal-Sc2Opponent.ps1`` stack and open the
  SPA in a browser. It is no longer referenced by anything in the
  active launch chain, but Windows shortcuts and Start-menu pins
  pointing at it still fired and double-launched everything against
  the unified ``START_SC2_TOOLS.bat`` already running. Replaced with a
  50-line stub that pops a Tk ``messagebox`` (with a ``print + input``
  fallback for headless / pythonw-without-Tk) telling the user to use
  ``START_SC2_TOOLS.bat`` instead, then ``sys.exit(0)``. Original
  contents preserved in git history (``git log -p
  SC2Replay-Analyzer/SC2ReplayAnalyzer.py``) if revival is ever
  needed.

## [1.4.0] - 2026-05-02

### Added

- **Watcher hot-reloads ``data/config.json``.** ``watchers/replay_watcher.py``
  now polls ``data/config.json``'s mtime every ~5 s and reconciles the
  running watchdog observer with the latest ``paths.replay_folders`` /
  player handle. Folders the user removes in Settings -> Folders are
  unscheduled in place; folders they add are scheduled and run through
  the catch-up scan so games played before the folder was registered
  still land in the DB. Saving from the SPA no longer requires
  restarting the watcher window.

- **``Settings -> Profile`` runtime helpers.** New
  ``SettingsRuntimeControlsGroup`` renders below the identities group
  and exposes a "Restart Poller" button + helper text explaining the
  watcher hot-reload behaviour. The button POSTs to a new
  ``/api/runtime/restart-poller`` endpoint that spawns a fresh
  ``scripts/poller_launch.py`` (which kicks off a new
  ``Reveal-Sc2Opponent.ps1`` window) so the poller picks up the
  saved identity. The old PowerShell window keeps running until the
  user closes it (different console owner; we can't kill it from
  here), so the success toast tells them so explicitly.

- **``/api/runtime/*`` router.** New ``stream-overlay-backend/routes/
  runtime.js`` owns helper-process restart endpoints:
  ``GET /api/runtime/status`` returns ``{ watcher_hot_reload_sec,
  can_restart_poller }`` so the SPA can decide which controls to render;
  ``POST /api/runtime/restart-poller`` spawns the poller via
  ``poller_launch.py`` (detached, ``stdio: 'ignore'``) and returns the
  child PID.

### Fixed

- **``START_SC2_TOOLS.bat`` hardcoded ``C:\SC2TOOLS``.** The launcher set
  ``TOOLS_ROOT=C:\SC2TOOLS`` and then ``cd /d %TOOLS_ROOT%\reveal-sc2-opponent-main``,
  so any user who unpacked the toolkit on a different drive
  (e.g. ``E:\response\sc2tools``) saw every panel die immediately with
  ``The system cannot find the path specified.`` -- the Replay Watcher
  window in particular flashed the error before exiting because
  ``cd /d`` failed before ``py -m watchers.replay_watcher`` could run.
  Both copies of ``START_SC2_TOOLS.bat`` (repo root and
  ``reveal-sc2-opponent-main\``) now derive ``TOOLS_ROOT`` / ``ROOT``
  from ``%~dp0`` (matching the existing pattern in
  ``reveal-sc2-opponent.bat``) so the launcher works regardless of
  install drive, and they bail out with an explicit "expected path"
  message when the layout is wrong instead of silently spawning broken
  child windows. Honours hard rule #6 (UX must work without docs).

- **Replay watcher honoured a hardcoded ``WATCH_DIR``.**
  ``watchers/replay_watcher.py`` had a hardcoded
  ``DEFAULT_WATCH_DIR = r"C:\Users\jay19\OneDrive\..."`` and ``main()``
  only ever watched that single path. The wizard already writes
  ``paths.replay_folders`` to ``data/config.json`` -- the watcher just
  wasn't reading it. ``main()`` now resolves targets in priority order
  (CLI override -> ``paths.replay_folders`` -> legacy
  ``DEFAULT_WATCH_DIR``), runs the catch-up scan against every
  configured folder, and schedules a watchdog observer per folder so
  users with multiple SC2 installs (Battle.net + PTR, OneDrive +
  Documents) get all of them watched. Missing folders are logged and
  skipped instead of failing the whole watcher.
  ``_read_player_handle()`` now also falls back to
  ``identities[0].name`` when neither legacy ``last_player`` /
  ``player_name`` key is present.

- **Pulse poller hardcoded ``(?i)ReSpOnSe`` for "who's me?".**
  ``Reveal-Sc2Opponent.ps1`` already accepted ``-PlayerName`` for Pulse
  ID resolution but two later regex matches (``Get-MyResult`` and the
  live opponent-detection block) ignored the parameter and matched a
  hardcoded ``(?i)ReSpOnSe``. For every other user, ``$Me`` resolved
  to ``$null`` and the result was silently lost. The script now builds
  a ``$Script:MyNamePattern`` from ``-PlayerName`` (or, when blank,
  derives one by querying Pulse ``/character/<id>`` for each resolved
  ``$CharacterId``) and uses that pattern in both places. The launcher
  side (``launcher_config.build_poller_argv``) was also updated to
  pass ``-PlayerName`` alongside ``-CharacterId`` so the PS1 always has
  the configured handle to work with.

- **``poller_launch.py`` required the legacy sibling project on disk.**
  ``scripts/poller_launch.py`` did
  ``sys.path.insert(0, _REPO_ROOT.parent / "SC2Replay-Analyzer")`` and
  then ``import launcher_config``. Post-merge installs that no longer
  carry the legacy sibling crashed Box 4 with a ``ModuleNotFoundError``
  the moment the launcher started it. ``launcher_config`` is now
  shipped inside the merged repo at ``core/launcher_config.py``;
  ``poller_launch.py`` imports from there first and falls back to the
  legacy sibling location only when the merged copy isn't present.

- **Launcher: only 1 of 3 cmd windows loaded.** ``START_SC2_TOOLS.bat``
  Box 1 pointed at ``C:\SC2TOOLS\SC2Replay-Analyzer\SC2ReplayAnalyzer.py``,
  a separate Python project that no longer exists after the merge into
  ``reveal-sc2-opponent-main``, so the backend never started. Boxes 2
  and 3 used ``python`` while Box 1 used ``py`` -- whichever variant
  was missing from PATH made those panels error out immediately.
  Restructured to ``[1/4]``: Box 1 runs ``npm start`` directly from
  ``stream-overlay-backend``; Box 2 launches the analyzer GUI silently
  via ``pythonw -m gui.run_gui`` (logs go to ``data/analyzer.log``);
  Boxes 3 and 4 use a top-of-file ``%PYTHON%`` variable so the
  interpreter choice is consistent across panels; Box 4 calls
  ``scripts/poller_launch.py`` directly instead of double-shelling
  through ``reveal-sc2-opponent.bat``. ``reveal-sc2-opponent.bat``
  itself now prefers ``py`` and falls back to ``python`` so the
  standalone path still works when only one of the two is installed.

- **Onboarding: replay import failed during the wizard.**
  ``pickPythonProjectDir()`` in ``stream-overlay-backend/analyzer.js``
  only looked for the legacy sibling ``SC2Replay-Analyzer`` directory.
  Since the project is now merged into ``reveal-sc2-opponent-main``
  the lookup returned ``null`` and the wizard surfaced "Could not
  locate the SC2Replay-Analyzer Python project." Even after the path
  check, ``scripts/macro_cli.py`` flat-out didn't exist -- the
  ``/macro/backfill/start`` endpoint was shelling out to a script
  that was never written.

### Added

- ``scripts/macro_cli.py`` -- new CLI with a ``backfill`` subcommand
  that reads the configured replay folders from
  ``data/config.json`` (``paths.replay_folders``), recursively scans
  every ``.SC2Replay`` file, parses each one with
  ``core.sc2_replay_parser.parse_live`` (load_level=2, fast), and
  imports the resulting games into ``data/meta_database.json`` via
  ``AnalyzerDBStore``. Idempotent on game id; supports
  ``--db`` / ``--player`` / ``--limit`` / ``--force``. Emits one
  newline-delimited JSON object per replay so the onboarding wizard
  can render a live progress bar:
  ``{"progress": {"i": N, "total": T, "ok": bool, "file": "..."}}``
  followed by a single
  ``{"result": {"updated": ..., "errors": ..., "skipped": ..., "total": ...}}``.

### Changed

- ``analyzer.js`` ``pickPythonProjectDir()`` now prefers the merged
  layout: ``ROOT`` itself (the ``reveal-sc2-opponent-main`` project)
  is treated as the Python root when ``ROOT/core`` exists, so the
  ML and macro CLIs no longer require a sibling SC2Replay-Analyzer
  directory. The legacy sibling and ``C:\SC2TOOLS\SC2Replay-Analyzer``
  paths are kept as fallbacks for un-migrated installs.

## [1.3.0] - 2026-05-01

### Added

- **Standalone onboarding diagnostic tool.** New
  ``tools/diagnose-onboarding.bat`` and ``tools/diagnose-onboarding.py``
  let a non-developer user diagnose the opaque
  ``no_human_players_found`` Step 3 failure on their own machine. The
  .bat double-clicks; the script auto-discovers replay folders across
  OneDrive variants (including corporate ``OneDrive - Company``),
  classic Documents, Dropbox, Google Drive, iCloud, Box, public
  Documents, plus a bounded recursive walk of every drive letter for
  ``StarCraft II/Accounts`` (skipping ``Windows``, ``$Recycle.Bin``,
  ``System Volume Information``, ``node_modules``, etc.). Drag-drop a
  Multiplayer folder onto the .bat to override auto-discovery. Probes
  ``sc2reader``, parses the newest five replays, and writes
  ``diagnose.txt`` with a one-line VERDICT and per-replay parse
  outcome — the user emails the file back instead of reading the
  wizard''s opaque error code. Reads only; never modifies state.

### Fixed

- **Skip buttons unblock dead-end wizard steps.** Step 3 (Identity)
  could trap a user whose replays sc2reader could not parse: the Next
  button stayed disabled at ``Next (0)`` with no escape. Steps 2
  (Replays) and 4 (Race) had the same dead-end shape when nothing was
  selected. Each step now renders a ghost-styled ``Skip`` button next
  to the disabled Next when no choice has been made; the happy path
  UI is unchanged when a selection exists. Schema-wise, the Apply
  step already tolerates ``identities: []`` (no ``minItems``), and
  ``preferred_races`` is not schema-validated, so Skip on Steps 3 and
  4 produces a valid config the user can fill in later from
  Settings → Profile. Step 2 Skip remains available for symmetry but
  Apply still fails on empty ``replay_folders`` (schema requires
  ``minItems: 1``); documented as a known follow-up.

## [1.2.0] - 2026-05-01

### Added

- **Launcher orchestrates all three runtime components.** ``SC2Replay-
  Analyzer/SC2ReplayAnalyzer.py`` now spawns the Express backend, the
  live ``watchers.replay_watcher``, and the SC2Pulse PowerShell poller
  (``Reveal-Sc2Opponent.ps1``) under one process tree, registers each
  child with ``atexit`` for clean shutdown, and waits for
  ``/api/health`` before opening ``/analyzer/`` in the browser. Closes
  the gap where ``packaging/installer.nsi``''s desktop and Start Menu
  shortcuts ran the launcher — which only spawned the backend — while
  ``START_SC2_TOOLS.bat`` was the only path that booted all three
  windows. New installs and existing shortcuts now pick up watcher +
  poller automatically. ``data/config.json`` gains an optional
  ``runtime`` section (``spawn_watcher`` / ``spawn_poller``, default
  ``true``) so power users can disable individual children; the
  poller auto-disables when the config has neither character IDs nor
  a player name.

- **Pure-function config reader.** New
  ``SC2Replay-Analyzer/launcher_config.py`` exposes ``load_config``,
  ``read_pulse_args``, ``read_runtime_flags``, and ``build_poller_argv``.
  All four are pure (no IO once the file is read) and covered by 21
  unit tests under ``SC2Replay-Analyzer/tests/test_launcher_config.py``.
  The launcher and the standalone helper share ``build_poller_argv``
  so the PowerShell argv shape can never drift between callers.

### Changed

- **``reveal-sc2-opponent.bat`` no longer hardcodes identity.** The
  former ``SC2_CHARACTER_IDS=994428,8970877`` /
  ``SC2_PLAYER_NAME=ReSpOnSe`` / ``ACTIVE_REGIONS=us,eu,kr`` lines are
  gone; the .bat now delegates to a new Python helper
  ``reveal-sc2-opponent-main/scripts/poller_launch.py`` that reads
  ``data/config.json`` (whatever the wizard wrote) and spawns
  PowerShell with the right ``-CharacterId`` / ``-ActiveRegion`` /
  ``-PlayerName`` arguments. Fixes the long-standing problem where a
  fresh install pinged the maintainer''s Pulse IDs until the user
  manually edited the .bat.

### Fixed

- **Wizard Step 5 (Import past replays) actually imports.**
  ``WizardStepImport`` was passing only ``folders`` into the embedded
  ``SettingsImportPanel``; identities never reached
  ``pendingConfig.identities``, so ``selectedNames`` stayed empty and
  the panel''s Start button was permanently disabled. Users could
  click Continue past Step 5 with no historical import ever firing —
  the apply step''s ``start-initial-backfill`` only triggers macro
  recompute on already-imported games, not a folder walk. ``wizard-
  shell.jsx`` now passes ``selectedIdentities`` and ``battleTags``;
  ``wizard-apply-import.jsx`` threads them into ``fakePendingConfig``.
  Smoke-tested against the real first-run wizard flow with
  ``data/config.json``''s two identities.

## [1.1.0] - 2026-05-01

### Fixed

- **Eliminate the file-truncation incident root cause.** Production
  data files (`meta_database.json`, `MyOpponentHistory.json`,
  `config.json`, `custom_builds.json`, `community_sync_queue.json`,
  `import_state.json`, `session.state.json`,
  `stream-overlay-backend/public/_ov/design-tokens.json`,
  `package.json`) and their tracked siblings were being silently
  truncated by writers that did `tempfile + os.replace` /
  `tempfile + fs.renameSync` without an intervening `flush + fsync`.
  Three NTFS-specific failure modes (lazy-writer truncation,
  indent-line truncation, null-byte padding) were observed in
  `data/*.broken-*` over a 96-hour window. Fixed in five phases:
  (1) `flush + fsync` added to `scripts/macro_cli.py` and
  `scripts/buildorder_cli.py` `_save_db`; (2) Python long-tail
  writers (`core/error_logger.py`, `gui/analyzer_app.py` CSV +
  debug report, `core/custom_builds.py` binary backup,
  `core/data_store.py` backup marker) routed through
  `core.atomic_io.atomic_write_{json,text,bytes}`;
  (3) the three duplicated Node atomic-write impls
  (`_atomicWriteJsonSync` in `index.js`, `persistMetaDb`'s inline
  writer in `analyzer.js`, local `atomicWriteJson` in
  `routes/settings.js`) collapsed to thin delegators against
  `lib/atomic-fs.js`; (4) `analytics/spatial.py` cache and
  `analytics/win_probability.py` model save paths picked up
  `flush + fsync`; (5) `scripts/check_atomic_writes.py` added as a
  pre-commit / CI guard so a future regression fails the build.
  Three live data files (96 MB, 2.4 MB, 1.4 KB) recovered from
  the cleanest snapshot (`MyOpponentHistory.json` regained
  ~2,000 opponent records that the truncation had eaten); five
  secondary tracked JSONs restored from HEAD. See
  `docs/adr/0016-atomic-file-writes.md` for the rule and
  `docs/TRUNCATION_AUDIT.md` for the byte-level evidence.

### Fixed

- **Opponent widget shows real W-L when Black Book misses.** The merged
  opponent card was rendering 'first meeting' for opponents the user had
  played before whenever `MyOpponentHistory.json` was truncated mid-write,
  while the scouting card looked correct because its recent-games row reads
  `meta_database.json` directly. Backend now: (1) replaces the indent-
  specific `_attemptHistoryRepair` with a `_salvageJsonObject` salvage that
  walks `},\n` boundaries (handles both modern 4-space and legacy 15-space
  PowerShell indent), (2) wraps `readMetaDb` with the same salvage so the
  live overlay path keeps producing real numbers when meta_database is
  partially written, (3) falls back to a meta-DB-derived W-L when the
  Black Book has no entry for the opponent so opponentDetected and
  scoutingReport always agree on the record, and (4) resets the
  `lastOpponentText` dedup anchor when `opponent.txt` is cleared at
  game-end so a same-text rewrite next game still triggers a fresh emit.
  (`stream-overlay-backend/index.js`)
- **PowerShell `Write-FileAtomic` now fsyncs before rename.** The opponent
  scanner's atomic-write helper had `[System.IO.File]::WriteAllText` followed
  immediately by `Move-Item` -- on Windows NTFS that returns once the bytes
  hit the OS write cache, NOT once they're durable on disk. A kill/sleep/AV
  between rename and lazy-flush left `MyOpponentHistory.json` truncated. The
  helper now opens the temp file via `FileStream`, writes the bytes, calls
  `Flush($true)` (FlushFileBuffers, the Win32 fsync) before closing, and only
  THEN renames. Mirrors the contract used by `core/atomic_io.py` and
  `analyzer.js::persistMetaDb`. (`Reveal-Sc2Opponent.ps1`)
- **PowerShell scanner now writes to `data/MyOpponentHistory.json`.** It was
  writing to the legacy project-root path while every other component reads
  `data/`, which let the two files drift (recently played opponents wouldn't
  show up on the overlay until the next Python writer ran). The scanner now
  resolves `$HistoryFilePath` to `data/MyOpponentHistory.json` (with a
  fallback to the legacy path if `data/` doesn't exist yet).
- **One-shot data repair.** Salvaged and rewrote `data/MyOpponentHistory.json`
  (3168 entries clean, plus 10 unique entries merged in from the legacy
  copy = 3178 total, including the `FIIClicK#670` record that triggered
  this debug session). Salvaged and rewrote `data/meta_database.json` (56
  builds, 7921 games). All three files now parse cleanly via strict
  `JSON.parse`; the salvage fallback in the readers stays in place as
  defense-in-depth. Originals preserved as `.pre-repair-<ts>.bak`.



### Added

- **Windows installer (NSIS).** New `packaging/installer.nsi` plus
  orchestrator `packaging/build-installer.ps1` produce
  `dist/SC2Tools-Setup-<version>.exe`. Bundles embeddable Python 3.12,
  pre-installs every Python and Node.js dependency at build time so the
  user installer needs no PyPI / npm registry access at install time,
  defaults to a per-user install at `%LOCALAPPDATA%\Programs\SC2Tools`,
  detects Node.js 18+ on PATH, registers an HKCU uninstaller, and drops
  Start Menu + Desktop shortcuts pointing at the Stage 3 launcher.
- **Release CI.** `.github/workflows/release.yml` builds the installer
  on tag push `v*.*.*` and on manual dispatch, runs the silent install
  smoke test, and attaches the `.exe` plus `.sha256` sidecar to the
  GitHub Release.
- **ADR 0014** documents the NSIS + bundled-Python decision and the
  per-user install path choice.
- **Auto-update (Stage 12.1).** New `routes/version.js` exposes
  `GET /api/version` (1-hour cached lookup against the GitHub Releases
  API) and `POST /api/update/start` (localhost-only, same-origin,
  single-use nonce). The SPA gets an `<UpdateBanner>` at the top of
  every page that surfaces newer releases, and the existing
  Settings -> About "Check for updates" button is wired to the same
  endpoint. Helper `packaging/silent-update.ps1` waits for the backend
  to exit, downloads the new `.exe` to `%TEMP%`, verifies the published
  SHA256, runs the installer with `/S`, and relaunches via the install
  location stored in `HKCU\Software\SC2Tools`.
- **Version sync guard.** `.github/workflows/version-check.yml` asserts
  that `stream-overlay-backend/package.json` (canonical),
  `SC2Replay-Analyzer/__init__.py` `__version__`, and the SPA's
  `SETTINGS_VERSION` literal all agree on every PR. Drift breaks the
  build instead of shipping a confused About panel.
- **ADR 0015** records the auto-update architecture: version source of
  truth, cache + nonce + spawn-and-exit pattern, and the three-layer
  guard on `/api/update/start`.

### Changed

- **Pinned dependencies.** Every Python and Node.js dependency now uses
  an exact version pin. `SC2Replay-Analyzer/requirements.txt` and
  `reveal-sc2-opponent-main/requirements.txt` use `==`; the Express
  backend's `package.json` mirrors the resolved versions from
  `package-lock.json`. This is a prerequisite for reproducible
  installer builds.

### Notes

- The first installer release will be tagged separately once the
  smoke test has run on a clean Windows 11 VM.
- Users on existing manual installs at `C:\SC2TOOLS\` are not migrated
  by the installer; they can either continue running from there or
  reinstall via the `data\` across by hand.
- Auto-update is op
