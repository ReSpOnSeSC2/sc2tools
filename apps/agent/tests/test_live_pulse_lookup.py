"""Unit tests for ``sc2tools_agent.live.pulse_lookup.PulseClient``.

We stub ``requests.Session.get`` so no test ever hits sc2pulse.nephest.
The stub queues per-URL responses (``character/search``, ``group/team``,
``season/list/all``) so each test asserts on a deterministic flow.
"""

from __future__ import annotations

import json
from typing import Any, List, Optional
from unittest.mock import MagicMock

import pytest

from sc2tools_agent.live.bridge import _BEST_GUESS_CONFIDENCE
from sc2tools_agent.live.pulse_lookup import (
    DEFAULT_API_ROOT,
    DEFAULT_QUEUE,
    PulseClient,
    is_barcode_name,
)
from sc2tools_agent.live.types import OpponentProfile


def _ok(body: Any) -> MagicMock:
    m = MagicMock()
    m.status_code = 200
    m.text = json.dumps(body)
    m.json.return_value = body
    return m


def _bad(status: int) -> MagicMock:
    m = MagicMock()
    m.status_code = status
    m.text = ""
    m.json.side_effect = ValueError("no body")
    return m


class _StubSession:
    """Per-URL queue-based stub for ``requests.Session``.

    Path-only matching — the real client appends query strings, but the
    stub's ``get`` ignores ``params`` so tests can register one response
    per endpoint regardless of which characterId / season is queried.
    """

    def __init__(self) -> None:
        self._responses: dict[str, list[Any]] = {}
        self.calls: list[tuple[str, dict[str, str] | None]] = []

    def queue(self, url_suffix: str, response_or_exc: Any) -> None:
        self._responses.setdefault(url_suffix, []).append(response_or_exc)

    def get(
        self,
        url: str,
        *,
        params: Optional[dict[str, str]] = None,
        timeout: float,
        headers: Optional[dict[str, str]] = None,
    ) -> Any:
        self.calls.append((url, params))
        # Match by path suffix so tests don't have to write the full
        # base URL each time.
        for suffix, queue in list(self._responses.items()):
            if url.endswith(suffix):
                if not queue:
                    continue
                item = queue.pop(0)
                if isinstance(item, Exception):
                    raise item
                return item
        raise AssertionError(f"no stubbed response for {url}")


def _make_client(
    session: _StubSession,
    *,
    retry_attempts: int = 2,
    sleep: Any = lambda _: None,
) -> PulseClient:
    return PulseClient(
        session=session,  # type: ignore[arg-type]
        cache_ttl_sec=60.0,
        cache_max_entries=8,
        retry_attempts=retry_attempts,
        retry_base_sec=0.001,
        sleep=sleep,
    )


# ---------------------------------------------------------------- happy path


def test_resolve_returns_full_profile_for_unique_match() -> None:
    """The clean case: name search → one candidate → team fetch
    succeeds → fully-populated profile."""
    session = _StubSession()
    session.queue(
        "/season/list/all",
        _ok([{"battlenetId": 56}, {"battlenetId": 55}]),
    )
    session.queue(
        "/character/search",
        _ok([
            {
                "character": {
                    "id": 9001,
                    "name": "PlayerOne#1234",
                    "region": 2,  # EU
                },
                "zergGamesPlayed": 50,
                "protossGamesPlayed": 1,
                "terranGamesPlayed": 0,
                "randomGamesPlayed": 0,
            }
        ]),
    )
    session.queue(
        "/group/team",
        _ok([
            {
                "rating": 4321,
                "league": 4,  # Diamond
                "tier": 1,
                "wins": 12,
                "losses": 8,
                "ties": 0,
                "members": [{
                    "zergGamesPlayed": 19,
                    "protossGamesPlayed": 1,
                    "terranGamesPlayed": 0,
                    "randomGamesPlayed": 0,
                }],
            }
        ]),
    )

    client = _make_client(session)
    profile = client.resolve(name="PlayerOne", region="EU", race="Zerg")
    assert profile is not None
    assert profile.name == "PlayerOne"
    assert profile.pulse_character_id == 9001
    assert profile.region == "EU"
    assert profile.battle_tag == "PlayerOne#1234"
    assert profile.mmr == 4321
    assert profile.league == "Diamond"
    assert profile.league_tier == 1
    assert profile.top_race == "Zerg"
    assert profile.confidence > 0.85  # exact name + region + race agreement
    assert profile.alternatives == []


