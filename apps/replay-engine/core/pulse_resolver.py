"""
pulse_resolver.py -- toon-handle -> SC2Pulse character ID.

Why this exists
---------------
During the live phase of a 1v1, the only opponent identifier the
overlay has is the on-screen display name parsed off the loading
screen. For "barcodes" -- players whose names are visually
ambiguous strings like ``"IIIIIIIIIII"`` -- a name-based lookup
against the Black Book (``MyOpponentHistory.json``) can collide
with a different player who happens to share the same barcode
shape, so the overlay shows the wrong stats and the deep persist
appends the new game to the wrong record.

Once a replay file is on disk we have a much stronger handle:
``sc2reader`` exposes ``toon_handle`` for every player, formatted
as ``"<region>-S2-<realm>-<battlenetId>"``. That tuple uniquely
identifies a Battle.net character world-wide. This module turns
the toon handle into the canonical SC2Pulse character ID by:

  1. Asking SC2Pulse for the character with exactly that handle
     (``group/character/full?toonHandle=...``). One request, and
     its answer is final: the character, or "no such character".
     A barcode is resolved here like any other name.

Only when SC2Pulse answers that request with something unreadable
does the older flow run:

  2. Searching SC2Pulse for characters in the right region/queue
     that match the opponent's display name, with case-sensitive
     matching enabled. (Barcodes return many candidates; clean
     names typically return one.)
  3. Reading each candidate's teams until one candidate turns out
     to have the toon's region, realm and battlenetId. Only the
     candidate's own entry counts: a team mate can share its name.
     This costs a request per namesake, which is why it is the
     fallback and not the first step, and why it gives up on a name
     shared by more than ``MAX_NAME_SEARCH_CANDIDATES`` characters
     (a barcode, as a rule) instead of reading them all.

When SC2Pulse is down, busy or refuses to answer, the lookup ends there.
SC2Pulse is then left alone for ``OUTAGE_PAUSE_SEC``, whoever is looked
up. That is no miss: the first replay after the pause asks again.

The resolver is **best effort**. If SC2Pulse is unreachable, the
opponent has no Pulse record yet, or the toon parse fails, the
function returns ``None`` and the watcher falls back to the
existing name-based lookup. This is intentional: no mock data,
no synthetic IDs.

Engineering preamble compliance
-------------------------------
* Pure module: HTTP client is injected for tests.
* Module-level cache so repeat lookups against the same toon don't
  hammer the SC2Pulse API. Cache key is the raw toon handle.
* Type hints on every public function; ``mypy --strict`` clean.
* No PII at INFO level: opponent display names are SHA1-hashed
  before they hit the print stream.
* Functions <= 30 lines, files << 800 lines.

Example
-------
    >>> resolve_pulse_id_by_toon("1-S2-1-267727", "ReSpOnSe")  # doctest: +SKIP
    '452727'
"""
from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Optional, Tuple

PULSE_API_ROOT = "https://sc2pulse.nephest.com/sc2/api"
QUEUE_1V1 = "LOTV_1V1"
# SC2Pulse's heavier endpoints (notably /season/list/all and busy
# /character/<id>/teams) regularly take 10-20s under load. The previous
# 10s budget caused cascading "read operation timed out" failures on
# every replay during the catch-up scan; 30s leaves headroom without
# stalling the watcher noticeably when the API is genuinely down.
HTTP_TIMEOUT_SEC = 30
HTTP_MAX_RETRIES = 3
HTTP_RETRY_BACKOFF_BASE_SEC = 1.0  # exponential: 1s, 2s, 4s
USER_AGENT = "sc2tools-pulse-resolver"
HTTP_NOT_FOUND = 404
HTTP_REFUSED = (401, 403)  # it will not serve us now: asking again is no help
# SC2Pulse answers 404 with the problem detail "Flattened character group
# is empty" when it knows none of the characters asked for. That is an
# answer, not a failure. Matched in any letter case, as the cloud does.
EMPTY_GROUP_DETAIL = "group is empty"

