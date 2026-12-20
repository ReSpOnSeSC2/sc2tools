"""Replay-backed coverage for the player identities shared by logs and graphs."""

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

HERE = Path(__file__).resolve().parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

pytest.importorskip("sc2reader")
from sc2tools_agent import replay_pipeline as pipeline, upload_json  # noqa: E402

FIXTURES = HERE.parent / "replay-engine" / "tests" / "fixtures" / "replays"
TEAM = FIXTURES / "ladder_2v2_crimson_research_lab.SC2Replay"
TVZ = FIXTURES / "ladder_tvz_ever_dream_18min.SC2Replay"
SIGNATURE = {1: "Liberator", 2: "Carrier", 3: "Colossus", 4: "Cyclone"}


def _parse(path, handle):
    game, reason = pipeline.parse_replay_for_cloud_ex(path, player_handle=handle, resolve_pulse=False)
    assert game is not None, reason
    return game.to_payload()


def _names(log):
    return {line.partition("] ")[2] for line in log}


def _starts(buildings):
    return sorted((b["started_time"], b["born_time"], b["name"])
                  for b in buildings if "started_time" in b)


def test_2v2_separates_teammates_and_both_opponents_across_builds_and_graphs():
    game = _parse(TEAM, "TcAA")
    # Previous versions used the first non-owner (the ally) in the durable ID.
    assert game["gameId"] == "2025-10-21T16:23:07|SKYLINEROPE|Crimson Research Lab LE|553"
    assert game["matchFormat"] == "team" and game["playerCount"] == 4
    players = game["playerBuildOrders"]
    assert [(p["pid"], p["teamId"], p["side"], p["race"]) for p in players] == [
        (1, 1, "me", "Terran"), (2, 1, "other", "Protoss"),
        (3, 2, "opp", "Protoss"), (4, 2, "other", "Terran"),
    ]
    assert game["opponent"]["displayName"] == players[2]["name"]
    assert len(game["buildLogSupply"]) == len(game["buildLog"])
    assert ("[5:21] WidowMine", 49) in zip(game["buildLog"], game["buildLogSupply"])
    assert "[0:19] SupplyDepot" in game["buildLogFull"]
    assert _names(game["buildLogFull"]).intersection(SIGNATURE.values()) == {"Liberator"}
    macro = game["macroBreakdown"]
    assert macro["player_stats"]["me"]["pid"] == 1
    assert macro["player_stats"]["opponent"]["pid"] == 3
    assert [p["pid"] for p in game["apmCurve"]["players"]] == [1, 3]
    # The classifier omits depots and batteries. Retain their actual
    # construction starts even after lowering a depot or cancelling it.
    assert _starts(macro["production_buildings"])[0] == (19, 40, "SupplyDepotLowered")
    unfinished = next(b for b in macro["production_buildings"] if b["unit_id"] == 96468994)
    assert unfinished["destroyed"] and unfinished["started_time"] == 353 and unfinished["died_time"] == 361
    assert _starts(macro["opp_production_buildings"]) == [(223, 252, "ShieldBattery")]
    assert _starts(players[1]["production_buildings"]) == []
    assert _starts(players[3]["production_buildings"])[0] == (17, 39, "SupplyDepotLowered")
    for p in players:
        pid, side = p["pid"], p["side"]
        if side == "other":
            log, timeline = p["buildLog"], p["unit_timeline"]
            assert [t["time"] for t in timeline] == [s["time"] for s in p["stats_events"]]
            assert all("opp" not in t for t in timeline)
            assert any(s["army_value"] > 0 for s in p["stats_events"])
            expected = "FleetBeacon" if pid == 2 else "Starport"
            assert expected in {b["name"] for b in p["production_buildings"]}
        else:
            assert p.keys() == {"pid", "teamId", "name", "race", "side"}
            log = game["buildLog" if side == "me" else "oppBuildLog"]
            timeline = macro["unit_timeline"]
            units = {u["name"] for u in game["mapPlayback"]["units"] if u["owner"] == side}
            assert units.intersection(SIGNATURE.values()) == {SIGNATURE[pid]}
        army = {name for t in timeline for name in t["opp" if side == "opp" else "my"]}
        assert army.intersection(SIGNATURE.values()) == {SIGNATURE[pid]}
        assert _names(log).intersection(SIGNATURE.values()) == {SIGNATURE[pid]}
        assert _names(log).isdisjoint({"SupplyDepot", "SupplyDepotLowered", "ShieldBattery"})