def test_resolve_caches_warm_lookups() -> None:
    """Second call for the same (name, region, race) is served from
    cache without hitting Pulse."""
    session = _StubSession()
    session.queue(
        "/season/list/all",
        _ok([{"battlenetId": 56}]),
    )
    session.queue(
        "/character/search",
        _ok([{
            "character": {"id": 1, "name": "Cached#1", "region": 1},
            "zergGamesPlayed": 10,
        }]),
    )
    session.queue(
        "/group/team",
        _ok([{"rating": 3000, "league": 3}]),
    )

    client = _make_client(session)
    p1 = client.resolve(name="Cached", region="US", race="Zerg")
    assert p1 is not None
    p2 = client.resolve(name="Cached", region="US", race="Zerg")
    assert p2 is not None
    assert p2 is p1 or p2 == p1
    # Only the first lookup hit Pulse — three calls total (season,
    # search, team). The second resolve hit zero endpoints.
    endpoints_hit = [c[0].rsplit("/", 1)[-1] for c in session.calls]
    assert endpoints_hit.count("search") == 1
    assert endpoints_hit.count("team") == 1
    assert client.cache_size() == 1


@pytest.mark.parametrize("name", [
    "IIIIIIIIIIII", "[Clan] Il1i|", "  [Clan] ⅠΙＩｌｉ１｜  ", "lIlIlI#1234",
])
def test_resolve_skips_barcode_profile_even_if_pulse_offers_a_rating(name: str) -> None:
    session = _StubSession()
    session.queue("/character/search", _ok([
        {"character": {"id": cid, "name": f"IIIIIIIIIIII#{cid}", "region": 1},
         "protossGamesPlayed": 50}
        for cid in (1111, 2222)
    ]))
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    session.queue("/group/team", _ok([{"rating": 6560, "league": 6}]))
    client = _make_client(session)

    assert is_barcode_name(name)
    profile = client.resolve(name=name, region="NA", race="Prot")

    assert profile is not None
    assert profile.name == name.strip().split("]")[-1].strip()
    assert profile.region == "NA" and profile.top_race == "Protoss"
    assert profile.confidence == 0.0
    assert profile.mmr is None and profile.league is None
    assert profile.pulse_character_id is None and profile.battle_tag is None
    assert session.calls == []
    assert client.cache_size() == 0


@pytest.mark.parametrize("name", [None, "", "   ", "Player1", "IIIIa", "[Tag] Cure"])
def test_is_barcode_name_rejects_empty_and_readable_names(name: Optional[str]) -> None:
    assert not is_barcode_name(name)


def test_resolve_requires_unique_exact_name_in_hinted_region() -> None:
    """A single EU name match is sufficient when the other hit is in KR."""
    session = _StubSession()
    session.queue(
        "/season/list/all",
        _ok([{"battlenetId": 56}]),
    )
    session.queue(
        "/character/search",
        _ok([
            {  # KR Protoss — wrong region/race
                "character": {"id": 1, "name": "Twins#0001", "region": 3},
                "protossGamesPlayed": 200,
            },
            {  # EU Zerg — match
                "character": {"id": 2, "name": "Twins#0002", "region": 2},
                "zergGamesPlayed": 500,
            },
        ]),
    )
    session.queue(
        "/group/team",
        _ok([{"rating": 3500, "league": 3}]),
    )

    client = _make_client(session)
    profile = client.resolve(name="Twins", region="EU", race="Zerg")
    assert profile is not None
    assert profile.pulse_character_id == 2
    assert profile.region == "EU"
    assert profile.confidence > 0
    # Alternatives includes the rival KR account so the widget can
    # render the disambiguation hint if it wants to.
    assert any("KR" in a for a in profile.alternatives)