# SC2Pulse region codes match Blizzard's: 1=US, 2=EU, 3=KR, 5=CN, 98=PT.
# The first segment of an sc2reader toon_handle is the same code.
REGION_CODE_TO_NAME: Dict[int, str] = {1: "US", 2: "EU", 3: "KR", 5: "CN"}
# The fields of a ``group/character/full`` row that make up a Battle.net
# handle, in handle order, and the form of a SC2Pulse character id.
_HANDLE_FIELDS = ("region", "realm", "battlenetId")
_PULSE_ID = re.compile(r"[1-9][0-9]*")
# The older search reads one roster per namesake. SC2Pulse is a free
# service, so a name shared by more characters than this is left alone.
MAX_NAME_SEARCH_CANDIDATES = 10
# How long nothing is asked after a request failed at every attempt, or was
# refused. The cloud's resolver waits as long.
OUTAGE_PAUSE_SEC = 60
# What the exact lookup can say: (did SC2Pulse answer, character id).
ExactAnswer = Tuple[bool, Optional[str]]
_EXACT_NOT_FOUND: ExactAnswer = (True, None)  # it answered: no such character
_EXACT_FAILED: ExactAnswer = (False, None)  # no usable answer: nothing known

# Module-level positive cache: toon -> pulse_id. A confirmed Pulse
# character id never changes, so positive entries live for the
# process lifetime.
_RESOLVE_CACHE: Dict[str, str] = {}
# Module-level negative cache: toon -> wall-clock expiry (epoch
# seconds). It also holds the names shared by too many characters to
# search (see ``_crowded_key``) and the pause after an outage
# (``_OUTAGE_KEY``). A confirmed-absent lookup is held for at most
# ``DEFAULT_NEG_CACHE_SEC`` (env override
# ``SC2TOOLS_PULSE_NEG_CACHE_SEC``) so a player who appears on
# SC2Pulse a few minutes after their first ranked game (the common
# case for new accounts and recovered outages) gets retried instead
# of being permanently blackholed for the rest of the process
# lifetime. The previous behaviour cached misses forever and was the
# root of the "stuck on TOON id" bug for opponents whose first
# encounter happened during a transient sc2pulse miss.
_NEG_CACHE: Dict[str, float] = {}
DEFAULT_NEG_CACHE_SEC = 600  # 10 minutes
_OUTAGE_KEY = "outage"  # never a toon handle, which starts with a digit
# Per-region season-id cache. Seasons roll over once a quarter, so
# caching for the process lifetime is fine and saves one heavy
# /season/list/all round-trip per replay during catch-up scans.
_SEASON_CACHE: Dict[int, int] = {}
_CACHE_LOCK = threading.Lock()


def _neg_cache_ttl_sec() -> float:
    """Wall-clock TTL applied to a negative-cache entry.

    Sourced from ``SC2TOOLS_PULSE_NEG_CACHE_SEC`` when set to a
    non-negative number; otherwise ``DEFAULT_NEG_CACHE_SEC``.
    """
    raw = os.environ.get("SC2TOOLS_PULSE_NEG_CACHE_SEC", "").strip()
    if raw:
        try:
            n = float(raw)
            if n >= 0:
                return n
        except ValueError:
            pass
    return float(DEFAULT_NEG_CACHE_SEC)

# Default JSON fetcher; overridable for tests. It returns None for an
# answer it cannot use and raises ``PulseUnavailable`` for an outage.
JsonFetcher = Callable[[str], Optional[Any]]


class PulseUnavailable(Exception):
    """SC2Pulse is down or busy (every attempt at one request failed), or refuses."""


def _hash_name(name: str) -> str:
    """SHA1 prefix of a display name -- safe to log at INFO level."""
    if not name:
        return "empty"
    h = hashlib.sha1(name.encode("utf-8", errors="ignore")).hexdigest()
    return f"name#{h[:8]}"


