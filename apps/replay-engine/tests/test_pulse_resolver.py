"""Direct tests for ``core.pulse_resolver``: toon handle to SC2Pulse id.

The resolver asks SC2Pulse for the character with exactly the replay's
Battle.net handle before it ever searches by name. A barcode name is
shared by hundreds of accounts, so only the handle tells them apart.
These tests pin that order and what each kind of answer means:

  * a row with the same region, realm and battlenetId: resolved in one
    request, with no name search;
  * an empty list, or SC2Pulse's "group is empty" 404: a miss, with no
    name search;
  * an answer it cannot use (another 404, a 400, a body that is not
    JSON): the older name search still runs, unless the name is shared
    by too many characters to read one by one;
  * an outage (a 500, a 429 or a timeout every time) or a refusal (401,
    403): nothing more is asked for a minute, and it is no miss.

No test touches the network. ``FakePulse`` replaces the module's HTTP
function (``urllib.request.urlopen``), and a request it has no canned
reply for fails the test. Every name, handle and id below is made up.

Module: tests
"""
from __future__ import annotations

import http.client
import inspect
import io
import json
import os
import socket
import sys
import time
import urllib.error
from email.message import Message
from typing import Any, Dict, Iterator, List, Optional

import pytest

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from core import pulse_resolver

resolve = pulse_resolver.resolve_pulse_id_by_toon

API = pulse_resolver.PULSE_API_ROOT
RETRIES = pulse_resolver.HTTP_MAX_RETRIES
EXACT = "/group/character/full?toonHandle="
SEASONS = "/season/list/all"
SEARCH = "/character/search/advanced"

# A made-up player on the US server, realm 1.
TOON = "1-S2-1-4410021"
BNID = 4410021
NAME = "ExamplePlayer"
PULSE_ID = 880123
NAMESAKE_ID = 880999
SEASON = 61
SEARCH_PATH = f"{SEARCH}?season={SEASON}&region=US&queue=LOTV_1V1&name={NAME}&caseSensitive=true"

# A made-up barcode on the EU server.
BARCODE_TOON = "2-S2-1-7770042"
BARCODE_BNID = 7770042
BARCODE_NAME = "IIIIIIIIIIII"
BARCODE_PULSE_ID = 660077

# The same name on another character of the same server.
OTHER_TOON = "1-S2-1-4410022"

# How SC2Pulse says it knows no character with the handle asked for.
EMPTY_GROUP = {
    "type": "about:blank",
    "title": "Not Found",
    "status": 404,
    "detail": "Flattened character group is empty",
    "instance": "/sc2/api/group/character/full",
}


class Status:
    """An HTTP error reply: a status code and the body sent with it."""

    def __init__(self, code: int, body: Any = b"") -> None:
        self.code = code
        self.body = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")


# What it looks like when SC2Pulse is down, busy or refuses, and how often it is asked.
OUTAGES = [
    pytest.param(Status(500), RETRIES, id="500"),
    pytest.param(Status(503, b"<html>busy</html>"), RETRIES, id="503-with-a-page"),
    pytest.param(Status(429), RETRIES, id="429-every-time"),
    pytest.param(socket.timeout("timed out"), RETRIES, id="timeout"),
    pytest.param(urllib.error.URLError("unreachable"), RETRIES, id="network-error"),
    pytest.param(http.client.IncompleteRead(b"[{"), RETRIES, id="answer-breaks-off"),
    pytest.param(Status(401), 1, id="401"),
    pytest.param(Status(403, EMPTY_GROUP), 1, id="403"),
]