@pytest.mark.parametrize("name, region", [
    ("Other", 1), ("OpponentPro", 1), ("MyOpponent", 1), ("Opponent", 2),
])
def test_resolve_rejects_partial_names_and_wrong_region(name: str, region: int) -> None:
    session = _StubSession()
    session.queue("/character/search", _ok([{
        "character": {"id": 123, "name": f"{name}#1", "region": region},
        "protossGamesPlayed": 50,
    }]))
    profile = _make_client(session).resolve(name="Opponent", region="NA", race="Protoss")
    assert profile is not None
    assert profile.name == "Opponent"
    assert profile.pulse_character_id is None and profile.mmr is None
    assert len(session.calls) == 1


def test_resolve_checks_the_whole_page_for_duplicates() -> None:
    session = _StubSession()
    hits = [{"character": {"id": n, "name": f"Match{n}#1", "region": 1}}
            for n in range(1, 12)]
    hits[0]["character"]["name"] = "Match#1234"
    hits[10]["character"]["name"] = "MATCH#5678"
    session.queue("/character/search", _ok(hits))
    profile = _make_client(session).resolve(name="Match", region="US")
    assert profile is not None
    assert profile.pulse_character_id is None and profile.mmr is None
    assert len(session.calls) == 1


def test_resolve_does_not_guess_a_region_for_a_shared_name() -> None:
    session = _StubSession()
    session.queue("/character/search", _ok([
        {"character": {"id": 1, "name": "Player#12", "region": 1}, "protossGamesPlayed": 20},
        {"character": {"id": 2, "name": "Player#34", "region": 2}, "zergGamesPlayed": 20},
    ]))
    profile = _make_client(session).resolve(name="Player", race="Protoss")
    assert profile is not None
    assert profile.region is None and profile.pulse_character_id is None
    assert profile.mmr is None and profile.confidence == 0.0
    assert len(session.calls) == 1


def test_resolve_accepts_repeated_teams_for_one_character() -> None:
    session = _StubSession()
    session.queue("/character/search", _ok([
        {"character": {"id": 123, "name": "Player#12", "region": 1}},
        {"character": {"id": "123", "name": "Player#12", "region": "US"}},
    ]))
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    session.queue("/group/team", _ok([
        {"rating": 6560, "members": [{"character": {"id": 999}, "protossGamesPlayed": 5}]},
        {"rating": 5200, "members": [{"character": {"id": 123}, "protossGamesPlayed": 5}]},
    ]))
    profile = _make_client(session).resolve(name="Player", region="NA", race="Protoss")
    assert profile is not None
    assert profile.pulse_character_id == 123 and profile.mmr == 5200
    assert not profile.alternatives


def test_resolve_falls_back_when_search_returns_nothing() -> None:
    """No candidates → low-confidence stub so the widget still shows
    'vs <name>'."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok([]))

    client = _make_client(session)
    profile = client.resolve(name="GhostPlayer", region="EU", race="Protoss")
    assert profile is not None
    assert profile.name == "GhostPlayer"
    assert profile.region == "EU"
    assert profile.top_race == "Protoss"
    assert profile.mmr is None
    assert profile.confidence == 0.0


def test_resolve_retries_5xx_then_succeeds() -> None:
    """Pulse occasionally 502s under load. The client retries with
    back-off and the second attempt succeeds."""
    sleeps: List[float] = []
    session = _StubSession()
    session.queue("/season/list/all", _bad(502))
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([{
            "character": {"id": 7, "name": "Flaky#0007", "region": 2},
            "zergGamesPlayed": 5,
        }]),
    )
    session.queue("/group/team", _ok([{"rating": 2900, "league": 2}]))

    client = _make_client(session, sleep=sleeps.append)
    profile = client.resolve(name="Flaky", region="EU", race="Zerg")
    assert profile is not None
    assert profile.mmr == 2900
    # First-attempt back-off counted.
    assert len(sleeps) >= 1


def test_resolve_does_not_retry_4xx() -> None:
    """4xx is non-retryable. The client returns a stub immediately
    rather than burning the retry budget — and the search endpoint
    runs before season resolution, so a 4xx on search short-circuits
    the whole flow."""
    session = _StubSession()
    session.queue("/character/search", _bad(404))

    client = _make_client(session, retry_attempts=3)
    profile = client.resolve(name="NoSuch", region="US", race="Terran")
    assert profile is not None
    assert profile.mmr is None
    assert profile.confidence == 0.0
    # ``search`` was hit exactly once (no retry); season resolution
    # was never attempted because search short-circuited.
    paths = [c[0].rsplit("/", 1)[-1] for c in session.calls]
    assert paths.count("search") == 1
    assert paths.count("all") == 0


def test_resolve_handles_network_exception_with_partial_profile() -> None:
    """Connection error during search → fallback profile carrying just
    the name + caller's hints, never raises into the bridge."""
    import requests
    session = _StubSession()
    session.queue(
        "/season/list/all",
        requests.ConnectionError("dns_failed"),
    )
    session.queue(
        "/season/list/all",
        requests.ConnectionError("dns_failed"),
    )
    session.queue(
        "/character/search",
        requests.ConnectionError("dns_failed"),
    )
    session.queue(
        "/character/search",
        requests.ConnectionError("dns_failed"),
    )
    client = _make_client(session, retry_attempts=2)
    profile = client.resolve(name="Offline", region="EU", race="Zerg")
    assert profile is not None
    assert profile.name == "Offline"
    assert profile.region == "EU"
    assert profile.top_race == "Zerg"
    assert profile.mmr is None
    assert profile.confidence == 0.0