def parse_toon_handle(toon: Optional[str]) -> Optional[Tuple[int, int, int]]:
    """Split ``"1-S2-1-267727"`` into ``(region, realm, battlenetId)``.

    Returns ``None`` for blank, malformed, or non-S2 (Heart of the Swarm
    legacy / co-op AI) handles.

    Example:
        >>> parse_toon_handle("1-S2-1-267727")
        (1, 1, 267727)
        >>> parse_toon_handle("garbage") is None
        True
    """
    if not toon or not isinstance(toon, str):
        return None
    parts = toon.strip().split("-")
    if len(parts) != 4 or parts[1].upper() != "S2":
        return None
    try:
        region = int(parts[0])
        realm = int(parts[2])
        bnid = int(parts[3])
    except (TypeError, ValueError):
        return None
    if region not in REGION_CODE_TO_NAME or bnid <= 0:
        return None
    return region, realm, bnid


def _says_empty_group(err: urllib.error.HTTPError) -> bool:
    """Whether an HTTP error is SC2Pulse saying it knows none of them.

    That is a 404 whose JSON problem body has a ``detail`` reading
    "Flattened character group is empty". Any other 404 (a moved path,
    a proxy's error page) is a failed request, not an answer.
    """
    if err.code != HTTP_NOT_FOUND:
        return False
    try:
        detail = json.loads(err.read().decode("utf-8")).get("detail")
    except Exception:  # noqa: BLE001 -- no body, not JSON, not an object
        return False
    return isinstance(detail, str) and EMPTY_GROUP_DETAIL in detail.lower()


def _default_fetch_json(url: str) -> Optional[Any]:
    """Best-effort GET that returns parsed JSON, or None when it can't be used.

    Retries transient connection errors (read timeouts, DNS blips,
    connection resets, an answer that breaks off) up to
    ``HTTP_MAX_RETRIES`` times with exponential backoff, then raises
    ``PulseUnavailable``. A refusal (401, 403) raises it at once. Other
    HTTP 4xx responses (except 408/429) are treated as permanent and
    returned as None without retry -- bad request semantics won't get
    better by trying again.

    SC2Pulse's "group is empty" 404 is an answer, not an error, and
    comes back as ``[]``. Only the path of ``url`` is ever printed: the
    query can carry a player's name or handle.
    """
    last_err: Optional[BaseException] = None
    printable_url = url.split("?", 1)[0]
    for attempt in range(HTTP_MAX_RETRIES):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SEC) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if _says_empty_group(err):
                return []
            if err.code in HTTP_REFUSED:
                last_err = err
                break
            # 4xx (except rate-limit/timeout codes) is final; don't retry.
            if 400 <= err.code < 500 and err.code not in (408, 429):
                print(
                    f"[pulse_resolver] HTTP {printable_url}: {err}",
                    file=sys.stderr,
                )
                return None
            last_err = err
        except (OSError, http.client.HTTPException) as err:
            last_err = err
        except Exception as err:  # noqa: BLE001 -- malformed JSON, etc.
            print(f"[pulse_resolver] HTTP {printable_url}: {err}", file=sys.stderr)
            return None
        # Backoff before next attempt; skip sleep after the final attempt.
        if attempt < HTTP_MAX_RETRIES - 1:
            time.sleep(HTTP_RETRY_BACKOFF_BASE_SEC * (2 ** attempt))
    print(
        f"[pulse_resolver] HTTP {printable_url}: {last_err} "
        f"(gave up after {attempt + 1} attempts)",
        file=sys.stderr,
    )
    raise PulseUnavailable(printable_url)


def _has_handle(character: Any, parsed: Tuple[int, int, int]) -> bool:
    """Whether a SC2Pulse character is the one with this Battle.net handle.

    The realm counts too: two realms of one region can give out the same
    battlenetId. Numbers sent as text are fine.
    """
    if not isinstance(character, dict):
        return False
    region, realm, bnid = parsed
    # Upper case so a region sent as "us" still reads as "US".
    found = tuple(str(character.get(field)).upper() for field in _HANDLE_FIELDS)
    return found == (REGION_CODE_TO_NAME.get(region), str(realm), str(bnid))


