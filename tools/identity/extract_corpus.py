"""Extract real replay evidence for the offline identity retrieval audit.

No network or account upload. Toon handles label the evaluation only and are
hashed before output. The production extractor supplies every feature. The
default sample deliberately favors repeated opponents so holdout is possible;
it is not a random population accuracy estimate.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import io
import json
import re
from itertools import islice
from pathlib import Path
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps" / "agent"))
from sc2tools_agent.replay_pipeline import _compute_opponent_play_signature  # noqa: E402
import sc2reader  # noqa: E402
from core.event_extractor import build_log_lines, extract_events  # noqa: E402
from core.sc2_replay_parser import _is_resumed_replay  # noqa: E402
from core.timebase import real_game_length  # noqa: E402


def digest(value: str | bytes) -> str:
    return hashlib.sha256(value.encode() if isinstance(value, str) else value).hexdigest()


def archive_timeline(layout: dict | None) -> dict | None:
    """Retain only the gameplay fields accepted by the offline evaluator."""
    if not layout or not layout["changes"]:
        return None
    result = {key: layout[key] for key in ("activeSeconds", "truncated")}
    result["changes"] = [{key: step[key] for key in ("slot", "atSec", "action", "types")}
                         for step in layout["changes"]]
    if "sharedGroups" in layout:
        shared = layout["sharedGroups"]
        if not isinstance(shared, list) or len(shared) > 32:
            raise ValueError("Invalid simultaneous group sets")
        result["sharedGroups"] = [{key: item[key] for key in ("type", "slots", "atSec")} for item in shared]
    if layout.get("hotkeyPreset") in ("custom", "default", "gridLeft", "usDefault"):
        result["hotkeyPreset"] = layout["hotkeyPreset"]
    if "opening" in layout:
        opening = layout["opening"]
        if not isinstance(opening, list) or not 1 <= len(opening) <= 80:
            raise ValueError("Invalid archive opening")
        last = 0
        for pair in opening:
            if not isinstance(pair, list) or len(pair) != 2:
                raise ValueError("Invalid archive event")
            frame, code = pair
            if (type(frame) is not int or not last <= frame <= 1344 or type(code) is not int
                    or not (0 <= code <= 49 or 58 <= code <= 65)):
                raise ValueError("Invalid archive event")
            last = frame
        result["opening"] = opening
    if "cameraPairs" in layout:
        pairs = layout["cameraPairs"]
        if not isinstance(pairs, list) or len(pairs) != 36 or any(
            type(n) is not int or not 0 <= n <= 1_000_000 for n in pairs
        ):
            raise ValueError("Invalid archive camera timing")
        result["cameraPairs"] = pairs
    return result


def full_library(args, extract_layout) -> None:
    """One parse per file, bounded memory, both players and short games."""
    if not args.index or args.output.exists():
        raise ValueError("Full library extraction needs new output and index paths")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.index.parent.mkdir(parents=True, exist_ok=True)
    counts: Counter[str] = Counter()
    files = set()
    matches = set()
    with args.output.open("x", encoding="utf-8") as corpus, args.index.open("x", encoding="utf-8") as index:
        corpus.write('{"formatVersion":1,"source":"real_sc2_replays","selection":"full_library","rows":[')
        index.write("[")
        for path in sorted(args.replay_dir.rglob("*.SC2Replay")):
            counts["filesScanned"] += 1
            try:
                data = path.read_bytes()
                sha = digest(data)
                if sha in files:
                    counts["duplicateFiles"] += 1
                    continue
                files.add(sha)
                replay = sc2reader.load_replay(io.BytesIO(data), load_level=4)
                players = list(replay.players)
                if len(players) != 2 or replay.real_type != "1v1" or _is_resumed_replay(replay) or any(
                    not p.is_human or not p.toon_handle or p.play_race not in ("Terran", "Protoss", "Zerg")
                    for p in players
                ):
                    counts["ineligible"] += 1
                    continue
                length, time = real_game_length(replay), int(replay.unix_timestamp)
                keys = {(digest(p.toon_handle), time) for p in players}
                if len(keys) != 2 or round(length) < 1 or time < 1 or matches.intersection(keys):
                    counts["duplicateOrInvalid"] += 1
                    continue
                logs = extract_events(replay, players[0].pid)
                pair = []
                for i, player in enumerate(players):
                    context = SimpleNamespace(raw=replay, length_seconds=length, opponent=player, me=players[1-i])
                    signature = _compute_opponent_play_signature(
                        context, opponent_pid=player.pid,
                        opp_build_log=build_log_lines(logs[i], cutoff_seconds=None),
                    )
                    if not signature:
                        counts["missingSignatures"] += 1
                        continue
                    info = dict(label=digest(player.toon_handle), replayHash=sha, timestamp=time, race=player.play_race)
                    barcode = bool(re.fullmatch(r"[Il1i|ⅠΙＩｌｉ１｜]+", str(player.name).strip()))
                    row = dict(**info, signature=signature, facingRace=players[1-i].play_race,
                               durationSec=round(length), barcode=barcode)
                    if extract_layout:
                        timeline = archive_timeline(extract_layout(replay, player.pid, archive=True))
                        if timeline:
                            row["timeline"] = timeline
                    pair.append((row, dict(**info, inCorpus=True, isBarcode=barcode)))
            except Exception as exc:
                counts["error_" + type(exc).__name__] += 1
                continue
            if pair:
                matches.update(keys)
                counts["replaysExtracted"] += 1
            for row, observation in pair:
                separator = "," if counts["rows"] else ""
                corpus.write(separator + json.dumps(row, separators=(",", ":")))
                index.write(separator + json.dumps(observation, separators=(",", ":")))
                counts["rows"] += 1
            if counts["filesScanned"] % 500 == 0:
                print(json.dumps(counts), file=sys.stderr)
        corpus.write('],"counters":' + json.dumps(counts) + "}")
        index.write("]")
    print(json.dumps(counts))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("replay_dir", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--public-tournament", action="store_true",
                        help="Include a hashed event nickname for offline comparison with a public pro roster")
    parser.add_argument("--index", type=Path, help="Optional new file for replay-time barcode labels")
    parser.add_argument("--timelines", action="store_true", help="Include full-game control group changes")
    parser.add_argument("--full-library", action="store_true", help="All eligible games and both positions. Requires --index")
    parser.add_argument("--limit", type=int, default=60, help="Maximum full event parses (2-1000)")
    parser.add_argument("--max-files", type=int, default=5000, help="Maximum metadata/header scans (2-20000)")
    args = parser.parse_args()
    if args.timelines:
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "api" / "scripts"))
        from control_group_layout import extract_layout
    if args.index and (args.index.exists() or args.index.resolve() == args.output.resolve()):
        parser.error("Specify a new index path separate from the corpus")
    if not args.replay_dir.is_dir() or not 2 <= args.limit <= 1000 or not 2 <= args.max_files <= 20000:
        parser.error("Replay directory must exist; limit 2-1000 and max-files 2-20000")
    if args.full_library:
        if args.public_tournament or not args.index or args.output.exists():
            parser.error("Full library mode needs new --output and --index files without --public-tournament")
        full_library(args, extract_layout if args.timelines else None)
        return

    counters: Counter[str] = Counter()
    metadata = []
    hashes = set()
    matches = set()
    toon_counts: Counter[str] = Counter()
    paths = sorted(islice(args.replay_dir.rglob("*.SC2Replay"), args.max_files + 1))
    for index, path in enumerate(paths):
        if index >= args.max_files:
            counters["metadataScanTruncated"] = 1
            break
        counters["filesScanned"] += 1
        try:
            replay_hash = digest(path.read_bytes())
            if replay_hash in hashes:
                counters["duplicateFiles"] += 1
                continue
            hashes.add(replay_hash)
            replay = sc2reader.load_replay(str(path), load_level=2)
            players = list(replay.players)
            if len(players) != 2 or getattr(replay, "real_type", "") != "1v1" or any(
                not getattr(player, "is_human", False) for player in players
            ):
                counters["excludedNonHumanOrNon1v1"] += 1
                continue
            labels = [(str(getattr(player, "toon_handle", "") or ""), str(player.play_race)) for player in players]
            if any(not toon or race not in ("Terran", "Protoss", "Zerg") for toon, race in labels):
                counters["missingIdentityOrRace"] += 1
                continue
            # Two players can export the same match as different files. Their
            # timestamps and participating accounts still identify one game.
            timestamp = int(replay.unix_timestamp)
            match = (timestamp, tuple(sorted(toon for toon, _ in labels)))
            if match in matches:
                counters["duplicateMatches"] += 1
                continue
            matches.add(match)
            toon_counts.update({toon for toon, _ in labels})
            metadata.append({"path": path, "hash": replay_hash, "labels": labels,
                             "timestamp": timestamp})
        except Exception as exc:
            counters["metadataErrors"] += 1
            print(f"Metadata parse failed ({type(exc).__name__}): {path.name}", file=sys.stderr)
        if counters["filesScanned"] % 100 == 0:
            print(f"Metadata scanned: {counters['filesScanned']}", file=sys.stderr)

    owner = None
    if toon_counts and not args.public_tournament:
        most_common, appearances = toon_counts.most_common(1)[0]
        if appearances >= max(3, len(metadata) * 0.5):
            owner = most_common
    groups: dict[tuple[str, str], list] = defaultdict(list)
    for item in metadata:
        for label in item["labels"]:
            if label[0] != owner:
                groups[label].append(item)
    repeated = sorted((key for key, games in groups.items() if len(games) >= 2), key=lambda key: digest("|".join(key)))
    selected = {}
    # Pick two disjoint games per repeated account before adding more samples.
    # Hash ordering is stable and spreads maps/dates independently of filenames.
    for key in repeated:
        pair = sorted(groups[key], key=lambda item: item["hash"])[:2]
        if len(set(selected) | {item["hash"] for item in pair}) > args.limit:
            continue
        selected.update({item["hash"]: item for item in pair})
    for item in sorted(metadata, key=lambda item: item["hash"]):
        if len(selected) >= args.limit:
            break
        selected[item["hash"]] = item

    rows, observations = [], []
    for index, item in enumerate(selected.values()):
        try:
            replay = sc2reader.load_replay(str(item["path"]), load_level=4)
            if _is_resumed_replay(replay):
                counters["excludedResumedReplays"] += 1
                continue
            length = real_game_length(replay)
            if length < 120:
                counters["excludedShortReplays"] += 1
                continue
            players = list(replay.players)
            first_events, second_events, _ = extract_events(replay, players[0].pid)
            for p_index, player in enumerate(players):
                toon = str(player.toon_handle)
                if toon == owner:
                    continue
                signature = _compute_opponent_play_signature(
                    SimpleNamespace(raw=replay, length_seconds=length,
                                    opponent=player, me=players[1 - p_index]),
                    opponent_pid=player.pid,
                    opp_build_log=build_log_lines(first_events if p_index == 0 else second_events, cutoff_seconds=None),
                )
                if signature is None:
                    counters["missingSignatures"] += 1
                    continue
                timeline = archive_timeline(extract_layout(replay, player.pid, archive=True)) if args.timelines else None
                rows.append({
                    **({"timeline": timeline} if timeline else {}),
                    "label": digest(toon), "replayHash": item["hash"],
                    **({"nameHash": digest(str(player.name)),
                        "barcode": bool(re.fullmatch(r"[Il1i|ⅠΙＩｌｉ１｜]+", str(player.name).strip()))}
                       if args.public_tournament else {}),
                    "timestamp": item["timestamp"], "race": player.play_race,
                    "facingRace": players[1 - p_index].play_race,
                    "durationSec": round(length), "signature": signature,
                })
                if args.index:
                    observations.append({
                        "label": digest(toon), "replayHash": item["hash"], "race": player.play_race,
                        "timestamp": item["timestamp"], "inCorpus": True,
                        "isBarcode": bool(re.fullmatch(r"[Il1i|ⅠΙＩｌｉ１｜]+", str(player.name).strip())),
                    })
            counters["replaysExtracted"] += 1
        except Exception as exc:
            counters["extractionErrors"] += 1
            print(f"Full parse failed ({type(exc).__name__}): {item['path'].name}", file=sys.stderr)
        print(f"Full event parse: {index + 1}/{len(selected)}", file=sys.stderr)

    output = {"formatVersion": 1, "source": "real_sc2_replays", "selection": "repeated_opponent_accounts_first",
              "dominantAccountExcluded": owner is not None, "counters": dict(counters),
              "selectedReplays": len(selected), "rows": rows}
    if args.public_tournament:
        output["source"] = "public_sc2_replays"
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if args.index:
        args.index.parent.mkdir(parents=True, exist_ok=True)
        with args.index.open("x", encoding="utf-8") as stream:
            json.dump(observations, stream, separators=(",", ":"))
    print(json.dumps({**dict(counters), "rows": len(rows), "output": str(args.output.resolve())}))


if __name__ == "__main__":
    main()
