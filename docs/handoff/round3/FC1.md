# FC1 Fight summaries

Fresh 1v1 analyses attach `macroBreakdown.fightSummary` to the existing game
detail. The browser engine returns the same field in its local replay payload.
No player name, replay identifier or unit tag goes into a fight summary.
Missing tracker data and team matches leave the field absent.

The tracker pass groups opposing army deaths across gaps of at most ten
seconds. It snapshots both army compositions and upgrades before the first
loss, measures the share lost by each side and checks the casualty center
against town halls present at the start. Each replay keeps its 20 largest
fights and up to 20 multi-kill moments. Moments use one tracker unit identity
and a three-second window, with at least five tracked army or worker deaths.

The extra pass measured 0.6–5.0 ms per game on four checked-in 1v1 fixtures
in CPython 3.12. The replay engine tests cover perspective symmetry, combat
windows and 2v2 omission. The browser engine and sample were regenerated.

## Owner checks

- Compare two multi-kill moments with the corresponding StarCraft II replay.
- Confirm that a newly synced team replay has no fight summary.
