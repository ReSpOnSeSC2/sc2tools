"""Fetch public SC2Pulse character assignments for the offline alias audit.

The only input is a new output path. GET requests contain public pro IDs
from the roster itself. No local replay labels enter the network client.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Callable

BASE = "https://sc2pulse.nephest.com/sc2/api"
REGIONS = {"NA": 1, "US": 1, "EU": 2, "KR": 3, "CN": 5}
MAX_PROS = 50
MAX_CHARACTERS = 500
MAX_BYTES = 16 * 1024 * 1024


def positive_id(value: object) -> bool:
    # The join runs in Node and expects safe positive integer identifiers.
    return type(value) is int and 0 < value < 2**53


def request_batch(ids: tuple[int, ...]) -> list | None:
    """An empty tuple selects the roster. None requests a smaller batch."""
    if len(ids) > MAX_PROS or not all(map(positive_id, ids)):
        raise ValueError("Invalid pro batch")
    route = "/characters?proPlayerId=" + ",".join(map(str, ids)) if ids else "/revealed/players"
    # Disable per-user curl configuration, redirects and implicit credentials.
    # Capture errors privately. Response bodies may contain names and links.
    command = [
        "curl.exe" if os.name == "nt" else "curl", "-q", "--silent", "--compressed",
        "--proto", "=https", "--max-time", "20", "--max-filesize", str(MAX_BYTES),
        "--user-agent", "SC2Tools/1.0 (public replay accuracy audit)",
        "--write-out", "\\n%{http_code}", BASE + route,
    ]
    for attempt in range(4):
        try:
            response = subprocess.run(command, capture_output=True, timeout=25, check=False)
            body, _, code = response.stdout.rpartition(b"\n")
            if response.returncode not in (0, 6, 7, 18, 28, 52, 55, 56):
                raise RuntimeError("Transport failure")
            status = int(code) if response.returncode == 0 else 0
        except subprocess.TimeoutExpired:
            status = 0
        if status == 200:
            if len(body) > MAX_BYTES:
                raise ValueError("Oversized response")
            payload = json.loads(body)
            if not isinstance(payload, list):
                raise ValueError("Unexpected response")
            return payload
        if ids and status in (400, 422):
            return None
        if status not in (0, 429, 500, 502, 503, 504) or attempt == 3:
            raise RuntimeError("SC2Pulse request failed")
        time.sleep((20 if status == 429 else 2) * 2**attempt)
    raise RuntimeError("Retry limit exceeded")


def collect(fetch: Callable[[tuple[int, ...]], list | None]) -> tuple[list[dict], dict]:
    players = fetch(())
    if not players or any(not isinstance(p, dict) or not positive_id(p.get("id")) for p in players):
        raise ValueError("Invalid public roster")
    ids = sorted({p["id"] for p in players})
    assignments = defaultdict(set)
    owners = defaultdict(set)
    skipped = Counter()

    def scan(batch: tuple[int, ...]) -> None:
        time.sleep(1.1)
        rows = fetch(batch)
        if rows is None or len(rows) >= MAX_CHARACTERS:
            # The API caps resolved characters as well as the input ID list.
            if len(batch) < 2:
                raise RuntimeError("Unresolved character limit")
            middle = len(batch) // 2
            scan(batch[:middle])
            scan(batch[middle:])
            return
        for row in rows:
            member = row["members"]
            account, character = member["account"], member["character"]
            if account.get("hidden"):
                skipped["hidden"] += 1
                continue
            player = member.get("proId")
            nested = ((member.get("proPlayer") or {}).get("proPlayer") or {}).get("id")
            if not positive_id(player) or player not in batch or not positive_id(nested) or nested != player:
                skipped["unverifiedPlayer"] += 1
                continue
            owner = account.get("id")
            if not positive_id(owner) or not positive_id(character.get("accountId")) or character["accountId"] != owner:
                skipped["unverifiedAccount"] += 1
                continue
            region = REGIONS.get(character.get("region"))
            realm, bnet = character.get("realm"), character.get("battlenetId")
            if not region or not positive_id(realm) or not positive_id(bnet):
                skipped["unverifiedCharacter"] += 1
                continue
            handle = f"{region}-S2-{realm}-{bnet}"
            account_hash = hashlib.sha256(str(owner).encode("ascii")).hexdigest()
            assignments[handle].add((player, account_hash))
            owners[account_hash].add(player)

    for start in range(0, len(ids), MAX_PROS):
        scan(tuple(ids[start:start + MAX_PROS]))

    aliases = []
    for handle, links in sorted(assignments.items()):
        if len(links) != 1:
            skipped["ambiguousCharacter"] += 1
            continue
        player, account_hash = next(iter(links))
        if len(owners[account_hash]) != 1:
            skipped["ambiguousAccountCharacters"] += 1
            continue
        aliases.append({"toonHandle": handle, "proId": player, "accountHash": account_hash})
    if not aliases:
        raise ValueError("No verified public records")
    return aliases, {
        "requestedPlayers": len(ids),
        "linkedPlayers": len({a["proId"] for a in aliases}),
        "accounts": len({a["accountHash"] for a in aliases}),
        "characters": len(aliases),
        "skipped": dict(skipped),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="New private roster JSON file")
    output = parser.parse_args().output
    try:
        if not output.parent.is_dir() or output.exists() or output.is_symlink():
            raise ValueError("Output needs a new path")
        aliases, summary = collect(request_batch)
        payload = (json.dumps(aliases, separators=(",", ":")) + "\n").encode("utf8")
        with open(output, "xb", opener=lambda p, flags: os.open(p, flags, 0o600)) as out:
            out.write(payload)
        print(json.dumps({**summary, "sha256": hashlib.sha256(payload).hexdigest()}))
        return 0
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError):
        # Never print player data, URLs, paths, or upstream response bodies.
        print("Roster fetch failed. Check curl, public API availability, schema and a new output path.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
