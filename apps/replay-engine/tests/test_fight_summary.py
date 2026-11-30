from pathlib import Path

import pytest

from core.fight_summary import summarize_fights
from core.sc2_replay_parser import _load_replay


FIXTURES = Path(__file__).parent / "fixtures/replays"


@pytest.mark.parametrize("fixture", ["ladder_tvt_tourmaline", "ladder_tvz_ever_dream_18min"])
def test_fights_and_bursts_are_compact_and_relative_to_perspective(fixture):
    replay = _load_replay(str(FIXTURES / (fixture + ".SC2Replay")), 3)
    a, b = (player.pid for player in replay.players)
    summary = summarize_fights(replay, a, b)
    reverse = summarize_fights(replay, b, a)
    assert 0 < len(summary["fights"]) <= 20
    assert 0 < len(summary["moments"]) <= 20
    for left, right in zip(summary["fights"], reverse["fights"]):
        assert left["start"] == right["start"]
        assert left["sides"] == list(reversed(right["sides"]))
        assert all(0 <= side["lossShare"] <= 1 for side in left["sides"])
        assert left["decisive"] == right["decisive"]
    for left, right in zip(summary["moments"], reverse["moments"]):
        assert left["side"] != right["side"]
        assert left["kills"] == right["kills"] >= 5
        assert left["end"] - left["time"] <= 3.001


def test_team_replay_does_not_claim_a_fight_summary():
    replay = _load_replay(str(FIXTURES / "ladder_2v2_crimson_research_lab.SC2Replay"), 3)
    assert summarize_fights(replay, replay.players[0].pid, replay.players[1].pid) is None