def test_resolve_returns_profile_when_team_fetch_fails() -> None:
    """Search succeeds, /group/team 502s through the retry budget. We
    surface the candidate's name + region but mark MMR unknown."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([{
            "character": {"id": 42, "name": "PartialP#42", "region": 1},
            "protossGamesPlayed": 100,
        }]),
    )
    session.queue("/group/team", _bad(502))
    session.queue("/group/team", _bad(502))
    client = _make_client(session, retry_attempts=2)
    profile = client.resolve(name="PartialP", region="US", race="Protoss")
    assert profile is not None
    assert profile.pulse_character_id == 42
    assert profile.region == "US"
    assert profile.mmr is None
    assert profile.league is None
    # Top race comes from the candidate-level counts when no team data
    # is available.
    assert profile.top_race == "Protoss"


def test_empty_name_returns_none() -> None:
    """Defensive: the bridge can call resolve with an empty name if
    the in-game opponent is a computer / unknown. We return None
    quickly without touching the network."""
    session = _StubSession()
    client = _make_client(session)
    assert client.resolve(name="", region="US", race="Zerg") is None
    assert client.resolve(name="   ", region="US", race="Zerg") is None
    assert session.calls == []


def test_cache_clear_drops_entries() -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok([]))
    client = _make_client(session)
    client.resolve(name="Foo", region="US", race="Zerg")
    assert client.cache_size() == 1
    client.clear_cache()
    assert client.cache_size() == 0


def test_defaults_match_expected_values() -> None:
    """Smoke check that the public defaults match what the prompt and
    legacy overlay expect."""
    assert DEFAULT_API_ROOT == "https://sc2pulse.nephest.com/sc2/api"
    assert DEFAULT_QUEUE == "LOTV_1V1"


# -------------- Pulse response shape variants (regression: every live
# lookup returned mmr=None confidence=0.0 because the parser only
# checked hit.character; modern Pulse nests it under hit.members[0]).


def test_resolve_handles_members_array_character_shape() -> None:
    """SC2Pulse modern shape: candidate's character lives at
    ``hit.members[0].character`` and race counts are on ``members[0]``.

    This is the shape every live ladder match was hitting in
    production — without ``_pick_hit_character``/``_pick_hit_member``
    the agent reported ``confidence=0.0 mmr=None`` for every opponent.
    """
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([
            {
                # No top-level `character` — character lives under members[0]
                "members": [
                    {
                        "character": {
                            "id": 7777,
                            "name": "JustChadding#5642",
                            "region": 1,  # US
                        },
                        "zergGamesPlayed": 0,
                        "protossGamesPlayed": 0,
                        "terranGamesPlayed": 220,
                        "randomGamesPlayed": 0,
                    }
                ],
            }
        ]),
    )
    session.queue(
        "/group/team",
        _ok([
            {
                "rating": 4500,
                "league": 5,  # Master
                "tier": 1,
                "wins": 120,
                "losses": 80,
                "members": [{
                    "zergGamesPlayed": 0,
                    "protossGamesPlayed": 0,
                    "terranGamesPlayed": 200,
                    "randomGamesPlayed": 0,
                }],
            }
        ]),
    )
    client = _make_client(session)
    profile = client.resolve(name="JustChadding", region="US", race="Terran")
    assert isinstance(profile, OpponentProfile)
    assert profile.name == "JustChadding"
    assert profile.mmr == 4500
    assert profile.region == "US"
    assert profile.league == "Master"
    assert profile.top_race == "Terran"
    assert profile.confidence > 0.5


def test_resolve_handles_members_object_character_shape() -> None:
    """Older Pulse shape: ``hit.members.character`` (single member, not
    an array). Both shapes must work."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([
            {
                "members": {
                    "character": {
                        "id": 1234,
                        "name": "Negod#9876",
                        "region": 1,
                    },
                    "zergGamesPlayed": 0,
                    "protossGamesPlayed": 0,
                    "terranGamesPlayed": 50,
                    "randomGamesPlayed": 0,
                },
            }
        ]),
    )
    session.queue(
        "/group/team",
        _ok([{"rating": 3200, "league": 4, "tier": 2, "wins": 10, "losses": 5}]),
    )
    client = _make_client(session)
    profile = client.resolve(name="Negod", region="US", race="Terran")
    assert profile is not None
    assert profile.mmr == 3200
    assert profile.name == "Negod"
    assert profile.league == "Diamond"
    assert profile.top_race == "Terran"


