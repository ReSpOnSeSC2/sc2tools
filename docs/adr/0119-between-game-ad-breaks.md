# ADR 0119: Between-game Twitch ad breaks, with a Dock notice

Status: Accepted, December 3, 2026. Adds `apps/api/src/services/twitchAdBreaks.js`,
`twitchAdBreakPolicy.js`, `twitchAdBreakProvider.js`, `twitchAdBreakNotice.js`,
`routes/twitchAdBreakRoutes.js`, the Settings card and the Stream Dock's ad
break banner.

## Context

- Twitch's scheduled ads run on a timer and can land in the middle of a game.
  Streamers who avoid that press a "run ad" button by hand between games.
- `POST helix/channels/commercial` needs the `channel:edit:commercial` scope
  and a user token for the broadcaster. Only an Affiliate or Partner who is
  live can call it. The answer carries the length Twitch will serve, which can
  differ from the length asked for. Twitch answers 429 during its cooldown
  from the last break (8 minutes by default).
- Reading the ad schedule and snoozing a scheduled ad need two more scopes
  (`channel:read:ads`, `channel:manage:ads`). A connect purpose maps to one
  scope today (`twitchPurposes.js`).
- A streamer who queues the next game while a break runs plays its opening to
  viewers who are watching ads. Starting a break is only half of the feature:
  the streamer has to know it is running.
- Predictions, markers, reward actions, raids and clips already follow one
  pattern for actions taken on a streamer's behalf (ADR 0110).

## Decision

1. Ad breaks are a Twitch connect purpose of their own (`ads`, consent
   `adsConsent`, scope `channel:edit:commercial`). The server gate is
   `TWITCH_ADS_ENABLED` (off). The streamer's switch and options live under
   `preferences.twitchAds` (off) and are written only by
   `PUT /v1/me/twitch-ad-breaks`; `twitchAds` is not a generic preference type.
2. The only trigger is a game the server has just inserted from a replay
   upload, whose end time is at most five minutes old. No route starts a
   break. Any such game counts: ladder, team, custom or against the AI, from
   the agent or from a browser upload. An import of old replays starts
   nothing. A resumed game is diverted by the upload route before the hook,
   and a second upload of the same game is not a new insert and finds the
   receipt already claimed.
3. One receipt per game is written before Twitch is called
   (`preferences.twitchAds.last`, claimed by game id). It closes once, from
   `pending` only. An answer Twitch did not confirm is recorded as
   `unconfirmed`, counted as a break for the gap, and never sent again.
   What Twitch answered is kept in memory until it is written: a database
   error is retried once with the same outcome and never turns a break that
   ran into a failed one. One timer per streamer runs whichever receipt is
   pending when it fires, so two games uploaded together share one break.
4. The streamer chooses the length (Twitch's six lengths), a wait after the
   game (5 to 60 seconds, so the result card is seen first) and the shortest
   gap between breaks (10 to 120 minutes). After the wait everything is read
   again: a break is skipped when the switch went off, when the next game has
   started (`match_started` or `match_in_progress`; loading and the menus still
   count as between games), when the channel is offline, or inside the gap.
5. The wait is an in-memory timer. A restart during the wait loses the break
   and the receipt reads as expired; it never causes a second request. At
   most eight Twitch requests are in flight across all streamers; a break
   that finds the server full waits two seconds, up to three times, before it
   is skipped as busy.
6. The Dock is told over the existing socket (`overlay:adBreak`, to the
   owner's `user:` room): "starting" with the wait, "running" with the length
   Twitch serves, or "skipped" with the reason when an announced break did not
   run. The newest notice is held in memory and replayed to a Dock that
   connects mid-break. Times travel as milliseconds remaining, so the Dock
   counts down on its own clock. The banner tells the streamer to hold, then
   shows "Ad break over. You are clear to queue." for 20 seconds. A break on
   air is put on the Dock before the receipt is written, so the hold does not
   depend on the database. The words are spoken from one always-mounted live
   region; the card and its clock are hidden from screen readers.
7. Background work takes the same user-data lease as HTTP writes, so an
   erasure in progress blocks the receipt.

## Not done

- No schedule read and no snooze of Twitch's own scheduled ads. That needs two
  more scopes and a connect purpose that carries several scopes. Until then a
  streamer who wants ads only between games switches Twitch's own schedule off.
- The gap counts breaks this app started. A break Twitch or the streamer
  started elsewhere is seen only through Twitch's cooldown answer.
- No sound and no on-stream widget. The notice is the Dock banner.
- An announced break can end without a word on the Dock when the receipt
  cannot be read after the wait (an erasure in progress, a database error).
  The "starting" banner then goes away by itself after 30 seconds.
- If the receipt of a break that ran cannot be written after two tries, the
  gap is not restarted and Settings shows the receipt as expired. Twitch's
  own cooldown still refuses a second break.
- YouTube and Kick have no equivalent call.

## Consequences

- The owner sets `TWITCH_ADS_ENABLED=true` on the API to offer the feature. A
  streamer then approves Connect ad breaks once and turns the switch on. A
  streamer who is on and later loses the gate or the permission can still
  change the options or switch off; no break runs until it is back.
- A streamer with fast queues can have a break overlap the next game's
  loading screen and first seconds; the length option is the control for that.
