"""Fallback console UI for headless / debug runs.

Always runs in addition to the tray (or instead of it on Linux/CI).
Prints the pairing code, shows live status updates, and keeps the
process alive until Ctrl-C.
"""

from __future__ import annotations

import threading


class ConsoleUI:
    """Minimal stdout-based UI."""

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._status = "starting"
        self._uploaded = 0
        self._pending = 0

    def show_pairing_code(self, code: str) -> None:
        bar = "=" * 60
        # Standalone print is intentional UX, not log spam — this is the
        # one place the user sees the code, so it must stand out.
        print(
            f"\n{bar}\n"
            f"  PAIRING CODE: {code}\n"
            f"  Open  https://sc2tools.com/devices  and enter this code.\n"
            f"  (Locally: http://localhost:3000/devices)\n"
            f"{bar}\n"
        )

    def on_phase(self, phase, detail=""):
        self.on_status(detail if phase=="boot_error" else phase)

    def on_analyzer_probe(self, ok, diag):
        if not ok:
            self.on_status("Replay analyzer unavailable: " + diag)

    def on_paused(self, paused, until=None):
        from datetime import datetime
        label = "Paused until " + datetime.fromtimestamp(until).strftime("%H:%M") if paused and until else "Sync paused" if paused else "Sync resumed"
        self.on_status(label)

    def on_status_view(self, view):
        self._status = view.headline

    def on_pairing_state(self, state) -> None:
        if state.kind in ("requesting", "unreachable", "expired"):
            self.on_status({"requesting": "Getting your code...",
                            "unreachable": "Can't reach sc2tools.com; retrying automatically",
                            "expired": "This code expired; requesting a fresh code"}[state.kind])

    def on_unlinked(self) -> None:
        self.on_status("This PC was unlinked from your account; link it again to resume")

    def on_paired(self, user_id: str) -> None:
        print(f"[agent] paired userId={user_id}")

    def on_status(self, status: str) -> None:
        with self._lock:
            self._status = status
        print(f"[agent] {status}")

    def on_upload_success(self, filename: str) -> None:
        with self._lock:
            self._uploaded += 1
            self._pending = max(0, self._pending - 1)
        print(f"[agent] uploaded {filename} ({self._uploaded} total)")

    def on_upload_failed(self, filename: str, reason: str) -> None:
        title = reason if isinstance(reason, str) else reason.title
        print(f"[agent] upload failed for {filename}: {title}")

    def on_pending(self, count: int) -> None:
        with self._lock:
            self._pending = count

    def on_resync_status(self, status: dict) -> None:
        from .resync_status import describe
        heading, details = describe(status)
        print(f"[agent] {heading} {' · '.join(details.splitlines())}".rstrip())

    def on_replay_archive_status(
        self,
        missing_games: int,
        total_games: int,
    ) -> None:
        progress = (
            f"one of your {total_games:,} saved games is"
            if missing_games == 1
            else f"{missing_games:,} of your {total_games:,} saved games are"
        )
        print(
            "[agent] Original replay downloads need a replay library re-sync with "
            f"this latest agent ({progress} not archived yet). Only files "
            "still on this PC can be archived; unfinished private backups "
            "resume automatically after an agent restart.",
        )

    def wait_for_exit(self) -> None:
        try:
            while not self._stop.is_set():
                self._stop.wait(timeout=1.0)
        except KeyboardInterrupt:
            print("\n[agent] stopping...")

    def request_stop(self) -> None:
        self._stop.set()