def test_resolve_does_not_use_main_race_to_break_identity_ties() -> None:
    """A player who usually plays Zerg can also queue as Terran."""
    session = _StubSession()
    session.queue(
        "/character/search",
        _ok([
            {
                "members": [{
                    "character": {
                        "id": 1, "name": "Maru#1111", "region": 1,
                    },
                    "zergGamesPlayed": 0,
                    "protossGamesPlayed": 0,
                    "terranGamesPlayed": 500,
                    "randomGamesPlayed": 0,
                }],
            },
            {
                "members": [{
                    "character": {
                        "id": 2, "name": "Maru#2222", "region": 1,
                    },
                    "zergGamesPlayed": 100,
                    "protossGamesPlayed": 0,
                    "terranGamesPlayed": 0,
                    "randomGamesPlayed": 0,
                }],
            },
        ]),
    )
    client = _make_client(session)
    profile = client.resolve(name="Maru", region="US", race="Terr")
    assert profile is not None
    assert profile.top_race == "Terran"
    assert profile.pulse_character_id is None and profile.battle_tag is None
    assert profile.mmr is None and profile.league is None
    assert profile.confidence == 0.0
    assert len(session.calls) == 1


def test_resolve_handles_top_level_character_shape_legacy() -> None:
    """Legacy shape with character at top level — must continue to
    work so we don't regress old responses."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([
            {
                "character": {
                    "id": 4242,
                    "name": "LegacyShape#0001",
                    "region": 2,  # EU
                },
                "zergGamesPlayed": 30,
                "protossGamesPlayed": 0,
                "terranGamesPlayed": 0,
                "randomGamesPlayed": 0,
            }
        ]),
    )
    session.queue("/group/team", _ok([{"rating": 4000, "league": 4}]))
    client = _make_client(session)
    profile = client.resolve(name="LegacyShape", region="EU", race="Zerg")
    assert profile is not None
    assert profile.mmr == 4000
    assert profile.region == "EU"


def test_resolve_strips_clan_tag_from_search_term() -> None:
    """An in-game name carrying a clan-tag prefix (``[oM]Cure``) must be
    searched on the bare account name — SC2Pulse indexes the de-tagged
    name, so the tagged term misses. Regression: live lookups for
    clan-tagged opponents returned confidence=0.0 / mmr=None."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([
            {
                "character": {"id": 55, "name": "Cure#1818", "region": 1},
                "terranGamesPlayed": 900,
            }
        ]),
    )
    session.queue("/group/team", _ok([{"rating": 6500, "league": 6}]))
    client = _make_client(session)
    profile = client.resolve(name="[oM]Cure", region="NA", race="Terran")
    assert profile is not None
    assert profile.mmr == 6500
    assert profile.name == "Cure"
    # The search endpoint was queried with the de-tagged term.
    search_calls = [
        params for (url, params) in session.calls if url.endswith("/character/search")
    ]
    assert search_calls and search_calls[0]["term"] == "Cure"


