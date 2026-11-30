# GC1 Automatic Twitch game clips

This feature is behind `TWITCH_CLIPS_ENABLED`. The streamer must complete
the separate clips connection, allow Twitch to store past broadcasts, and
enable automatic clipping. A fresh device upload must match authenticated
live 1v1 evidence before creating a clip from the current stream's archive.

Eligible clips take the largest player-attributed multi-kill, then the
largest decisive fight, then a victory ending. Each game gets one durable
create attempt. Twitch's create receipt can remain pending or unconfirmed.
Later checks read its clip ID without retrying a POST. Clip titles use unit,
kill count, matchup and rounded opponent rating. Replay pauses can shift a
clip within its window.

The provider contract follows Twitch's [clip endpoints](https://dev.twitch.tv/docs/api/reference/clips).
Tests use fakes for the Twitch calls.

## Owner checks

- Enable the gate and reconnect with the clips permission.
- Play three games live with Twitch VODs enabled. Confirm the highlight appears
  in each clip and that rematches and resyncs do not produce repeats.