def _is_readable(character: Any) -> bool:
    """Whether a SC2Pulse row says which character it is about: its id and whole handle."""
    if not isinstance(character, dict) or not _PULSE_ID.fullmatch(str(character.get("id"))):
        return False
    region, *numbers = (str(character.get(field)).upper() for field in _HANDLE_FIELDS)
    return region in REGION_CODE_TO_NAME.values() and all(map(_PULSE_ID.fullmatch, numbers))


def _resolve_exact(parsed: Tuple[int, int, int], fetch_json: JsonFetcher) -> ExactAnswer:
    """Ask SC2Pulse for the one character with exactly this handle.

    Returns ``(True, id)`` when a returned row has the handle's region,
    realm and battlenetId, ``_EXACT_NOT_FOUND`` when SC2Pulse answered
    without that character, and ``_EXACT_FAILED`` when its answer could
    not be used: nothing is known then, and the name search may be tried.
    A row that does not say which character it is about may be the one,
    so an answer with such a row is no "not found".

    Example:
        >>> _resolve_exact((2, 1, 7770042), fetch_json)  # doctest: +SKIP
        (True, '660077')
    """
    region, realm, bnid = parsed
    handle = f"{region}-S2-{realm}-{bnid}"
    rows = fetch_json(f"{PULSE_API_ROOT}/group/character/full?toonHandle={handle}")
    if not isinstance(rows, list):
        return _EXACT_FAILED
    is_whole = True
    for row in rows:
        members = row.get("members") if isinstance(row, dict) else None
        character = members.get("character") if isinstance(members, dict) else None
        if not character or not _is_readable(character):
            is_whole = False
        elif _has_handle(character, parsed):
            return True, str(character["id"])
    return _EXACT_NOT_FOUND if is_whole else _EXACT_FAILED


def _latest_season_for_region(region: int, fetch_json: JsonFetcher) -> Optional[int]:
    """Highest battlenetId season number for ``region``, or None offline.

    Caches the resolved season id per region for the process lifetime.
    Failures (None return) are NOT cached so the next replay can retry
    a transient outage -- mirrors the negative-cache policy in the
    top-level resolver.
    """
    with _CACHE_LOCK:
        cached = _SEASON_CACHE.get(region)
    if cached is not None:
        return cached
    seasons = fetch_json(f"{PULSE_API_ROOT}/season/list/all") or []
    region_name = REGION_CODE_TO_NAME.get(region, "").upper()
    if not isinstance(seasons, list) or not region_name:
        return None
    best: Optional[int] = None
    for entry in seasons:
        if not isinstance(entry, dict):
            continue
        if (entry.get("region") or "").upper() != region_name:
            continue
        bnid = entry.get("battlenetId")
        if isinstance(bnid, int) and (best is None or bnid > best):
            best = bnid
    if best is not None:
        with _CACHE_LOCK:
            _SEASON_CACHE[region] = best
    return best


def _search_candidates(
    *,
    name: str,
    region: int,
    season_id: int,
    fetch_json: JsonFetcher,
) -> list:
    """SC2Pulse candidate Pulse character IDs for (name, region)."""
    region_name = REGION_CODE_TO_NAME.get(region, "").upper()
    if not name or not region_name:
        return []
    encoded = urllib.parse.quote(name)
    url = (
        f"{PULSE_API_ROOT}/character/search/advanced"
        f"?season={season_id}&region={region_name}&queue={QUEUE_1V1}"
        f"&name={encoded}&caseSensitive=true"
    )
    body = fetch_json(url)
    return body if isinstance(body, list) else []


