# ADR 0116 — Authorize Twitch VOD clips separately

**Status** Accepted

**Date** 2026-11-30

## Decision

Automatic clipping needs the default-off server gate, a separate Twitch clips
grant and the user's switch. A newly accepted device replay is correlated with
authenticated live 1v1 evidence. Clip creation uses the active broadcast's VOD
and a unique receipt recorded before the provider call. An ambiguous write
is reconciled by reading its returned ID, when known.

The public wall queries current opt-in for the same Twitch channel each time.
The wall embeds Twitch footage and never hosts it. Clip downloads use fresh,
short-lived provider URLs, scoped to the owner or their Dock token. Titles omit
opponent names. Embedded footage is the original broadcaster's content.

## Consequences

Provider latency or failure never blocks replay sync. A late replay with no
matching live evidence or no active archive does not trigger a provider write.
The user can opt out of the public wall without deleting a clip on Twitch.