class FakePulse:
    """Stands in for ``urllib.request.urlopen`` with canned SC2Pulse replies.

    The reply is chosen by the first registered URL part found in the
    request URL. It can be a ``Status`` (an HTTP error), an exception
    (a transport failure), ``bytes`` (a raw 200 body) or any JSON value
    (a 200 JSON body). Several replies for one URL part are given in
    turn, and the last one repeats.
    """

    def __init__(self) -> None:
        self.routes: Dict[str, List[Any]] = {}
        self.urls: List[str] = []
        self.user_agents: List[Optional[str]] = []
        self.timeouts: List[Any] = []
        self.unrouted: List[str] = []

    def reply(self, url_part: str, *replies: Any) -> None:
        """Answer every request whose URL contains ``url_part``."""
        self.routes[url_part] = list(replies)

    def paths(self) -> List[str]:
        """The requested URLs without the API root, in request order."""
        return [url[len(API):] for url in self.urls]

    def __call__(self, request: Any, timeout: Any = None) -> io.BytesIO:
        url = request.full_url
        self.urls.append(url)
        self.user_agents.append(request.get_header("User-agent"))
        self.timeouts.append(timeout)
        for url_part, replies in self.routes.items():
            if url_part in url:
                return _send(url, replies.pop(0) if len(replies) > 1 else replies[0])
        self.unrouted.append(url)
        raise urllib.error.URLError("no canned reply")


def _send(url: str, reply: Any) -> io.BytesIO:
    """Turn one canned reply into what ``urlopen`` would do with it."""
    if isinstance(reply, Status):
        body = io.BytesIO(reply.body)
        raise urllib.error.HTTPError(url, reply.code, "simulated", Message(), body)
    if isinstance(reply, BaseException):
        raise reply
    return io.BytesIO(reply if isinstance(reply, bytes) else json.dumps(reply).encode("utf-8"))


@pytest.fixture(autouse=True)
def pulse(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakePulse]:
    """Every test gets a ``FakePulse`` and cold caches: no real request, no real wait."""
    fake = FakePulse()
    monkeypatch.setattr(pulse_resolver.urllib.request, "urlopen", fake)
    monkeypatch.setattr(pulse_resolver, "HTTP_RETRY_BACKOFF_BASE_SEC", 0.0)
    monkeypatch.delenv("SC2TOOLS_PULSE_NEG_CACHE_SEC", raising=False)
    pulse_resolver.clear_cache()
    yield fake
    pulse_resolver.clear_cache()
    assert fake.unrouted == [], f"requests with no canned reply: {fake.unrouted}"


def character_row(
    pulse_id: Any, *, battlenet_id: Any = BNID, region: Any = "US", realm: Any = 1,
) -> Dict[str, Any]:
    """One ``group/character/full`` row, shaped like SC2Pulse's."""
    return {
        "leagueMax": 5,
        "ratingMax": 4800,
        "totalGamesPlayed": 300,
        "members": {
            "character": {
                "realm": realm,
                "name": "ExamplePlayer#100",
                "id": pulse_id,
                "accountId": 7700001,
                "region": region,
                "battlenetId": battlenet_id,
            },
            "account": {"battleTag": "ExampleOwner#1000", "id": 7700001, "hidden": None},
            "raceGames": {"ZERG": 300},
        },
    }


def roster(pulse_id: int, region: str, battlenet_id: int, realm: int = 1) -> List[Dict[str, Any]]:
    """A ``character/<id>/teams`` answer: one team with one member."""
    character = {"id": pulse_id, "realm": realm, "region": region, "battlenetId": battlenet_id}
    return [{"members": [{"character": character}]}]


def teams_path(pulse_id: int) -> str:
    """The roster request the older flow makes for one namesake."""
    return f"/character/{pulse_id}/teams"


def route_name_search(fake: FakePulse, rosters: Dict[int, List[Dict[str, Any]]]) -> None:
    """Canned replies for the older flow: seasons, the name search, one roster per namesake."""
    fake.reply(SEASONS, [
        {"region": "EU", "battlenetId": SEASON + 5},
        {"region": "US", "battlenetId": SEASON},
        {"region": "US", "battlenetId": SEASON - 1},
    ])
    fake.reply(SEARCH, list(rosters))
    for candidate_id, teams in rosters.items():
        fake.reply(teams_path(candidate_id), teams)


# ---------- the exact lookup: found ----------

def test_exact_hit_resolves_in_one_request_without_name_search(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON]