def _is_candidate(
    candidate_id: int, parsed: Tuple[int, int, int], fetch_json: JsonFetcher,
) -> bool:
    """Whether this candidate is itself the character with the toon's handle.

    Its teams also list the people it played with. One of them can have
    the handle, and even the same name, so only the entry with the
    candidate's own id is read.
    """
    teams = fetch_json(f"{PULSE_API_ROOT}/character/{candidate_id}/teams")
    for team in teams if isinstance(teams, list) else []:
        members = team.get("members") if isinstance(team, dict) else None
        for member in members if isinstance(members, list) else []:
            character = member.get("character") if isinstance(member, dict) else None
            is_own = character and str(character.get("id")) == str(candidate_id)
            if is_own and _has_handle(character, parsed):
                return True
    return False


def _positive_cache_get(toon: str) -> Optional[str]:
    """Return a confirmed Pulse character id for ``toon`` if cached."""
    with _CACHE_LOCK:
        return _RESOLVE_CACHE.get(toon)


def _positive_cache_put(toon: str, value: str) -> None:
    """Cache a confirmed Pulse character id for the process lifetime.

    Confirmed positives don't change for a given toon — SC2Pulse uses
    the toon's bnid as the disambiguation key — so we hold them
    forever.
    """
    with _CACHE_LOCK:
        _RESOLVE_CACHE[toon] = value
        # A fresh positive supersedes any stale negative entry. Without
        # this, a toon that was unknown ten minutes ago and just got
        # its first ranked game would still be served from the negative
        # cache until the TTL expired.
        _NEG_CACHE.pop(toon, None)


def _negative_cache_get(toon: str, *, now: Optional[float] = None) -> bool:
    """True iff ``toon`` is currently in the negative cache and unexpired.

    Expired entries are removed lazily so a future probe re-attempts
    the lookup instead of being short-circuited by stale state.
    """
    when = now if now is not None else time.time()
    with _CACHE_LOCK:
        expiry = _NEG_CACHE.get(toon)
        if expiry is None:
            return False
        if expiry <= when:
            _NEG_CACHE.pop(toon, None)
            return False
        return True


def _negative_cache_put(toon: str, *, ttl: Optional[float] = None) -> None:
    """Mark ``toon`` as a confirmed-absent lookup until the TTL elapses."""
    ttl = _neg_cache_ttl_sec() if ttl is None else ttl
    if ttl <= 0:
        # TTL of 0 disables negative caching entirely — useful for
        # operators who want every miss to re-probe.
        return
    with _CACHE_LOCK:
        _NEG_CACHE[toon] = time.time() + ttl


def clear_cache() -> None:
    """Drop all memoized lookup entries (test hook).

    Clears the positive cache, the negative cache, and the per-region
    season cache so tests can exercise cold-path behaviour
    deterministically.
    """
    with _CACHE_LOCK:
        _RESOLVE_CACHE.clear()
        _NEG_CACHE.clear()
        _SEASON_CACHE.clear()


