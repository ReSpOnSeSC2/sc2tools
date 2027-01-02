# Barcode opponents: the account record · December 2026

A barcode hides a name. It does not hide the account. Every replay carries
the opponent's exact Battle.net handle, and SC2Pulse lists what is on record
for that handle. This page describes how SC2 Tools decides that a name is a
barcode, what it looks up for one, what it shows, and what it never claims.

The gameplay comparison (`behavior_match_v9`) is a separate feature and
is described in [barcode-identity-review.md](barcode-identity-review.md).
The account record, the list chips and the rematch hint never change its
scores, ranks or decisions. The same change set corrected three
bookkeeping defects in that comparison and added a link mark to its
candidates; see [The gameplay comparison](#the-gameplay-comparison).

## What counts as a barcode

A barcode is a name in which every visible character is a vertical
stroke that cannot be told apart from its neighbours, such as
`IIIIIIIIIIII` or `lIlIlIlI`.

There is one rule, in three places that must agree:

| Where | File |
|---|---|
| API | `apps/api/src/util/barcodeName.js` |
| Website | `apps/web/lib/barcodeName.ts` |
| Desktop agent | `apps/agent/sc2tools_agent/opponent_identity.py` |

All three are pinned by `shared/fixtures/barcode-names.json`. Each
project has a test that runs every case in that file, so a change to one
copy that the others do not follow fails in CI.

Each copy uses the Unicode tables of its own language. They agree on
every character that the oldest of the three knows; the desktop app's
Python 3.12 has Unicode 15.0. A character added to Unicode later can be
read differently until all three have it.

The rule, in order:

1. Apply Unicode NFKC, so fullwidth letters, Roman numerals and maths
   letters fold to plain ones.
2. Drop format and control characters and the invisible filler letters.
3. Drop one leading `[TAG]` or `<TAG>` clan tag when a name follows it.
4. Drop a trailing `#1234` BattleTag number.
5. Drop whitespace.
6. Ignore accents. The name is a barcode when every remaining character
   is `I`, `l`, `1`, `i`, `|`, or an exact look-alike from another script
   (Greek iota, Cyrillic i and palochka, the dotless i, the Hangul vowel
   I, the CJK vertical stroke and bar-shaped symbols).

There is no minimum length. Every barcode spelling in a 17,921-replay
sample was five characters or longer, so a length rule would only add a
second way for the copies to drift apart.

Before this change the rule was written out by hand in ten places, in
five variants that disagreed with each other:

| Surface | Before | Now |
|---|---|---|
| Opponent rows and dossier diagnostics, gameplay comparison eligibility, website, desktop agent, evaluation corpus | ASCII strokes and seven look-alikes after trimming. A clan tag, a `#123` suffix or an invisible character made the name count as readable | The shared rule |
| Name history | The same characters after NFKC and `[TAG]` removal | The shared rule |
| Live opponent name from the game client, and the agent's live lookup | Their own clan-tag stripping, then the short list | The shared rule |
| Stream ticker facts | Only `I`, `l` and `\|`, four or more characters | The shared rule |
| Community fingerprint pool (a database filter) | A character class over the short list | A wider class as a first filter, then the shared rule in code |

What changes for a player:

- A name such as `[oM] lIlIlI`, a name padded with a zero-width space,
  or one spelled with Cyrillic strokes is now a barcode everywhere. Its
  row becomes eligible for the gameplay comparison and the account
  record, and it is no longer offered as a readable name.
- The stream ticker leaves out more names: it no longer needs four
  characters and it knows the look-alikes. It only ever loses names.
- The desktop agent skips the name-based ladder search for more live
  names, because it recognises more of them as barcodes.
- No surface treats a name as readable that another treats as a barcode.

## What a barcode's handle can and cannot tell you

The handle is `<region>-S2-<realm>-<id>`, for example `2-S2-1-1234567`.
It names one character exactly. SC2Pulse can be asked about it directly:

- `group/character/full?toonHandle=<handle>` answers with that one character
  and its account's BattleTag. The server keeps only the name part.
- `group/character/full?accountId=<id>` answers with every character on
  the same Battle.net account.

No name is searched for. Two players who share a barcode spelling cannot
be mixed up, and a barcode costs one request instead of one per namesake.

What this gives, measured on one contributor's replay library on
2026-12-31 (624 barcode characters on the four ladder regions; counts
only, nothing from that library is stored in this repository):

| Fact on record | Characters | Share |
|---|---|---|
| Found on SC2Pulse by exact handle | 618 | 99% |
| Readable Battle.net account name | 454 | 73% |
| Another character on the account with a readable name | 210 | 34% |
| Current SC2Pulse name is readable | 155 | 25% |
| SC2Pulse pro profile | 145 | 23% |
| Readable name in an earlier uploaded replay | 140 | 22% |
| At least one readable fact of any kind | 514 | 82% |
| Could be named before this change | 235 | 38% |

These are account records. They are not proof of who played:

- The account name is often not a name the player uses in games. It
  differed from every readable character name on the account in 134 of
  204 accounts that had both.
- Account names are not unique. 1,665 of 9,472 sampled accounts shared
  the name part of their BattleTag with another account.
- A name that looks like a pro's is not that pro. 52 of 125 accounts
  named like a known pro had no link to that pro's profile.
- Accounts are shared and sold, and names change.

For the 145 barcodes with a pro profile, each kind of name was compared with
the pro's nickname. No single source was reliably right: the account name
matched for 52 of 122, the most played other character for 44 of 71, and the
current name for 21 of 55. That is why the product shows each fact under its
own label and never merges them into one verdict.

## What SC2 Tools shows

Only on private, signed-in pages, and only for the signed-in player's
own opponents whose replay name is a barcode.

### Opponent dossier and game page

A card titled **Account record from SC2Pulse** sits under the dossier header
of every barcode opponent, and under the header of the player's own page of
a game against one. A shared game page has no such card. Closed, it is one
line: the best name on record and where it comes from, or why there is none.
It opens to the full record, which lists, each only when present:

- **SC2Pulse pro profile**: a player SC2Pulse's community-maintained list
  links to the account.
- **Current name on SC2Pulse**: this character's own current name.
- **Battle.net account name**: the name part of the BattleTag. The number
  is never shown or sent to the browser.
- **Other characters on this Battle.net account**: name, region, peak
  rating, this season's rating or "not ranked this season". A character
  the signed-in player has also faced links to that opponent's dossier.
- **Also seen on this character**: readable names the same character
  carried in uploaded replays.

The card says plainly when something is not known. "SC2Pulse could not
list this account's characters." is a different statement from "No other
characters on this account.", and the two are never confused. Until the
characters can be listed, no name from SC2Pulse is shown.

The opened card ends with: "These are account records, not proof of who
played. Accounts can be shared and names change. Nothing here changes
the gameplay comparison."

When there is no name to show, the line says why:

| Line | When |
|---|---|
| "No readable name", with what is known about the account | There is a record, and no name in it can be shown |
| "Last seen under another name", with "Open the opponent's page to see its newest name." | An older game's page, when the opponent's newest name is not a barcode. On the dossier, while the Accounts filter leaves out the games with that name; it then says "Clear the Accounts filter to see its newest name." |
| "No account record", with "SC2Pulse has no record of this character." or "SC2Pulse does not track this region." | SC2Pulse answered that it does not know the handle, or the handle is outside its regions |
| "No answer from SC2Pulse", with "SC2Pulse may be down or busy. Try again later." | SC2Pulse could not be asked, also after the card asked up to three more times by itself |
| "Account details are not available." | Everything else: a removed profile, a request that fails or is refused, and an answer the website cannot read |

The cases in the last row share one sentence, so the card never tells
anyone that a profile was removed.

A character that has hardly played gives a list row no chip, because a row
has no room to say so. The card has: when nothing stronger is on record,
its line names the first of the other characters, and the open card shows
how little it played.

The line is there from the first paint and has the same height in every
state, so nothing below the card moves when the answer arrives.

### Opponents page

A barcode gets one small chip under its name: in the list (phone card and
desktop table), on the rival cards, in the Rivalries strip and in the MMR
leaders. A row that already says **Revealed as** or **Confirmed as** keeps
that one name and gets no chip. The chip names its source: **Pro profile**,
**Now named**, **Same account**, **Also seen as** or **Account**. When
several facts exist the strongest statement wins, in this order:

1. A pro profile on the account.
2. The character's own current name. No "one account, one person"
   assumption is needed for it.
3. Another character on the account, when the signed-in player has
   faced it, it is ranked this season, or it has at least 30 games.
4. A readable name the character carried in a replay.
5. The account's own name.

The chip is display only. It is not the row's name. Search, sorting,
grouping, the CSV export, channel links and the overlay never use it.

The page asks for the labels in one call and every part of it shows the same
ones. It asks again when the list was reloaded after a new game, and keeps
the labels it has until the new ones arrive. They come after the page has
drawn, and nothing on it may move when they land. On a card the chip's line
is held from the start under every barcode name. In the table the name and
its chip are two lines between the row's buttons, no taller than a button,
and the room for a chip is held from the start. A chip beside the name made
the table up to 110 pixels wider when the labels landed, and a chip under
the buttons made each labelled row 24 pixels taller.

The labels are found newest rows first. One call finishes the newest 300
rows that are not known yet before it begins the next, and reads the replay
names of up to 96 rows that SC2Pulse names weakly or not at all. What it
read is remembered for an hour, so the next call goes on from there.

Run on the same library, this rule gives 514 of the 624 barcode rows a chip:

| Chip source | Rows |
|---|---|
| Pro profile | 145 |
| Current name | 101 |
| Another character on the account (20 faced, 15 ranked this season, 61 with 30 or more games) | 96 |
| Name from a replay | 38 |
| Account name | 134 |
| No chip | 110 |

### What is never shown or done

- The card, the chips and the rematch hint appear on no stream overlay, in
  no chat message or stream title, on no share card and in no export. Their
  routes answer signed-in browser sessions only. A paired desktop's token
  gets `403`. An overlay token is not a sign-in at all and gets `401`.
- They write nothing to the opponent row. In particular they do not set
  `revealedName`, the field behind **Revealed as**: it is public by design
  and switches the gameplay comparison off. It holds the nickname of an
  SC2Pulse pro profile, as it did before, and the overlay, chat, stream
  titles and the CSV export do show that one name.
- They create no account link and no identity, and write nothing to the
  player search. What the check of a barcode's id puts right there is under
  [Ids stored earlier](#ids-stored-earlier).
- On the overlay, the Dock and the live game, **Group same player** puts
  no name next to an opponent who plays under a barcode, and never lists a
  barcode as another name of somebody else (`overlayAliases` in
  `scoutingIdentities.js`). It would otherwise, because more barcodes now
  have an SC2Pulse id to be grouped by. The combined record stays, and the
  player's own pages list the whole group.
- The opponent's channel on the overlay, in chat and in game moments is
  given for a barcode only when it is listed for exactly that character
  (`opponentChannels.js`). A shared replay page never links a recording of
  a barcode's side of the game (`publicReplays.js`). Both would otherwise
  say who plays the account.
- The channel lookup (`POST /player-channels/resolve`) needs no sign-in.
  Without one it gives only a channel listed for exactly the character
  asked about, and asks SC2Pulse nothing.
- For a barcode without an approved identity the **Ladder context** card
  lists no other characters, and shows a pro profile only when the account
  record shows one. The account record lists the characters. An opponent
  with a readable name keeps the card as it was.
- In these answers a BattleTag number, an account id, an SC2Pulse
  character id and the handle of a character the player has never faced
  do not leave the server. The gameplay comparison is separate: it has
  always sent the handle of each profile it suggests.
- Stand-in names (`f#12345`), barcodes, placeholder words such as "Player 2",
  handles and text that draws as nothing are never shown as a name. A `#1234`
  at the end of a name is cut off first. A name with a number sign left in it,
  in any form Unicode folds to `#`, is not shown at all. The website checks
  every name again and refuses the whole answer when one breaks this rule.

### Removals

A profile removed after a report shows nothing, and neither does any
other character on the same Battle.net account. One check,
`apps/api/src/services/accountStanding.js`, decides this for all of:

| Place | A character of the account was removed | SC2Pulse withholds the account |
|---|---|---|
| Account record and list chip | "Account details are not available." and no chip | Only names from uploaded replays are shown |
| **Also seen on this character** in the gameplay comparison | Nothing is shown | Names from that character's own replays are shown |
| **Names on linked characters** and the link mark there | The account's characters are left out | The account's characters are left out |
| **Possible rematch** | "No sign of a rematch." | No effect: the hint names nobody |
| Twitch and YouTube links: on the player's own pages (`playerChannels.js`), and during a live game (`opponentChannels.js`) | Only a channel listed for exactly that character | Only a channel listed for exactly that character |
| Recordings of an opponent found through SC2Pulse: by the channels of a pro profile (`gameVods.js`) or in its match index (`gameVodLinks.js`) | Left out | Left out |
| Any recording of a barcode's side of a game on the player's own pages (`gameVodLinks.js`) | Left out | Left out |
| The pro profile of a barcode without an approved identity on the **Ladder context** card | Left out | Left out |

SC2Pulse withholds an account when it marks it hidden or flags any of its
characters with restrictions. The meaning of those two flags is not
documented upstream, so the product fails closed.

A channel a player added to their own entry counts as listed for a
character once that character is approved on the entry.

The check reads the database and asks SC2Pulse nothing. An account's characters
are those its account record lists and those the older link records put on the
same account. A character SC2Pulse no longer knows, or now lists on another
account, stays for 30 days on the last account its link record had, so a
removal still reaches it. A record that is renewed keeps every handle it ever
listed, so a removal can also reach a character that left long ago: too much is
hidden rather than too little. That SC2Pulse withholds an account counts for 30
days, unless a newer full list of it says otherwise. A character that leaves it
takes that along until its new account is listed. When a character moves to
such an account, those its record still lists are hidden with it until SC2Pulse
is asked about them again, and once more when that record is renewed without
them. When it moves away, the others there are known to be withheld only once
they are asked about again, which is due after a week. A character nobody has
looked up yet cannot be taken into account, so nothing SC2Pulse says is shown
before the account's characters are listed, not even the character's own
current name. Names from uploaded replays do not come from SC2Pulse; for an
account nobody has listed they are checked against the opponent's own profile
alone. When the check fails, nothing that depends on it is shown.

These keep the rules they had, and none of them looks at the whole account:

- In the ranking, a profile that was removed is never suggested. One that
  only shares an account with a removed profile still can be, on its
  gameplay alone.
- The public page about an opponent checks that opponent's own profile.
- **Revealed as**, with the overlay, chat and stream titles that show it, the
  player search, grouping the opponents list by player, and the **Ladder
  context** card of an opponent with a readable name or an approved identity
  have no removal rule. For any other barcode that card keeps its ratings and
  its link to SC2Pulse's page, which name nobody.
- **Use a SC2Pulse profile that is not listed**, in the identity picker, adds
  the profile somebody pasted to the player search under its current in-game
  name, also when SC2Pulse withholds the account. The pro name is left out
  then.

## Routes

All are under `/v1`, need a signed-in browser session and answer
`Cache-Control: private, no-store` on every response, errors and a refused
sign-in included. Only the `429` of the app-wide rate limit, which is sent
before a route is reached and says nothing about anyone, has no such header.
The two account-record routes share a limit of 30 requests a minute per
player. The live route has its own limit of the same size.

| Route | Answer |
|---|---|
| `GET /opponents/account-labels` | `{ labels: { [pulseId]: { name, source } }, partial }` for the player's newest 1,000 barcode rows |
| `GET /opponents/:pulseId/account-record` | The full record, or a status: `not_barcode`, `unsupported`, `withheld`, `unknown_character`, `unavailable` |
| `GET /opponents/live-rematch` | The private "Possible rematch" answer for the live game. See [Live games](#live-games) |

`partial: true` means something is still to be looked up, on SC2Pulse or
in uploaded replays, and asking again will add more. Everything already
known is served from the cache, so repeated calls converge. For 1,000
barcode rows that nobody has looked up before, SC2Pulse's part is
complete after four calls and 14 requests to it. The website asks again
at most three times, 2, 5 and 10 seconds apart, and then stops. It does
the same after `unavailable`, which means that SC2Pulse gave no answer.

`unsupported` is a handle outside the four ladder regions SC2Pulse
tracks (for example the South-East Asia gateway or the public test
realm). No request is made for it.

The service is `apps/api/src/services/opponentAccountRecord.js`. It
reads and never writes.

## How SC2Pulse is asked

SC2Pulse is a free community service run by one maintainer. Every
request for an account record goes through one bounded door,
`apps/api/src/services/pulseGroupRequests.js`:

- Requests through it start at least 1.1 seconds apart, whoever asked.
  The handle resolver and the older link cache keep their own limits and
  caches. The resolver now needs one request per barcode instead of one per
  namesake. The link cache asks nothing for a minute after a `429` or two
  other failures in a row (a `400` is none), and gives what is stored as it
  is. Only for somebody who saves a channel entry it asks all the same.
- Two callers that need the same answer share one request, also while it
  still waits for its turn. The one that shares pays nothing for it.
- One call may start at most four requests and may not start one more
  than six seconds after it began. A request that has started is waited
  for beyond that, up to 8 seconds. A slower answer counts as a failure.
- After a failure every request pauses: 60 seconds, doubling to at most
  15 minutes, or for as long as SC2Pulse's `Retry-After` says (seconds or
  a date), up to the same 15 minutes. A success resets it.
- Handles go 300 to a request and accounts 100. A `400` halves the batch.
  When the call has no request left to go on with, the next call starts from
  the halves, and values from a rejected batch wait behind all others. One
  bad value is therefore found over a few calls and holds up nobody else.

How answers are read (`pulseCharacterRecords.js`):

| Answer | Meaning |
|---|---|
| `200` with a list | The characters SC2Pulse knows. Unknown values are left out. |
| `404` with a problem document whose detail says the group is empty | SC2Pulse knows none of the values. An answer, not an outage. |
| `404` with any other body; `200` with an empty body or one that is not a JSON list | Not an answer, and never read as "none". One may be a hiccup; three in a row with no answer between them mean the address or the format has changed, and requests pause. |
| `400` | The answer would be too large, or one value is unreadable. Halve and ask again. Twelve in a row with no answer between them mean SC2Pulse rejects everything, and requests pause. |
| `408`, `429`, `5xx`, any other refusal, timeout | A failure. Pause. |

The same `404` rule now applies to the older link cache
(`pulseCharacterLinks.js`) and to the handle resolver, which used to
treat "nothing found" as an outage and ask again. For ratings
(`pulseMmr.js`) a `404` without a body means that the character has no team
in that season. The rating job and **Retry SC2Pulse** took it for an
outage, so one such opponent held up the ratings of newer games.

## What is stored, and for how long

Answers are kept in the existing `pulse_character_links` collection, in
one nested field, `identity`. Besides the account record only the removal
check reads it. The overlay, the public channel resolver, rivals and the
gameplay comparison read the older fields beside it, and the new field
changes none of those. One rule was added to them: for an account SC2Pulse
hides, or a character it restricts, the pro id and nickname are no longer
stored. The channel links and the grouping by player lose them too.

- An answer is asked for again after 7 days and is never served after 30.
- The scheduled SC2Pulse job (`pulseBackfillJob.js`, every 15 minutes) deletes
  the whole field 30 days after SC2Pulse was last asked, whether or not anybody
  opens a record. A row that held nothing else goes entirely. Switching that
  job off with `SC2TOOLS_PULSE_BACKFILL_DISABLED` stops the clean-up too.
- A character SC2Pulse stops returning loses its stored answer at once.
  What stays for those 30 days is whose the character is: its handle, the
  id of its account and the handles of the characters on it. These are
  never shown. Without them a removal would stop counting for the rest of
  the account. The older link record does the same for 30 days, in
  `pastAccountId` and `pastToonHandle`, also for a character that SC2Pulse
  now lists on another account. It has only the last account before that.
- `withheldAt`, in both records, says when SC2Pulse last withheld the
  account. Like `pastAccountId` it is read by the removal check alone. A
  link record without this field is older than the rule. The channel lookup
  asks for it again, and uses it as it is while SC2Pulse cannot be asked.
- Handles SC2Pulse does not know are remembered in memory for a day, so
  they are not asked for again and again. So is a handle it rejects on
  its own, which keeps its older answer: nothing was said against it.
- No pro id is stored with the answer, only the nickname. For an account
  SC2Pulse withholds no name or detail is stored, only that it is withheld
  and whose the character is, until a list of its characters without a
  flagged one arrives.
- For each other character on the account the answer keeps its name,
  SC2Pulse id, handle, race, game count, peak and current rating and peak
  league, for at most 24 characters. A BattleTag's number is never kept.

Six sparse indexes support the reads: `identity.toonHandle`,
`identity.kin` (the handles of an account), `identity.accountId`,
`identity.at`, `identity.rosterAt` and `pastAccountId`.
[CLOUD_SCHEMA.md](CLOUD_SCHEMA.md) has the fields.

## Resolving a barcode's SC2Pulse id

`apps/api/src/services/pulseResolver.js` turns a handle into an SC2Pulse
character id for ladder ratings. It used to search the current season by
name and read the teams of one candidate after another. For two barcode
spellings on two regions that search gave 215 to 287 candidates each. It
could also settle on a team mate of the opponent who used the same spelling.

It now asks for the exact handle first. A match must rebuild the same
region, realm and id. "Nothing found" is a miss and is remembered for 30
minutes. What happens when that request fails depends on why:

- **SC2Pulse is down, busy or refuses** (no answer, `5xx`, `401`, `403`, `408`,
  `429`). It is left alone for a minute, or for as long as its `Retry-After`
  says. Nothing is searched for and nothing is remembered as a miss. The sweep
  that fills in missing ids every 15 minutes leaves its rows unmarked, so they
  are due again at the next one instead of waiting the usual six hours.
- **It answered with something unreadable.** The name search may still
  run, but never for a barcode, and never through more than 10 characters
  of one name. A candidate counts only when its own entry has the
  handle's region, realm and id.

One request checks up to 300 handles (`confirm`). When SC2Pulse rejects a
batch with `400`, or an entry does not say which character it is about,
the handles still open are asked about again in halves. After six such
answers in a row SC2Pulse is left alone for a minute. A handle that fails
alone stays unanswered. It is never read as "nobody".

`apps/replay-engine/core/pulse_resolver.py`, which the desktop agent
runs for each new replay, follows the same order. History imports never
ask SC2Pulse. An answer for the exact handle is final: found is cached,
"not known" is cached as a miss for its usual time, and no name search
follows either. When SC2Pulse is down, busy or refuses, or its answer
breaks off, the lookup ends there, nothing is asked for a minute, and the
first replay after that tries again. Its older name search is kept only
for an answer it cannot read, for a barcode too: it accepts only the
character with exactly that handle. It is bounded: when the search returns
more than 10 same-named characters it stops without reading any of them,
and leaves that name alone for ten minutes. The next replay still asks for
its exact handle. Before, it read the teams of every namesake with no
upper limit, which for a barcode meant hundreds of requests.

### Ids stored earlier

Rows from before this change can hold another player's id, and a desktop app
that has not updated can still send one.
`apps/api/src/services/opponentCharacterCheck.js` therefore asks SC2Pulse
whose handle a barcode row has, in three places: in the pass that looks for
new pro names about once a day, in the sweep that fills in missing ids, and
when **Retry SC2Pulse** is chosen. One request covers a whole turn. The
scheduled passes run every 15 minutes and take the 25 rows that waited
longest, of 25 players at most. That is 2,400 rows a day for one player and
60,000 in all; more take longer. Without an answer a barcode gets no rating
or name either, its games are left alone, and the daily pass asks again in an
hour. Only a row without an id then gets one from the sweep or Retry: what
another user's lookup found within the last day, with its rating and name. A
row with neither an id nor a handle beside its key has no turn. It is checked
when the player is met again, or with **Retry SC2Pulse**.

`pulseIdConfirmedAt` on the row says when SC2Pulse last said whose the
handle is, also when that is nobody. Its answer settles five things:

- **The id.** One that was another player's goes, and the rating that came
  with it. For the next 30 days an upload cannot replace the confirmed id,
  and a game uploaded with another one is corrected. Where SC2Pulse knows
  nobody with the handle, an upload cannot add an id for a day. An upload
  that does replace an id drops the old rating and name with it.
- **The "Revealed as" name.** One that SC2Pulse does not give for exactly
  this handle goes, whatever put it there. It is no longer taken from an
  account SC2Pulse hides or a character it restricts, and one taken earlier
  is cleared at the next check.
- **The stored games.** Every check looks for one with another id, or
  none, and gives it the right one. A rating or league that SC2Pulse gave
  for another player goes. One given for any id it ever had for this handle
  stays (`confirmedPulseIds`), and so does one not marked as SC2Pulse's,
  because it can be the replay's own. "Nobody" can be a hiccup, and an old
  game's rating cannot be had again, so the games wait until SC2Pulse has
  said it twice, at least six hours apart, whatever the name is by then.
- **The shared directory** (`pulse_accounts`) of ratings. For 30 days after
  SC2Pulse gave a handle its id (`resolvedPulseId`), it refuses one asked for
  under another. One asked for under an id that only an upload gave is not
  used for the handle alone, except in the admin's list of players.
- **The player search** (`player_identity_directory`). It offers the handle
  under its own id alone, and under the names any player met it with, those
  of its channel entries and pasted profiles, and the nickname SC2Pulse
  gives. Every other name goes with SC2Pulse's next answer about the handle.
  A row that still has one can bring it back until its own turn comes, within
  about a day. An upload alone takes nothing away.

A game does not say whose id its looked-up rating was for. One sent again
with another id can therefore keep a wrong rating, or lose a right one when
the id is put right. When a barcode's row is counted again from its games,
the newest replay decides. Where that says none, the row keeps a rating
that SC2Pulse gave for its id or that one of its games has. Failing that,
an older replay decides.

`opponentCharacterHistories.test.js` puts uploads, outages, passes,
recounts, time and players who come and go on SC2Pulse in random order. It
checks that every barcode row ends with its own id, rating and name, and
its games with that id and no rating or league of another player.

## Live games

During a game the client gives only the opponent's name and race, so a
barcode cannot be told from other barcodes until the replay uploads.

Measured on the same library: when the live opponent has exactly the
same name and race as the opponent of the immediately preceding 1v1,
and that game ended at most 5 minutes earlier, it was the same account
in 235 of 249 cases (94%). Between 5 and 30 minutes it was about 79%.

So the private live brief (Today and the second-screen page) may show
**Possible rematch** in the first case only, with the text "Same name and
race as your last opponent, N min later." When the player has a dossier
for that previous opponent, the whole box links to it.

For a game the hint can be about, the brief holds one line from start to
end, so nothing in it moves. Besides the hint the line can say "Checking for
a rematch…", "No sign of a rematch." or "Could not check for a rematch." The
last stands for a first request that failed, for one that was refused or got
an unexpected answer, for 50 more that brought none, and for a game before
this one whose replay is still missing after five minutes.

The rule (`apps/api/src/services/opponentLiveRematch.js`), all of:

- the live game is a human 1v1 in play, not a replay, an observed game
  or a test event, and the opponent's name is a barcode of a known race;
- the live envelope does not already name the account (no handle, no
  readable revealed name), and the opponent's name is not the player's own;
- the player's newest stored game is a 1v1 whose opponent has exactly
  the same name string and the same race. A clan tag, a BattleTag number
  and the spaces around a name are left out on both sides, because the
  game client shows a clan tag and a stored replay name has none.
  Nothing else is folded: `IIII` and `iiii` are different names;
- that game ended between 0 and 5 minutes before this game started. Both
  times come from the player's own PC: the replay's end and the start in
  the live game's key;
- that game is not deleted, pending deletion or resumed from a replay,
  and no character known to be on its opponent's account was removed
  after a report. A removal check that fails counts as removed.

The website asks only when the live report carries no SC2Pulse lookup
of the opponent. Since 0.27.8 the desktop app does not search for a
barcode by name, so there is none. An older app still sends such a
guess, and its player gets no hint until the app has updated.

When the desktop's own records show an earlier live game whose replay
has not arrived yet, the answer is `pending` for the first 5 minutes of
the live game and `unknown` after that. While it is `pending` the website
asks again every 6 seconds and says that it is checking. Two games ago is
never used in place of a game that is still uploading.

The desktop app can lose sight of a match for a moment and key it again,
at another look at the loading screen or when it finds the match under
way. The second key has the same two names and starts at most 2 minutes
after the first. Such a record is this same match and not a game before
it, so it is skipped, unless the app saw that game end (`endedAt`) or its
replay has arrived. A very short game whose end the app did not see can
therefore be taken for the same match. Without the app's records
(`build_intent_live`) the five-minute window decides alone.

The answer is `{ status, gameKey }` with `status` one of `none`,
`pending`, `unknown` (the replay of the game before never came, so nothing
was compared) or `possible`; `possible` adds `minutesAgo` (0 to 5) and,
when there is one, the player's own dossier id for that opponent. Apart
from the live game's key, which contains both players' in-game names, it
carries no name, account record, note or gameplay candidate.

It comes from an owner-only route, `GET /v1/opponents/live-rematch`,
under the same rules as the two routes above: a signed-in browser
session only (a paired desktop's token gets `403`), 30 requests a minute
per player, `Cache-Control: private, no-store` on every answer.
It answers only about the game the player's own paired desktop last
reported as being played. Before a game, after one, and when the game
ends or changes while the answer is read, it is `404`. A desktop that
falls silent leaves its last report standing for at most 30 minutes.

The answer is computed on request from the player's own games, live-game
records and dossier rows, plus the removal check. It stores nothing and
asks SC2Pulse nothing. It is never part of the live envelope, so it
cannot reach an overlay, the Dock, chat or a stream title.

### Which replay belongs to the live game

When a replay uploads, the API stamps its result with the live game's key so
the overlay can show it on that game. The old rule matched on the opponent's
name alone. Two back-to-back barcode opponents usually share one name, and any
rematch repeats a name, so the previous game's replay could arrive while the
next game was live and put the previous result on the current game's cards.

The rule (`apps/api/src/services/liveGameKeyBinding.js`) is now:

- the opponent's name is the same, letter for letter, after trimming spaces.
  Letter case is kept, because `IIII` and `iiii` are different names; and
- the replay ended later than the live game started, less a 2 second
  allowance. The replay's end is cut to whole seconds while the live
  start keeps its milliseconds, and both come from the same PC's clock.

A live key with no readable start time, or a replay with no readable
date, does not bind. The replay then keeps its own game id, as it always
did when no live game matched.

There is no upper bound. The gap between one game ending and the next
loading was 64 seconds at the median and 24 seconds at the 10th
percentile in the measured library, far above the allowance.

Chat predictions follow the same clock. A replay whose key matches no
prediction round settles the newest round that can be its own. Rounds of
games that started after that replay ended are passed over. Nothing is
settled when the round found is closed already, or is of a game well
before this one. Before, the previous game's late replay could decide the
round viewers had just opened.

One limit is unchanged. The client can show a clan tag before the live
opponent's name, and a stored replay name has none. A replay against such
an opponent does not take the live key and keeps its own game id.

## The gameplay comparison

The scoring is unchanged and the version stays `behavior_match_v9`. On the
local evaluation corpus the comparison gives the same answers as before this
change: a linked profile first for 35 of 41 queries and in the first five for
37, and on the same-account holdout 23 of 34 first and 31 in the first five.

Four things around the scoring changed:

- **A link mark.** A candidate that existing link records tie to the barcode
  shows **Same account** or **Same player record**. The mark is added after
  ranking and changes nothing else. See [The link mark](#the-link-mark).
- **Characters that cannot be the barcode are left out.** That is every
  character that an uploaded replay shows opposite the barcode in a
  visible 1v1, on any race, and the caller's own characters, as seen in
  their recent desktop uploads. Before, only same-race games with a usable
  signature counted as a meeting, and a first live meeting could suggest
  the caller's own other character.
- **A finalist that fails a live check no longer counts.** A profile removed
  after a report, hidden or left without a readable name was dropped from
  the list but still counted as compared, and its first-pass score could
  hold back the "No close match in the replay database" verdict.
- **A removal covers the whole account.** The earlier names, the names on
  linked characters and the link mark follow the rule under
  [Removals](#removals). Before, only the removed character itself was
  left out, and an account SC2Pulse withholds was treated like any other.

The left-out characters are scored with everyone else and taken out of
the finished first pass. No other profile's first-pass score or rarity
changes, and the saved first pass can still be shared by every caller.
The next closest profile takes the free place in the closer look that
follows. That look weighs the finalists against each other, so the order
of two that are nearly tied can change. The rule has limits:

- It is about characters. Another character of a player who faced the
  barcode, or of the caller, can still be suggested.
- Games that the barcode itself uploaded count only where the upload
  recorded the player's own name, which the desktop app does since 0.27.6.
- It reads at most 2,048 games from each seat of the barcode. A read that
  fails or takes longer than 1.5 seconds adds nobody to those left out
  and cannot fail the comparison.
- The caller's characters are those in the 1v1 replays their desktop app
  sent among their newest 64 uploads. An imported pack can hold other
  people's games and does not count, and neither do games stored before
  the app began to record where a replay came from.

The ranking changes only when a character that is now left out, or a
finalist that failed its check, was among the finalists. The offline
evaluation cannot reach these corrections, because they depend on the
live database. They are covered by `communityFingerprintsFaced.test.js`,
`fingerprintFinalists.test.js`, `communityFingerprintsRankMap.test.js`
and `opponentIdentityLinkedBy.test.js`.

### The link mark

**Same account** means the shown character itself is on the barcode's
cached Battle.net account. **Same player record** means it shares an
SC2Pulse player profile or an approved identity with the barcode, or
that another verified character grouped with it is linked in either way.
In that last case the mark does not claim the shown character's account.

- It reuses the link records the comparison already reads for **Names on
  linked characters**. It makes no new request.
- The account records this page describes never add a mark or a name.
  They are read for one purpose: to leave out an account with a removed
  character, or one SC2Pulse withholds.
- It counts only through characters whose removal status was checked
  again in the same request.
- **Possible aliases** on a named opponent never shows it.
- A candidate without the mark may still be linked. The cached links are
  incomplete, and a barcode whose own name history could not be read in
  full gets no mark at all.

The candidate row carries it as `linkedBy: "account" | "player"`. No
other character's handle is sent with it.

The API writes one `opponent_identity_link_rank` log line for a barcode
comparison that returned candidates, when the barcode's own name history could
be read in full and a linked character may be shown. It holds counts and
places only: the pool size, how many profiles were scored and shown, and for
each kind of link how many linked characters there are and where the best of
them ranked. It holds no name, handle, account, game or caller, and a failing
log sink cannot change the answer. A comparison that returned nothing writes
no line, so a success rate taken from these lines alone reads too high.

## What was considered and left out

- **Ruling candidates out by Battle.net account in the gameplay comparison.** A
  candidate on a different account than the barcode is not thereby a different
  person, and SC2Pulse links are incomplete. Using them as hard negatives would
  change scores and needs a new methodology version with its own holdout run.
  Not done here. The `opponent_identity_link_rank` log line shows where linked
  characters already rank, which is the first number that decision needs.
- **Naming a barcode from its account name alone.** The numbers above
  show it would often be wrong. The account name is shown as a labelled
  fact and ranks last for the list chip.
- **Showing account records on the overlay or in chat.** These are private
  facts about another person's account. They stay on private pages.
- **A single "this is X" verdict.** No source was reliable enough.

## Checks

```
# API
cd apps/api
npx jest --runInBand barcodeName recentMap accountStanding pulseCharacter pulseGroupRequests \
  pulseIdentity pulseResolver pulseRevealedName pulseMmrSeasons pulseBackfillJob pulseDirectory \
  opponentAccountRecord opponentCharacter opponentUploadedId opponentGameStamps opponentLiveRematch \
  opponentIdentityLinkedBy opponentMmrEnrichmentJob opponentsPulse opponentsDiagnostics opponentChannels \
  opponentRecount opponentsRecount playerSearchWithdrawn playerIdentities playerChannels communityFingerprintsFaced \
  communityFingerprintsRankMap fingerprintFinalists liveGameKeyBinding multichatEngagement \
  gameVodLinks gameVods publicReplaysRoute opponentsWriterFence

# Website
cd apps/web
npx vitest run lib/__tests__/barcodeName.test.ts lib/__tests__/opponentAccountRecord.test.ts \
  lib/__tests__/useOpponentAccountLabels.test.tsx lib/__tests__/usePartialRefetch.test.tsx \
  components/analyzer/opponents/__tests__ components/analyzer/__tests__/OpponentIdentityLinkBadge.test.tsx \
  components/scouting/LiveRematchHint.test.tsx components/overlay/__tests__/liveGameOpponentMmr.test.ts \
  components/analyzer/game/__tests__/GameDetailPage.accountRecord.test.tsx app/legal/privacy/__tests__ \
  components/analyzer/arcade/__tests__
npm run build   # the shared Playwright setup starts the built site; see playwright.config.ts
npx playwright test barcode-account-record barcode-opponent-list barcode-live-rematch

# Desktop agent and replay engine
cd apps/agent
python -m pytest tests/test_barcode_fixture.py tests/test_opponent_identity.py -q
cd ../replay-engine
python -m pytest tests/test_pulse_resolver.py -q
```

No test reaches SC2Pulse. The stand-in in
`apps/api/__tests__/helpers/pulseCharacterRows.js` answers like the real
service, including the `404` for unknown handles.

The three browser specs bundle the real components with the app's own styles
and answer every request from fixtures. In light and dark at 320, 390, 768
and 1280 pixels text stays inside its card, nothing is cut off, the page
never scrolls sideways and links are at least 44 pixels tall. axe scans the
opponents page at each of these widths, and the rematch line and the eight
states of the card that look different at 320, 768 and 1280. Short labels
also show whole with larger text. The specs cover every state of the card,
closed and open; the hint in the full brief,
the compact one and the second-screen one; and the opponents page with its
list (phone cards and desktop table), rival cards, Rivalries strip and MMR
leaders. Each checks that nothing else on the page moves when it arrives.