def test_2v2_reverses_perspective_by_toon_even_when_both_selected_players_are_terran():
    with pipeline.owned_replay_identity(("5-S2-1-526043",)):
        game = _parse(TEAM, "TcAA")
    assert game["myRace"] == game["opponent"]["race"] == "Terran"
    assert [p["side"] for p in game["playerBuildOrders"]] == ["opp", "other", "other", "me"]
    assert _names(game["buildLog"]).intersection(SIGNATURE.values()) == {"Cyclone"}
    assert _names(game["oppBuildLog"]).intersection(SIGNATURE.values()) == {"Liberator"}
    assert _starts(game["macroBreakdown"]["opp_production_buildings"])[0] == (19, 40, "SupplyDepotLowered")
    assert _starts(game["playerBuildOrders"][2]["production_buildings"]) == [(223, 252, "ShieldBattery")]


def test_tvz_keeps_the_two_original_logs_without_a_roster():
    game = _parse(TVZ, "JiaanN")
    assert game["matchFormat"] == "1v1" and "playerBuildOrders" not in game
    assert game["myRace"] == "Terran" and game["opponent"]["race"] == "Zerg"
    assert _names(game["buildLog"]) & {"Marine", "Mutalisk"} == {"Marine"}
    assert _names(game["oppBuildLog"]) & {"Marine", "Mutalisk"} == {"Mutalisk"}
    starts = _starts(game["macroBreakdown"]["production_buildings"])
    assert starts[0] == (18, 39, "SupplyDepot")
    assert starts.count((432, 453, "SupplyDepot")) == 2
    assert _starts(game["macroBreakdown"]["opp_production_buildings"]) == []
    assert "[0:18] SupplyDepot" in game["buildLogFull"]
    assert len(game["buildLogSupply"]) == len(game["buildLog"])


def test_mock_toon_recovery_uses_pids_and_prefers_a_known_enemy():
    players = [SimpleNamespace(name="Same", pid=i, handle=str(i), team_id=team)
               for i, team in enumerate([1, 1, None, 2], start=1)]
    players.insert(0, SimpleNamespace(handle="1", is_observer=True))
    me, opponent = pipeline._resolve_by_toon(players, "1")
    assert me.pid == 1 and opponent.pid == 4
    # FFA: all teams are distinct and opponent selection follows slot order.
    for player in players[1:]:
        player.team_id = player.pid
    assert pipeline._resolve_by_toon(players, "1")[1].pid == 2


def test_mock_oversize_charts_preserve_the_roster_and_logs(monkeypatch):
    budget = upload_json.playback_byte_budget
    monkeypatch.setattr(upload_json, "playback_byte_budget", lambda payload: (
        0 if any("stats_events" in p for p in payload["playerBuildOrders"]) else budget(payload)
    ))
    players = _parse(TEAM, "TcAA")["playerBuildOrders"]
    assert all("stats_events" not in p and "unit_timeline" not in p for p in players)
    assert "Carrier" in _names(players[1]["buildLog"])
    assert "Cyclone" in _names(players[3]["buildLog"])


def test_mock_duplicate_names_and_ambiguous_legacy_streams(monkeypatch):
    players = [SimpleNamespace(pid=i, name="Same", race="Terran") for i in range(1, 4)]
    ctx = SimpleNamespace(all_players=players, me=players[0], opponent=players[1], raw=None)
    assert pipeline._player_build_orders(ctx) is None
    ctx.other_build_logs = {3: ["[0:14] Marine"] * 5001}

    def fail(*args):
        raise ValueError("missing macro data")

    monkeypatch.setattr(pipeline, "_load_sc2ra_module", fail)
    rows = pipeline._player_build_orders(ctx)
    assert len(rows[2]["buildLog"]) == 5000
    assert "stats_events" not in rows[2]
    players[2].pid = 2
    assert pipeline._player_build_orders(ctx) is None