def test_exact_request_uses_the_modules_user_agent_and_timeout(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    resolve(TOON, NAME)

    assert pulse.urls == [f"{API}/group/character/full?toonHandle={TOON}"]
    assert pulse.user_agents == [pulse_resolver.USER_AGENT]
    assert pulse.timeouts == [pulse_resolver.HTTP_TIMEOUT_SEC]


def test_barcode_resolves_exactly_without_name_search(pulse: FakePulse) -> None:
    row = character_row(BARCODE_PULSE_ID, battlenet_id=BARCODE_BNID, region="EU")
    pulse.reply(EXACT, [row])

    assert resolve(BARCODE_TOON, BARCODE_NAME) == str(BARCODE_PULSE_ID)
    assert pulse.paths() == [EXACT + BARCODE_TOON]


@pytest.mark.parametrize("name", [None, "", "   "])
def test_exact_hit_needs_no_display_name(pulse: FakePulse, name: Optional[str]) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    assert resolve(TOON, name) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON]


def test_exact_request_asks_for_the_canonical_handle(pulse: FakePulse) -> None:
    """Spaces, a lower-case ``s2`` and leading zeros never reach SC2Pulse."""
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    assert resolve(" 1-s2-01-04410021 ", NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON]


def test_exact_hit_is_picked_out_of_several_rows(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [
        character_row(NAMESAKE_ID, realm=2),
        "not a row",
        character_row(PULSE_ID),
        character_row(NAMESAKE_ID + 1),
    ])

    assert resolve(TOON, NAME) == str(PULSE_ID)


def test_exact_hit_accepts_numbers_sent_as_text(pulse: FakePulse) -> None:
    row = character_row(str(PULSE_ID), battlenet_id=str(BNID), region="us", realm="1")
    pulse.reply(EXACT, [row])

    assert resolve(TOON, NAME) == str(PULSE_ID)


def test_exact_hit_wins_over_a_namesake_the_name_search_would_accept(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])
    route_name_search(pulse, {NAMESAKE_ID: roster(NAMESAKE_ID, "US", BNID)})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON]


# ---------- the exact lookup: rows that are not the character ----------

@pytest.mark.parametrize("other", [
    pytest.param({"realm": 2}, id="another-realm"),
    pytest.param({"region": "EU"}, id="another-region"),
    pytest.param({"battlenet_id": BNID + 1}, id="another-id"),
])
def test_exact_row_for_another_character_is_ignored(
    pulse: FakePulse, other: Dict[str, Any],
) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID, **other)])
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) is None
    assert pulse.paths() == [EXACT + TOON]


@pytest.mark.parametrize("row", [
    pytest.param("not a row", id="text"),
    pytest.param(None, id="null"),
    pytest.param(["members"], id="list"),
    pytest.param({"members": None}, id="no-members"),
    pytest.param({"members": {"character": "ExamplePlayer"}}, id="character-is-text"),
    pytest.param(character_row(None), id="no-id"),
    pytest.param(character_row(True), id="boolean-id"),
    pytest.param(character_row(0), id="zero-id"),
    pytest.param(character_row(-PULSE_ID), id="negative-id"),
    pytest.param(character_row(PULSE_ID + 0.5), id="fractional-id"),
    pytest.param(character_row(PULSE_ID, realm=True), id="boolean-realm"),
    pytest.param(character_row(PULSE_ID, region=None), id="no-region"),
    pytest.param(character_row(PULSE_ID, battlenet_id=None), id="no-battlenet-id"),
])
def test_exact_row_without_a_usable_character_is_no_miss(pulse: FakePulse, row: Any) -> None:
    pulse.reply(EXACT, [character_row(NAMESAKE_ID, realm=2), row])
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON, SEASONS, SEARCH_PATH, teams_path(PULSE_ID)]


# ---------- the exact lookup: SC2Pulse knows no such character ----------

@pytest.mark.parametrize("exact_reply", [
    pytest.param([], id="empty-list"),
    pytest.param(Status(404, EMPTY_GROUP), id="group-is-empty-404"),
    pytest.param(Status(404, {"detail": "flattened character GROUP IS EMPTY"}), id="any-case"),
])
def test_exact_miss_is_a_miss_without_name_search(pulse: FakePulse, exact_reply: Any) -> None:
    pulse.reply(EXACT, exact_reply)
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) is None
    assert pulse.paths() == [EXACT + TOON]


def test_exact_miss_for_a_barcode_starts_no_request_per_namesake(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404, EMPTY_GROUP))

    assert resolve(BARCODE_TOON, BARCODE_NAME) is None
    assert pulse.paths() == [EXACT + BARCODE_TOON]


