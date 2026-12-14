"""Offline contract tests. No requests or recorded player data."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

from tools.identity import fetch_public_roster as roster


def character(player=1, owner=1234567, bnet=100, region="EU"):
    return {"members": {
        "proId": player,
        "proPlayer": {"proPlayer": {"id": player, "nickname": "private"}, "links": ["private"]},
        "account": {"id": owner, "battleTag": "private", "hidden": False},
        "character": {"region": region, "realm": 1, "battlenetId": bnet, "accountId": owner, "name": "private"},
    }}


def response(body, status=200):
    data = json.dumps(body).encode() + b"\n" + str(status).encode()
    return SimpleNamespace(returncode=0, stdout=data)


class PublicRosterTests(unittest.TestCase):
    def setUp(self):
        # Fail immediately on unexpected requests, including CLI error paths.
        run = patch.object(roster.subprocess, "run", side_effect=AssertionError("Unexpected request"))
        sleep = patch.object(roster.time, "sleep")
        self.run = run.start()
        self.sleep = sleep.start()
        self.addCleanup(run.stop)
        self.addCleanup(sleep.stop)

    def cli(self, output):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch("sys.argv", ["fetch_public_roster.py", "--output", str(output)]), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            status = roster.main()
        return status, stdout.getvalue(), stderr.getvalue()

    def test_only_prescribed_fields_are_saved_and_requests_use_public_ids(self):
        self.run.side_effect = [
            response([{"id": 2}, {"id": 1, "name": "private"}, {"id": 2}]),
            response([character(), character(), character(2, 5678912, 201, "US")]),
        ]
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "private.json"
            code, stdout, stderr = self.cli(file)
            self.assertEqual((code, stderr), (0, ""))
            raw = file.read_bytes()
            aliases = json.loads(raw)
            summary = json.loads(stdout)
            self.assertEqual(summary["characters"], 2)
            self.assertEqual(summary["sha256"], hashlib.sha256(raw).hexdigest())
            self.assertEqual([row["toonHandle"] for row in aliases], ["1-S2-1-201", "2-S2-1-100"])
            self.assertEqual(aliases[1], {
                "toonHandle": "2-S2-1-100", "proId": 1,
                "accountHash": hashlib.sha256(b"1234567").hexdigest(),
            })
            self.assertNotIn("private", raw.decode() + stdout)
            self.assertNotIn("1234567", raw.decode() + stdout)
            self.assertNotIn("toonHandle", stdout)
            self.assertEqual(self.cli(file)[0], 1)
            self.assertEqual(file.read_bytes(), raw)
        self.assertEqual([call.args[0][-1] for call in self.run.call_args_list], [
            roster.BASE + "/revealed/players", roster.BASE + "/characters?proPlayerId=1,2",
        ])

    def test_hidden_inconsistent_and_ambiguous_assignments_are_excluded(self):
        hidden, wrong_pro, wrong_account = [character(bnet=i) for i in (1, 2, 3)]
        hidden["members"]["account"]["hidden"] = True
        wrong_pro["members"]["proPlayer"]["proPlayer"]["id"] = 9
        wrong_account["members"]["character"]["accountId"] = 0
        rows = [
            hidden, wrong_pro, wrong_account, character(99), character(region="unknown"), character(bnet=True),
            character(), character(2, 10, 100),  # one toon, two conflicting assignments
            character(1, 11, 101), character(2, 11, 102),  # same account, different players
            character(2, 12, 105, "KR"),
        ]
        output, summary = roster.collect(lambda batch: rows if batch else [{"id": 1}, {"id": 2}])
        self.assertEqual([row["toonHandle"] for row in output], ["3-S2-1-105"])
        self.assertEqual(summary["skipped"], {
            "hidden": 1, "unverifiedPlayer": 2, "unverifiedAccount": 1,
            "unverifiedCharacter": 2, "ambiguousCharacter": 1, "ambiguousAccountCharacters": 2,
        })

    def test_batches_and_splits_cover_each_requested_player_once(self):
        seen = []

        def fetch(batch):
            if not batch:
                return [{"id": i} for i in range(1, 53)]
            self.assertLessEqual(len(batch), 50)
            if len(batch) == 50:
                return None
            if len(batch) == 25:
                return [character()] * 500
            seen.extend(batch)
            return [character(i, i, i) for i in batch]

        output, _ = roster.collect(fetch)
        self.assertEqual(seen, list(range(1, 53)))
        self.assertEqual(len(output), 52)

    def test_bounded_network_failures_and_bad_public_ids(self):
        self.run.side_effect = [response({}, s) for s in [429, 503, 502, 503]]
        with self.assertRaises(RuntimeError):
            roster.request_batch(())
        self.assertEqual([c.args[0] for c in self.sleep.call_args_list], [20, 4, 8])
        for player in [0, True, -2, "private", 2**53]:
            with self.assertRaises(ValueError):
                roster.request_batch((player,))
        self.assertEqual(self.run.call_count, 4)

    def test_failed_batch_leaves_no_partial_snapshot_or_error_details(self):
        self.run.side_effect = [response([{"id": 1}]), response({"private": "private"}, 400)]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "private.json"
            code, stdout, stderr = self.cli(output)
            self.assertEqual(code, 1)
            self.assertFalse(output.exists())
            self.assertNotIn("private", stdout + stderr)


if __name__ == "__main__":
    unittest.main()