def test_resolve_accepts_na_region_alias() -> None:
    """The agent's region helper labels region 1 "NA"; SC2Pulse calls
    it "US". Passing "NA" must still apply the region filter so a
    same-name NA account beats an EU one."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue(
        "/character/search",
        _ok([
            {  # EU — should lose once the NA region hint applies
                "character": {"id": 1, "name": "Clone#0001", "region": 2},
                "terranGamesPlayed": 100,
            },
            {  # NA (region code 1) — should win on the region hint
                "character": {"id": 2, "name": "Clone#0002", "region": 1},
                "terranGamesPlayed": 100,
            },
        ]),
    )
    session.queue("/group/team", _ok([{"rating": 5200, "league": 5}]))
    client = _make_client(session)
    profile = client.resolve(name="Clone", region="NA", race="Terran")
    assert profile is not None
    assert profile.pulse_character_id == 2
    assert profile.region == "US"  # canonical Pulse label for code 1
    assert profile.mmr == 5200


def test_candidate_label_uses_picked_character_for_modern_shape() -> None:
    """Disambiguation hint (rendered as 'best guess — also: …') must
    surface the real battletag, not '? (?)'. The user-visible bug was
    'best guess — also: ? (?), ? (?)' on every match because the
    label helper read ``hit.character`` (empty in modern shape)."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    # Neither candidate is a confirmed match.
    session.queue(
        "/character/search",
        _ok([
            {
                "members": [{
                    "character": {
                        "id": 1, "name": "Player#1111", "region": 1,
                    },
                    "terranGamesPlayed": 100,
                }],
            },
            {
                "members": [{
                    "character": {
                        "id": 2, "name": "Player#2222", "region": 1,
                    },
                    "terranGamesPlayed": 100,
                }],
            },
        ]),
    )
    session.queue("/group/team", _ok([{"rating": 5000, "league": 5}]))
    client = _make_client(session)
    profile = client.resolve(name="Player", region="US", race="Terran")
    assert profile is not None
    assert profile.name == "Player"
    assert profile.mmr is None and profile.pulse_character_id is None
    assert len(session.calls) == 1
    # The alternative label should show a real name and region.
    assert profile.alternatives, "expected at least one alternative"
    label = profile.alternatives[0]
    assert label != "? (?)"
    assert "(US)" in label
    assert "Player" in label


def _current_team(rating: int, played: str, *, race: str = "terran", region: int = 1) -> dict:
    return {
        "rating": rating,
        "lastPlayed": played,
        "region": region,
        "league": 4,
        "members": [{f"{race}GamesPlayed": 20}],
    }


def test_resolve_uses_latest_rating_even_when_an_older_team_is_higher() -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    session.queue("/character/search", _ok([{
        "character": {"id": 1, "name": "Current#1", "region": 1},
    }]))
    session.queue("/group/team", _ok([
        _current_team(5500, "2026-10-01T10:00:00Z"),
        _current_team(4100, "2026-10-30T10:00:00Z"),
    ]))

    profile = _make_client(session).resolve(name="Current", region="NA")

    assert profile is not None
    assert profile.mmr == 4100


@pytest.mark.parametrize("race_hint, team_race", [("Terr", "terran"), ("Random", "random")])
def test_resolve_prefers_current_game_race_over_a_higher_other_race(
    race_hint: str, team_race: str,
) -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    session.queue("/character/search", _ok([{
        "character": {"id": 1, "name": "Offrace#1", "region": 1},
        "protossGamesPlayed": 500,
    }]))
    session.queue("/group/team", _ok([
        _current_team(5500, "2026-10-30T10:00:00Z", race="protoss"),
        _current_team(4000, "2026-10-29T10:00:00Z", race=team_race),
        _current_team(4300, "2026-10-31T10:00:00Z", race="zerg"),
    ]))

    profile = _make_client(session).resolve(name="Offrace", region="NA", race=race_hint)

    assert profile is not None
    assert profile.mmr == 4000
    assert profile.top_race == {"terran": "Terran", "random": "Random"}[team_race]