# ---------- the exact answer cannot be used: the older name search runs ----------

@pytest.mark.parametrize("exact_reply", [
    pytest.param(Status(404, b"<html>Not Found</html>"), id="404-with-a-page"),
    pytest.param(Status(404, {"detail": "No static resource"}), id="404-with-another-detail"),
    pytest.param(Status(404), id="404-with-no-body"),
    pytest.param(Status(400, EMPTY_GROUP), id="400"),
    pytest.param(b"<html>busy</html>", id="body-is-not-json"),
    pytest.param(b"", id="empty-body"),
    pytest.param({"members": {}}, id="json-object-not-a-list"),
])
def test_unusable_exact_answer_falls_back_to_the_name_search(
    pulse: FakePulse, exact_reply: Any,
) -> None:
    pulse.reply(EXACT, exact_reply)
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON, SEASONS, SEARCH_PATH, teams_path(PULSE_ID)]


def test_rate_limited_exact_request_is_retried_and_then_answers(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(429), [character_row(PULSE_ID)])

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths() == [EXACT + TOON] * 2


def test_barcode_falls_back_to_the_namesake_with_its_handle_and_never_to_a_team_mate(pulse: FakePulse) -> None:
    """A namesake that played 2v2 with the barcode lists the barcode's handle in its teams."""
    own = roster(BARCODE_PULSE_ID, "EU", BARCODE_BNID)
    namesake = roster(NAMESAKE_ID, "EU", BARCODE_BNID + 1)
    pulse.reply(EXACT, Status(404))
    pulse.reply(SEASONS, [{"region": "EU", "battlenetId": SEASON}])
    pulse.reply(SEARCH, [NAMESAKE_ID, BARCODE_PULSE_ID])
    pulse.reply(teams_path(NAMESAKE_ID), [{"members": own[0]["members"] + namesake[0]["members"]}])
    pulse.reply(teams_path(BARCODE_PULSE_ID), own)

    assert resolve(BARCODE_TOON, BARCODE_NAME) == str(BARCODE_PULSE_ID)


def test_name_search_never_reads_a_long_list_of_namesakes(pulse: FakePulse) -> None:
    """A barcode is shared by hundreds of characters: none is read, and the toon is not a miss."""
    namesakes = list(range(1, pulse_resolver.MAX_NAME_SEARCH_CANDIDATES + 2))
    found = [character_row(BARCODE_PULSE_ID, battlenet_id=BARCODE_BNID, region="EU")]
    pulse.reply(EXACT, Status(404), found)
    pulse.reply(SEASONS, [{"region": "EU", "battlenetId": SEASON}])
    pulse.reply(SEARCH, namesakes)

    assert resolve(BARCODE_TOON, BARCODE_NAME) is None
    assert not any("/teams" in path for path in pulse.paths())
    # Not remembered as a miss: the next replay asks for the exact handle again.
    assert resolve(BARCODE_TOON, BARCODE_NAME) == str(BARCODE_PULSE_ID)
    assert pulse.paths()[-1] == EXACT + BARCODE_TOON


def test_name_search_reads_every_namesake_up_to_the_limit(pulse: FakePulse) -> None:
    namesakes = list(range(1, pulse_resolver.MAX_NAME_SEARCH_CANDIDATES)) + [PULSE_ID]
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {cid: roster(cid, "US", BNID if cid == PULSE_ID else BNID + cid) for cid in namesakes})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths()[3:] == [teams_path(cid) for cid in namesakes]


