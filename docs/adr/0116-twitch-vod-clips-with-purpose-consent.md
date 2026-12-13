# ADR 0116 — Authorize Twitch VOD clips separately

**Status** Accepted

**Date** 2026-11-30

## Decision

Automatic clipping needs the default-off server gate, a separate Twitch clips
grant and the user's switch. A newly accepted device replay is correlated with
authenticated live 1v1 evidence. Clip creation uses the active broadcast's VOD
and a unique receipt recorded before the provider call. An ambiguous write
is reconciled by reading its returned ID, when known. Bounded background
checks confirm pending clips without requiring the streamer to open the Dock.

Automatic sharing requires a separate opt-in for the same Twitch channel.
The wall checks consent on every read and ranks up to 40 confirmed game clips
from the past seven days with at least five kills by one unit in three seconds. SC2 Tools
omits opponent names from the titles it generates.

An authenticated owner can also share a single Twitch clip by selecting it
or pasting its link. The server uses the Twitch clips grant to verify the
clip belongs to the connected broadcaster and its category is StarCraft II.
The wall shows the original Twitch title and channel for the 40 most recent
individual shares within seven days of sharing, regardless of clip age.
Sharing a clip leaves automatic creation and sharing preferences unchanged.

The wall embeds Twitch footage and never hosts it. Clip downloads use fresh,
short-lived provider URLs, scoped to the owner or their Dock token.

## Consequences

Provider latency or failure never blocks replay sync. A late replay with no
matching live evidence or no active archive does not trigger a provider write.
Removing an individual share leaves automatic sharing unchanged. Explicitly
turning off automatic sharing also clears all individual shares. Neither
action deletes a clip on Twitch.