def test_resolve_withholds_rating_when_game_race_has_no_ladder() -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    session.queue("/character/search", _ok([{
        "character": {"id": 1, "name": "RandomMain#1", "region": 1},
    }]))
    session.queue("/group/team", _ok([
        _current_team(5500, "invalid-date", race="protoss"),
        _current_team(4200, "2026-10-30T10:00:00Z", race="random"),
    ]))

    profile = _make_client(session).resolve(name="RandomMain", region="NA", race="Terran")

    assert profile is not None
    assert profile.pulse_character_id == 1
    assert profile.mmr is None and profile.league is None
    assert profile.top_race == "Terran"


def test_resolve_uses_regional_season_and_rejects_cross_region_historical_peak() -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([
        {"battlenetId": 70, "region": 1},
        {"battlenetId": 54, "region": 5},
        {"battlenetId": 53, "region": 5},
    ]))
    session.queue("/character/search", _ok([{
        "character": {"id": 1, "name": "Regional#1", "region": 5},
    }]))
    session.queue("/group/team", _ok([
        _current_team(5900, "2026-10-31T10:00:00Z", region=1),
        _current_team(4100, "2026-10-30T10:00:00Z", region=5),
    ]))

    profile = _make_client(session).resolve(name="Regional", region="CN", race="Terran")

    assert profile is not None
    assert profile.mmr == 4100
    team_calls = [params for url, params in session.calls if url.endswith("/group/team")]
    assert team_calls[0]["season"] == "54"


def test_season_cache_refreshes_after_rollover(monkeypatch) -> None:
    now = [1000.0]
    monkeypatch.setattr("sc2tools_agent.live.pulse_lookup.time.monotonic", lambda: now[0])
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 69, "region": 1}]))
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    client = _make_client(session)

    assert client._ensure_season(1) == 69
    now[0] += 301.0
    assert client._ensure_season(1) == 70


def test_failed_season_fetch_does_not_disable_mmr_until_agent_restart() -> None:
    session = _StubSession()
    session.queue("/season/list/all", _bad(404))
    session.queue("/season/list/all", _ok([{"battlenetId": 70, "region": 1}]))
    client = _make_client(session)

    assert client._ensure_season(1) is None
    assert client._ensure_season(1) == 70