def test_a_name_shared_by_too_many_is_searched_once_for_all_its_players(pulse: FakePulse) -> None:
    """The long list of namesakes is not downloaded again for each replay."""
    namesakes = list(range(1, pulse_resolver.MAX_NAME_SEARCH_CANDIDATES + 2))
    pulse.reply(EXACT, Status(404))
    pulse.reply(SEASONS, [{"region": "US", "battlenetId": SEASON}, {"region": "EU", "battlenetId": SEASON}])
    pulse.reply(SEARCH, namesakes)

    def searches() -> int:
        return sum(SEARCH in path for path in pulse.paths())

    assert [resolve(TOON, NAME), resolve(OTHER_TOON, NAME), resolve(TOON, NAME)] == [None] * 3
    assert searches() == 1
    assert pulse.paths().count(EXACT + TOON) == 2  # the exact handle is asked for every time
    assert resolve(BARCODE_TOON, NAME) is None  # another region is another search
    assert searches() == 2
    pulse_resolver._NEG_CACHE[pulse_resolver._crowded_key(1, NAME)] = 0.0  # the TTL has run out
    assert resolve(TOON, NAME) is None
    assert searches() == 3


# ---------- SC2Pulse is down, busy or refuses: nothing more is asked ----------

@pytest.mark.parametrize(("outage", "attempts"), OUTAGES)
def test_outage_ends_the_lookup_without_a_name_search(pulse: FakePulse, outage: Any, attempts: int) -> None:
    pulse.reply(EXACT, outage)

    assert resolve(TOON, NAME) is None
    assert resolve(OTHER_TOON, NAME) is None
    assert pulse.paths() == [EXACT + TOON] * attempts


def end_the_pause() -> None:
    """Move on to after the minute in which nothing is asked."""
    pulse_resolver._NEG_CACHE[pulse_resolver._OUTAGE_KEY] = 0.0


