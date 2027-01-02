# ADR 0121 — Barcode opponents are looked up by exact handle, and shown as account records

**Status** Accepted

**Date** 2026-12-31

## Decision

A barcode hides a name, not an account. Every replay carries the
opponent's exact Battle.net handle. SC2 Tools now looks that handle up on
SC2Pulse (`group/character/full?toonHandle=`, then `?accountId=` for the
account's other characters). The API never searches for a barcode by name.
The desktop agent's replay resolver follows the same order. Its older
name search runs only when SC2Pulse's answer for the exact handle cannot
be read, accepts only the character with exactly that handle, and stops
when the search returns more than 10 same-named characters. When SC2Pulse
is down, busy or refuses, neither resolver asks for anything for a minute.

Ids stored by the old name search can be another player's. Every barcode
row with an id is therefore checked by exact handle about once a day, with
one request for all barcodes of a turn. The answer settles the id, the rating
and the **Revealed as** name that came with it. The stored games get the
id too, and lose a rating SC2Pulse gave for another player's. An old
rating cannot be had again, so the games lose an id to "nobody" only when
SC2Pulse has said that twice, at least six hours apart. An upload cannot
replace an id SC2Pulse gave within the last 30 days (`pulseIdConfirmedAt`),
and cannot add one for a day where SC2Pulse knows nobody with the handle.

One rule decides what a barcode is. It lives in
`apps/api/src/util/barcodeName.js`, `apps/web/lib/barcodeName.ts` and
`apps/agent/sc2tools_agent/opponent_identity.py`, and
`shared/fixtures/barcode-names.json` pins all three. It replaces ten
hand-written copies in five variants.

What the lookup finds is shown as labelled facts on private, signed-in
pages only: a pro profile, the character's current name, the account's
name without its number, the account's other characters, and names the
character carried in replays. Each keeps its source. There is no single
"this is X" verdict, because no source was reliable enough: for 145
barcodes with a known pro profile the account name matched the pro's
nickname for 52 of 122, the most played other character for 44 of 71 and
the current name for 21 of 55.

These records write nothing a public surface reads. They do not set
`revealedName`, do not create an account link or an identity, and do not
change a score, rank or decision of the gameplay comparison, whose
methodology stays `behavior_match_v9`. Answers are cached in one nested
field, `identity`, of `pulse_character_links`. They are asked for again
after 7 days, never served after 30 and deleted then, and dropped at once
when SC2Pulse stops returning the character. Whose the character is stays
for 30 days then, because the removal rule below needs it.

A profile removed after a report shows nothing, and neither does any
character known to be on the same account. An account that SC2Pulse hides,
or that has a character it restricts, shows nothing from SC2Pulse. Nor
does one whose characters have not been listed yet, because a removed one
among them could not be seen. One check (`accountStanding.js`) applies
both rules to the account record, the list chips, the earlier and linked
names and link marks in the gameplay comparison, the channels and
recordings that only the account leads to, and a barcode's pro profile on
the Ladder context card. For the rematch hint only the removal counts,
because the hint names nobody. The account record shows a name without its
BattleTag number, and not at all when a number sign is left in it.

On an overlay, the Dock and the live game, **Group same player** puts no
name next to an opponent who plays under a barcode, and never lists a
barcode as somebody's other name. More barcodes have an SC2Pulse id now,
so it would otherwise name them there. The combined record
is still shown, and the player's own pages list the whole group. For the
same reason a public surface gives a barcode's channel only when it is
listed for exactly that character, the channel lookup does so for everybody
who is not signed in, and a shared replay page never links a recording of a
barcode's side.

Requests to SC2Pulse for these records start at least 1.1 seconds apart,
share in-flight answers, are bounded per call, and pause after a failure
(60 seconds, doubling to 15 minutes). A `404` whose problem document says
the character group is empty is an answer ("none of these are known"),
not an outage. Any other `404`, and a body that cannot be read, is not an
answer, and three in a row pause requests. A rejected batch is halved
across calls until the one bad value is found, and never holds up the
others.

During a live game the client gives only a name and a race. The private
Live view may say "Possible rematch" when the opponent has exactly the
same name (a clan tag aside) and race as the opponent of the immediately
preceding 1v1, and that game ended at most 5 minutes before this one
started. It is computed on request, is never part of the live envelope,
and so cannot reach an overlay, chat or a stream title.

An uploaded replay takes the live game's key only when the opponent's
name is the same, letter for letter, and the replay ended after that
live game started (less a 2 second allowance for rounding). A name alone
used to be enough, which let the previous game's replay put its result
on the current game whenever two opponents in a row shared a name. For
the same reason a replay no longer settles a chat prediction of a game
that started after that replay ended.

The gameplay comparison keeps its scoring and its version. Four things
around the scoring change. A candidate that existing link records tie to
the barcode is marked "Same account" or "Same player record" after
ranking. Characters that cannot be the barcode are left out: every one
that an uploaded replay shows opposite it in a visible 1v1 on any race,
and the caller's own, as seen in their recent desktop uploads. Another
character of the same player can still be suggested. A finalist that is
removed, hidden or unverifiable no longer counts as compared or holds
back a "no close match" verdict. And a removal covers every character of
the account in the names and marks shown beside the ranking. The last
three correct answers that were wrong; they do not change how two
profiles are scored against each other.

Details, wording and the full status table are in
[barcode-account-evidence.md](../barcode-account-evidence.md).

## Evidence

One contributor's replay library, 2026-12-31, counts only: 624 barcode
characters on the four ladder regions. 618 (99%) were found by exact
handle. 493 (79%) had at least one readable fact on SC2Pulse: a pro
profile, a readable current name, a readable account name or a readable
other character. Among the 209 barcodes faced in the last 365 days it
was 196 (94%). Adding names the character carried in uploaded replays,
514 (82%) had at least one readable fact of any kind, against 235 (38%)
that could be named before.

The same library, for live games: the same name and race as the
immediately preceding 1v1 within 5 minutes was the same account in 235
of 249 cases (94%), and in about 79% between 5 and 30 minutes.

The gameplay comparison was re-run offline after the change and gives
the same answers as before it: 35 of 41 first and 37 in the first five
on the development roster, 23 of 34 first and 31 in the first five on
the same-account holdout. The offline run cannot reach the three
corrections, which depend on the live database; each has its own tests.

## Consequences

The handle resolver now finds barcodes it used to miss or get wrong. The
existing backfill therefore fills the SC2Pulse id and rating on more
barcode rows, and the existing pro-nickname reveal reaches more of them.
That reveal is public by design (overlay, chat, stream title, CSV export)
and makes a row ineligible for the gameplay comparison. This is existing
behaviour reaching more rows, and it is the owner's call whether to keep
it. It is no longer taken from an account SC2Pulse hides or a character
it restricts. It still has no rule for a profile removed after a report.

Ruling candidates out of the gameplay comparison by Battle.net account
was considered and left out. It would change scores and needs a new
methodology version with its own holdout run. A log line
(`opponent_identity_link_rank`, counts and places only) now shows where
linked characters already rank. It is written only for comparisons that
returned candidates, so a success rate taken from it reads too high.

The methodology version stays `behavior_match_v9` although the
corrections can change which profiles are listed, because no score is
computed differently. Two website components also choose their wording by
that exact string. It is the owner's call whether the release notes should
carry a new version name instead.

Characters that cannot be the barcode are taken out of the finished
first pass and not out of the pool it scores. The saved pass is therefore
the same for every caller, and no other profile's first-pass score or
rarity depends on who is asking. The closer look weighs the remaining
finalists against each other, so the order of two that are nearly tied
can. The price is three bounded reads for each comparison.

Applying a removal to the whole account tightens an older feature. The
comparison used to show the earlier names of a barcode whose account had
another removed character, and names on linked characters of an account
SC2Pulse withholds. It no longer does. An account whose characters nobody
has looked up can only be checked for the opponent's own profile.

Stored fingerprint records keep their `fp1:` namespace. None of the
4,526 distinct replay names in the measured library changes between
readable and barcode under the new rule (92 barcode spellings before and
after), so nothing needs rebuilding there. Only the stream ticker's old
rule differed, for one spelling: it knew three stroke characters and asked
for at least four of them. A production count has not been run. Should it
find names that change, rebuilding the profiles they belong to is enough.

A fixture-only change now runs all three test suites, because
`shared/fixtures/**` is in each workflow's pull-request paths.