def test_live_string_regions_score_the_region_and_report_the_exact_toon() -> None:
    """Live SC2Pulse labels regions "US"/"EU" (not codes) and nests the
    character under ``members``. The region hint must still score, the
    profile reports the candidate's own server, and the chosen character
    yields the toon handle Battle.net stamps into replays."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56, "region": "EU"}]))
    session.queue(
        "/character/search",
        _ok([
            {  # Same name and race on another server, listed first.
                "members": {
                    "character": {"id": 1, "name": "Clone#0001", "region": "US", "realm": 1, "battlenetId": 111},
                    "terranGamesPlayed": 100,
                },
            },
            {
                "members": {
                    "character": {"id": 2, "name": "Clone#0002", "region": "EU", "realm": 1, "battlenetId": 2594743},
                    "terranGamesPlayed": 100,
                },
            },
        ]),
    )
    session.queue("/group/team", _ok([{"rating": 5200, "league": 5, "region": "EU"}]))
    client = _make_client(session)
    profile = client.resolve(name="Clone", region="EU", race="Terran")
    assert profile is not None
    assert profile.pulse_character_id == 2
    assert profile.region == "EU"
    assert profile.confidence == 1.0
    assert profile.toon_handle == "2-S2-1-2594743"
    assert profile.alternatives == ["Clone (US)"]
    assert profile.mmr == 5200


@pytest.mark.parametrize("character", [
    {"id": 3, "name": "Gap#3", "region": "EU", "battlenetId": 9},
    {"id": 3, "name": "Gap#3", "region": "EU", "realm": 0, "battlenetId": 9},
    {"id": 3, "name": "Gap#3", "region": "SEA", "realm": 1, "battlenetId": 9},
    {"id": 3, "name": "Gap#3", "region": "EU", "realm": "1", "battlenetId": "x9"},
    {"id": 3, "name": "Gap#3", "region": "EU", "realm": "²", "battlenetId": 9},
])
def test_toon_handle_needs_a_known_region_realm_and_battlenet_id(character) -> None:
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok([{"members": {"character": character}}]))
    session.queue("/group/team", _ok([]))
    profile = _make_client(session).resolve(name="Gap", region="EU", race="Zerg")
    assert profile is not None
    assert profile.pulse_character_id == (None if character["region"] == "SEA" else 3)
    assert profile.toon_handle is None


def _hit(cid: int, name: str, region: str, bnid: int, **games: int) -> dict:
    return {"members": {"character": {"id": cid, "name": name, "region": region, "realm": 1, "battlenetId": bnid}, **games}}


def test_a_same_server_namesake_on_another_race_keeps_the_pick_uncertain() -> None:
    """The live opponent may be off-racing. An exact namesake on the same
    server must stop the race bonus from making the pick certain, or its
    toon handle would be sent as the exact account."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok([
        _hit(1, "Bob#1", "US", 222, terranGamesPlayed=300),
        _hit(2, "Bob#2", "US", 333, zergGamesPlayed=300),
        _hit(3, "Bob#3", "EU", 444, terranGamesPlayed=300),
    ]))
    session.queue("/group/team", _ok([{"rating": 4100, "league": 4}]))
    profile = _make_client(session).resolve(name="Bob", region="NA", race="Terran")
    assert profile is not None and profile.pulse_character_id is None
    assert profile.mmr is None and profile.toon_handle is None
    assert profile.confidence == 0.0


def test_a_namesake_past_the_first_ten_hits_keeps_the_pick_uncertain() -> None:
    hits = [_hit(1, "Bob#1", "US", 222, terranGamesPlayed=300)]
    hits += [_hit(100 + i, f"Bobby{i}#1", "US", 500 + i, terranGamesPlayed=10) for i in range(10)]
    hits.append(_hit(2, "Bob#2", "US", 333, protossGamesPlayed=300))
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok(hits))
    session.queue("/group/team", _ok([{"rating": 4100, "league": 4}]))
    profile = _make_client(session).resolve(name="Bob", region="NA", race="Terran")
    assert profile is not None and profile.pulse_character_id is None
    assert profile.mmr is None and profile.toon_handle is None
    assert profile.confidence == 0.0


def test_the_only_exact_name_on_the_server_stays_certain_among_partial_and_foreign_hits() -> None:
    hits = [_hit(100 + i, f"Bobby{i}#1", "US", 500 + i, terranGamesPlayed=10) for i in range(12)]
    hits += [_hit(3, "Bob#3", "EU", 444, terranGamesPlayed=300), _hit(1, "Bob#1", "US", 222, terranGamesPlayed=300)]
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok(hits))
    session.queue("/group/team", _ok([{"rating": 4100, "league": 4}]))
    profile = _make_client(session).resolve(name="Bob", region="NA", race="Terran")
    assert profile is not None and profile.pulse_character_id == 1
    assert profile.confidence == 1.0
    assert profile.toon_handle == "1-S2-1-222"


def test_without_a_server_the_best_possible_match_is_a_best_guess() -> None:
    """The bridge gives a match on an unconfirmed server the same limit."""
    session = _StubSession()
    session.queue("/season/list/all", _ok([{"battlenetId": 56}]))
    session.queue("/character/search", _ok([_hit(1, "Bob#1", "US", 222, terranGamesPlayed=300)]))
    session.queue("/group/team", _ok([{"rating": 4100, "league": 4}]))
    profile = _make_client(session).resolve(name="Bob", region=None, race="Terran")
    assert profile is not None and profile.pulse_character_id == 1
    assert profile.confidence == _BEST_GUESS_CONFIDENCE < 1.0