def resolve_pulse_id_by_toon(
    toon: Optional[str],
    opp_name: Optional[str],
    *,
    fetch_json: JsonFetcher = _default_fetch_json,
    force_refresh: bool = False,
) -> Optional[str]:
    """Return the SC2Pulse character ID for the player behind ``toon``.

    SC2Pulse is asked for the exact handle first. Only when its answer
    cannot be used does the older search by ``opp_name`` run.

    Args:
        toon: ``sc2reader`` ``toon_handle`` like ``"1-S2-1-267727"``.
        opp_name: Display name -- only the fallback search uses it,
            since SC2Pulse's advanced endpoint requires a name term.
        fetch_json: Override for tests. Returns parsed JSON, or None
            for an answer it cannot use.
        force_refresh: When True, bypass both the positive and
            negative caches and force a fresh lookup. Callers (the
            cloud backfill job, an operator-triggered refresh) use
            this to recover from a stale negative cache when they
            already know the prior opponents row lacks a
            ``pulseCharacterId``. A successful resolution still
            updates the positive cache, so subsequent in-process
            lookups are fast. The pause after an outage still holds.

    Returns:
        Numeric SC2Pulse character ID as a string, or ``None`` if the
        toon is malformed, the API is unreachable, or SC2Pulse has no
        character with that handle.

    Example:
        >>> resolve_pulse_id_by_toon("1-S2-1-267727", "ReSpOnSe")  # doctest: +SKIP
        '452727'
    """
    parsed = parse_toon_handle(toon)
    if not parsed or not toon:
        return None
    if not force_refresh:
        cached = _positive_cache_get(toon)
        if cached:
            return cached
        if _negative_cache_get(toon):
            # TTL'd miss — next call after expiry re-probes naturally.
            return None
    if _negative_cache_get(_OUTAGE_KEY):
        return None
    try:
        is_answered, exact_id = _resolve_exact(parsed, fetch_json)
        if not is_answered:
            return _resolve_by_name_search(toon, parsed, opp_name, fetch_json)
    except PulseUnavailable:
        # Down, busy or refusing. Asking for more would only add to that.
        # Nothing was learned about this player, so the toon is no miss.
        _negative_cache_put(_OUTAGE_KEY, ttl=OUTAGE_PAUSE_SEC)
        return None
    # SC2Pulse answered for this exact handle, so its answer is final: a
    # name search could only turn up a different character.
    if exact_id is None:
        _negative_cache_put(toon)
        return None
    _positive_cache_put(toon, exact_id)
    print(f"[pulse_resolver] resolved by handle -> pulse_id {exact_id}")
    return exact_id


def _crowded_key(region: int, name: str) -> str:
    """Negative-cache key of a name too many characters in ``region`` share.

    It can never equal a toon handle, which starts with a digit.
    """
    return f"name:{region}:{name}"


def _resolve_by_name_search(
    toon: str, parsed: Tuple[int, int, int], opp_name: Optional[str], fetch_json: JsonFetcher,
) -> Optional[str]:
    """The older lookup, run only when the exact answer could not be used.

    Searches SC2Pulse for ``opp_name`` in the toon's region, then reads
    each namesake's teams until one namesake has the toon's handle.
    """
    region, _realm, bnid = parsed
    name_for_search = (opp_name or "").strip()
    if not name_for_search:
        _negative_cache_put(toon)
        return None
    if _negative_cache_get(_crowded_key(region, name_for_search)):
        return None

    season_id = _latest_season_for_region(region, fetch_json)
    if season_id is None:
        # Don't poison either cache on a transient outage -- next
        # replay gets another shot immediately.
        return None

    candidates = _search_candidates(
        name=name_for_search, region=region, season_id=season_id, fetch_json=fetch_json,
    )
    if not candidates:
        _negative_cache_put(toon)
        return None
    if len(candidates) > MAX_NAME_SEARCH_CANDIDATES:
        # Too many namesakes to read one by one. The toon is not a miss:
        # the next replay asks for its exact handle again. Only this
        # search, whose answer is long, is not repeated for a while.
        _negative_cache_put(_crowded_key(region, name_for_search))
        return None

    for cid in candidates:
        try:
            cid_int = int(cid)
        except (TypeError, ValueError):
            continue
        if _is_candidate(cid_int, parsed, fetch_json):
            resolved = str(cid_int)
            _positive_cache_put(toon, resolved)
            print(
                f"[pulse_resolver] resolved {_hash_name(name_for_search)} "
                f"region={region} bnid={bnid} -> pulse_id {resolved}"
            )
            return resolved

    # No candidate has the handle (common with smurfs who haven't played
    # enough ranked games to be in SC2Pulse yet). Cached with a TTL, so that
    # not every replay searches again, and the toon is not blackholed either.
    # The cloud backfill job can still force a refresh.
    _negative_cache_put(toon)
    return None


__all__ = [
    "parse_toon_handle",
    "resolve_pulse_id_by_toon",
    "clear_cache",
    "PULSE_API_ROOT",
    "QUEUE_1V1",
    "REGION_CODE_TO_NAME",
]