def test_outage_leaves_sc2pulse_alone_for_a_minute_and_is_no_miss(
    pulse: FakePulse, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SC2TOOLS_PULSE_NEG_CACHE_SEC", "0")  # misses are not kept, the pause is
    known, outage = [character_row(NAMESAKE_ID, battlenet_id=BNID + 1)], socket.timeout("timed out")
    pulse.reply(EXACT, known, *[outage] * RETRIES, [character_row(PULSE_ID)])
    assert resolve(OTHER_TOON, NAME) == str(NAMESAKE_ID)
    assert resolve(TOON, NAME) is None
    asked = len(pulse.urls)

    assert resolve(TOON, NAME) is None
    assert resolve(BARCODE_TOON, BARCODE_NAME, force_refresh=True) is None
    assert resolve(OTHER_TOON, NAME) == str(NAMESAKE_ID)  # what is known is still told
    assert len(pulse.urls) == asked
    paused_for = pulse_resolver._NEG_CACHE[pulse_resolver._OUTAGE_KEY] - time.time()
    assert 50 < paused_for <= 60
    end_the_pause()
    assert resolve(TOON, NAME) == str(PULSE_ID)


@pytest.mark.parametrize(("step", "answered"), [
    pytest.param(SEASONS, [], id="season-list"),
    pytest.param(SEARCH, [SEASONS], id="name-search"),
    pytest.param(teams_path(NAMESAKE_ID), [SEASONS, SEARCH_PATH], id="one-namesake"),
])
def test_outage_during_the_name_search_ends_it_and_is_not_cached(
    pulse: FakePulse, step: str, answered: List[str],
) -> None:
    pulse.reply(EXACT, Status(404), [character_row(PULSE_ID)])
    route_name_search(pulse, {NAMESAKE_ID: roster(NAMESAKE_ID, "US", BNID + 1), PULSE_ID: roster(PULSE_ID, "US", BNID)})
    pulse.reply(step, Status(500))

    assert resolve(TOON, NAME) is None
    paths = pulse.paths()
    assert paths[:-RETRIES] == [EXACT + TOON, *answered]
    assert all(step in path for path in paths[-RETRIES:])
    end_the_pause()
    assert resolve(TOON, NAME) == str(PULSE_ID)


# ---------- the older name search ----------

def test_name_search_resolves_the_candidate_with_the_handle(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {NAMESAKE_ID: roster(NAMESAKE_ID, "US", BNID + 1), PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths()[1:] == [
        SEASONS, SEARCH_PATH, teams_path(NAMESAKE_ID), teams_path(PULSE_ID),
    ]


def test_name_search_with_no_matching_candidate_is_a_cached_miss(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {
        1: roster(1, "US", BNID + 1), 2: roster(2, "EU", BNID), 3: roster(3, "US", BNID, realm=2),
    })

    assert resolve(TOON, NAME) is None
    requests_made = len(pulse.urls)
    assert resolve(TOON, NAME) is None
    assert len(pulse.urls) == requests_made


def test_name_search_with_no_namesake_is_a_cached_miss(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {})

    assert resolve(TOON, NAME) is None
    assert resolve(TOON, NAME) is None
    assert pulse.paths() == [EXACT + TOON, SEASONS, SEARCH_PATH]


def test_blank_name_after_an_unusable_exact_answer_is_a_cached_miss(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))

    assert resolve(TOON, "  ") is None
    assert resolve(TOON, "  ") is None
    assert pulse.paths() == [EXACT + TOON]


def test_name_search_reads_the_season_list_once_per_region(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert resolve(OTHER_TOON, NAME) is None
    assert pulse.paths().count(SEASONS) == 1


def test_name_search_skips_what_it_cannot_read_and_reads_numbers_sent_as_text(pulse: FakePulse) -> None:
    member = {"character": {"id": str(PULSE_ID), "realm": "1", "region": "us", "battlenetId": str(BNID)}}
    pulse.reply(EXACT, Status(404))
    pulse.reply(SEASONS, ["not a season", {"region": "US", "battlenetId": SEASON}])
    pulse.reply(SEARCH, [None, "not an id", NAMESAKE_ID, PULSE_ID])
    pulse.reply(teams_path(NAMESAKE_ID), {"members": [member]})
    pulse.reply(teams_path(PULSE_ID), ["not a team", {"members": ["not a member", {}, member]}, {"members": None}])

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert pulse.paths()[1:] == [
        SEASONS, SEARCH_PATH, teams_path(NAMESAKE_ID), teams_path(PULSE_ID),
    ]


def test_unreadable_season_list_is_not_cached(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    pulse.reply(SEASONS, {"seasons": []})

    assert resolve(TOON, NAME) is None
    assert resolve(TOON, NAME) is None
    assert pulse.paths().count(SEASONS) == 2


def test_name_search_quotes_the_name_and_trims_it(pulse: FakePulse) -> None:
    pulse.reply(EXACT, Status(404))
    route_name_search(pulse, {PULSE_ID: roster(PULSE_ID, "US", BNID)})

    assert resolve(TOON, " Two Words ") == str(PULSE_ID)
    assert "&name=Two%20Words&" in pulse.paths()[2]


def test_search_candidates_asks_nothing_without_a_name(pulse: FakePulse) -> None:
    candidates = pulse_resolver._search_candidates(
        name="", region=1, season_id=SEASON, fetch_json=pulse_resolver._default_fetch_json,
    )

    assert candidates == []
    assert pulse.urls == []


# ---------- caching ----------

def test_exact_hit_is_cached_for_the_process(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    assert [resolve(TOON, NAME), resolve(TOON, NAME)] == [str(PULSE_ID)] * 2
    assert len(pulse.urls) == 1


def test_exact_miss_is_cached_until_its_ttl_runs_out(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [])

    assert resolve(TOON, NAME) is None
    assert resolve(TOON, NAME) is None
    assert len(pulse.urls) == 1
    pulse_resolver._NEG_CACHE[TOON] = 0.0  # the TTL has run out
    assert resolve(TOON, NAME) is None
    assert len(pulse.urls) == 2


def test_exact_miss_is_not_cached_when_the_ttl_is_zero(
    pulse: FakePulse, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SC2TOOLS_PULSE_NEG_CACHE_SEC", "0")
    pulse.reply(EXACT, Status(404, EMPTY_GROUP))

    assert resolve(TOON, NAME) is None
    assert resolve(TOON, NAME) is None
    assert len(pulse.urls) == 2


def test_force_refresh_asks_again_and_replaces_a_cached_miss(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [], [character_row(PULSE_ID)])

    assert resolve(TOON, NAME) is None
    assert resolve(TOON, NAME, force_refresh=True) == str(PULSE_ID)
    assert TOON not in pulse_resolver._NEG_CACHE
    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert len(pulse.urls) == 2


def test_force_refresh_asks_again_despite_a_cached_hit(pulse: FakePulse) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)], [character_row(NAMESAKE_ID)])

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert resolve(TOON, NAME, force_refresh=True) == str(NAMESAKE_ID)
    assert resolve(TOON, NAME) == str(NAMESAKE_ID)
    assert len(pulse.urls) == 2


def test_cache_is_kept_per_raw_handle(pulse: FakePulse) -> None:
    pulse.reply(EXACT + TOON, [character_row(PULSE_ID)])
    pulse.reply(EXACT + BARCODE_TOON, [])

    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert resolve(BARCODE_TOON, BARCODE_NAME) is None
    assert resolve(TOON, NAME) == str(PULSE_ID)
    assert resolve(BARCODE_TOON, BARCODE_NAME) is None
    assert pulse.paths() == [EXACT + TOON, EXACT + BARCODE_TOON]


@pytest.mark.parametrize("raw", ["soon", "-5", " "])
def test_negative_cache_ttl_falls_back_to_the_default(
    monkeypatch: pytest.MonkeyPatch, raw: str,
) -> None:
    monkeypatch.setenv("SC2TOOLS_PULSE_NEG_CACHE_SEC", raw)

    assert pulse_resolver._neg_cache_ttl_sec() == pulse_resolver.DEFAULT_NEG_CACHE_SEC


# ---------- what callers rely on ----------

def test_public_signature_is_what_the_agent_calls() -> None:
    """``replay_pipeline`` calls ``resolve_pulse_id_by_toon(handle, name)``."""
    parameters = inspect.signature(resolve).parameters

    assert list(parameters) == ["toon", "opp_name", "fetch_json", "force_refresh"]
    assert parameters["opp_name"].kind is inspect.Parameter.POSITIONAL_OR_KEYWORD
    assert parameters["fetch_json"].kind is inspect.Parameter.KEYWORD_ONLY
    assert parameters["fetch_json"].default is pulse_resolver._default_fetch_json
    assert parameters["force_refresh"].default is False
    assert pulse_resolver.__all__ == [
        "parse_toon_handle", "resolve_pulse_id_by_toon", "clear_cache",
        "PULSE_API_ROOT", "QUEUE_1V1", "REGION_CODE_TO_NAME",
    ]


# ---------- handles that are never asked about ----------

@pytest.mark.parametrize("toon", [
    None, "", "garbage", "1-S1-1-4410021", "9-S2-1-4410021", "1-S2-x-4410021", "1-S2-1-0",
])
def test_malformed_handle_never_reaches_sc2pulse(pulse: FakePulse, toon: Optional[str]) -> None:
    assert resolve(toon, NAME) is None
    assert pulse.urls == []


def test_parse_toon_handle_splits_region_realm_and_battlenet_id() -> None:
    assert pulse_resolver.parse_toon_handle(TOON) == (1, 1, BNID)
    assert pulse_resolver.parse_toon_handle(BARCODE_TOON) == (2, 1, BARCODE_BNID)
    assert pulse_resolver.parse_toon_handle("1-S1-1-4410021") is None


# ---------- the pieces, on their own ----------

def test_resolve_exact_tells_found_not_found_and_failed_apart() -> None:
    parsed = (1, 1, BNID)
    asked: List[str] = []

    def found(url: str) -> Any:
        asked.append(url)
        return [character_row(PULSE_ID)]

    assert pulse_resolver._resolve_exact(parsed, found) == (True, str(PULSE_ID))
    assert asked == [API + EXACT + TOON]
    assert pulse_resolver._resolve_exact(parsed, lambda url: []) == pulse_resolver._EXACT_NOT_FOUND
    assert pulse_resolver._resolve_exact(parsed, lambda url: None) == pulse_resolver._EXACT_FAILED
    assert pulse_resolver._resolve_exact(parsed, lambda url: {}) == pulse_resolver._EXACT_FAILED
    assert pulse_resolver._EXACT_NOT_FOUND != pulse_resolver._EXACT_FAILED


def test_injected_fetch_json_answers_instead_of_the_network(pulse: FakePulse) -> None:
    asked: List[str] = []

    def fetch_json(url: str) -> Any:
        asked.append(url)
        return [character_row(PULSE_ID)]

    assert resolve(TOON, NAME, fetch_json=fetch_json) == str(PULSE_ID)
    assert asked == [API + EXACT + TOON]
    assert pulse.urls == []


def test_injected_fetch_json_returning_none_falls_back_to_the_name_search(pulse: FakePulse) -> None:
    answers: Dict[str, Any] = {
        EXACT: None,
        SEASONS: [{"region": "US", "battlenetId": SEASON}],
        SEARCH: [PULSE_ID],
        teams_path(PULSE_ID): roster(PULSE_ID, "US", BNID),
    }
    asked: List[str] = []

    def fetch_json(url: str) -> Any:
        asked.append(url[len(API):])
        return next(answer for part, answer in answers.items() if part in url)

    assert resolve(TOON, NAME, fetch_json=fetch_json) == str(PULSE_ID)
    assert asked == [EXACT + TOON, SEASONS, SEARCH_PATH, teams_path(PULSE_ID)]
    assert pulse.urls == []


@pytest.mark.parametrize("reply", [
    pytest.param(Status(404), id="404-no-body"),
    pytest.param(Status(404, b"<html>Not Found</html>"), id="404-page"),
    pytest.param(Status(404, b"\xff\xfe\x00"), id="404-not-text"),
    pytest.param(Status(404, []), id="404-json-list"),
    pytest.param(Status(404, {"title": "Not Found"}), id="404-no-detail"),
    pytest.param(Status(404, {"detail": None}), id="404-null-detail"),
    pytest.param(Status(404, {"detail": ["group is empty"]}), id="404-detail-not-text"),
    pytest.param(Status(404, {"detail": "No static resource"}), id="404-other-detail"),
    pytest.param(Status(400, EMPTY_GROUP), id="400-with-the-wording"),
])
def test_default_fetcher_reads_every_other_client_error_as_unusable(
    pulse: FakePulse, reply: Status,
) -> None:
    pulse.reply(EXACT, reply)

    assert pulse_resolver._default_fetch_json(API + EXACT + TOON) is None
    assert len(pulse.urls) == 1


@pytest.mark.parametrize(("outage", "attempts"), [
    *OUTAGES, pytest.param(Status(500, EMPTY_GROUP), RETRIES, id="500-with-the-wording"),
])
def test_default_fetcher_raises_once_every_attempt_has_failed(pulse: FakePulse, outage: Any, attempts: int) -> None:
    pulse.reply(EXACT, outage)

    with pytest.raises(pulse_resolver.PulseUnavailable) as caught:
        pulse_resolver._default_fetch_json(API + EXACT + TOON)
    assert len(pulse.urls) == attempts
    assert TOON not in str(caught.value)


# ---------- what is printed ----------

def test_exact_hit_prints_the_id_and_nothing_that_names_the_player(
    pulse: FakePulse, capsys: pytest.CaptureFixture[str],
) -> None:
    pulse.reply(EXACT, [character_row(PULSE_ID)])

    resolve(TOON, NAME)

    printed = capsys.readouterr()
    assert f"pulse_id {PULSE_ID}" in printed.out
    assert printed.err == ""
    for private in (NAME, TOON, str(BNID)):
        assert private not in printed.out


def test_failed_requests_print_the_path_and_never_the_query(
    pulse: FakePulse, capsys: pytest.CaptureFixture[str],
) -> None:
    pulse.reply(EXACT, Status(404), Status(500))
    pulse.reply(SEASONS, [{"region": "US", "battlenetId": SEASON}])
    pulse.reply(SEARCH, Status(400))

    assert resolve(TOON, NAME) is None
    assert resolve(OTHER_TOON, NAME) is None

    printed = capsys.readouterr()
    assert printed.err.count(f"{API}/group/character/full:") == 2
    assert f"{API}{SEARCH}:" in printed.err
    assert "gave up after" in printed.err
    for private in (NAME, TOON, str(BNID), OTHER_TOON, "?"):
        assert private not in printed.out + printed.err


def test_hash_name_hides_the_name_and_is_stable() -> None:
    hashed = pulse_resolver._hash_name(NAME)

    assert hashed == pulse_resolver._hash_name(NAME)
    assert hashed != pulse_resolver._hash_name(BARCODE_NAME)
    assert NAME not in hashed
    assert pulse_resolver._hash_name("") == "empty"
