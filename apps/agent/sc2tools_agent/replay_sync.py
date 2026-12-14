"""Server-admitted replay history reconciliation.

The client stores one non-secret request receipt per cloud account. On restart
it presents the same receipt and checks hashes again. The server, not a local
file list or an upload timestamp, decides which analyses still need work.
"""
from __future__ import annotations

from collections import deque
from concurrent.futures import Future
from datetime import datetime
import hashlib
import json
import logging
from pathlib import Path
import re
import threading
import time
from uuid import uuid4

import requests

from .analysis_provenance import capture_provenance
from .api_client import ApiClient, ApiError, ReplayIngestBusy
from .game_activity import on_battery
from .replay_files import temporarily_unreadable
from .replay_pipeline import AnalyzerImportError, parse_replay_for_cloud_ex
from .sync_filter import SyncFilter
from .sync_retry import replay_ticket
from .uploader.queue import ReanalysisUpload, UploadJob
from .watcher import _file_signature, _parse_with_candidates

log = logging.getLogger(__name__)
BATCH_SIZE = 200
MAX_PENDING = 8
HEARTBEAT_SECONDS = 120
_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")
_COUNTERS = ("total", "checked", "current", "uploaded", "archived", "failed", "skipped")


class _Cancelled(Exception):
    pass


class _Retired(Exception):
    """Stop without acknowledging the owner's work on a different account."""


class _Inactive(Exception):
    pass


class _InvalidReply(Exception):
    pass


def all_time(state):
    return not SyncFilter.from_state(preset=state.sync_filter_preset, since_iso=state.sync_filter_since,
                                     until_iso=state.sync_filter_until).is_active()


def _date(value):
    if isinstance(value, str):
        try:
            when = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if when.tzinfo:
                return when
        except ValueError:
            pass
    return None


def _hash_file(path):
    stamp = _file_signature(path)
    if not stamp or not stamp[0] or temporarily_unreadable(path):
        raise OSError("replay unavailable")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if stamp != _file_signature(path):
        raise OSError("replay changed during hashing")
    return digest.hexdigest(), stamp


def _manifest(reply, run_id, hashes):
    """Require a complete bijection. Missing or duplicated rows never imply parse."""
    if not isinstance(reply, dict) or reply.get("runId") != run_id or not isinstance(reply.get("items"), list):
        raise _InvalidReply()
    decisions = {}
    for row in reply["items"]:
        if not isinstance(row, dict):
            raise _InvalidReply()
        digest, action, gid = row.get("sha256"), row.get("action"), row.get("gameId")
        if (not isinstance(digest, str) or digest not in hashes or digest in decisions
                or action not in ("parse", "current", "archive", "excluded")
                or (gid is not None and (not isinstance(gid, str) or not 0 < len(gid) <= 200))
                or (action == "archive" and not gid)):
            raise _InvalidReply()
        decisions[digest] = (action, gid)
    if decisions.keys() != hashes.keys():
        raise _InvalidReply()
    return decisions


def _parse(path, ticket, state_dir):
    parsed, reason, _ = _parse_with_candidates(
        parse_replay_for_cloud_ex, path, owned_toons=ticket.toons, owned_hint=ticket.hint,
        state_dir=state_dir, resolve_pulse=False,
    )
    return parsed, reason


class ReplaySyncController:
    """Single-flight entry point shared by desktop, tray, socket and startup."""

    def __init__(self, *, cfg, state, cell, stop_event, api_factory=ApiClient, parse=_parse):
        self.cfg, self.state, self.cell, self.stop = cfg, state, cell, stop_event
        self.api_factory, self.parse = api_factory, parse
        self._lock = threading.Lock()
        self._worker = self._thread = None

    def request(self, *, recover=False):
        with self._lock:
            if self.stop.is_set() or (self._thread and self._thread.is_alive()):
                return False
            worker = _SyncRun(self)
            if recover and not worker.receipt.is_file():
                return False
            self._worker = worker
            self._thread = threading.Thread(target=worker.run, args=(recover,),
                                            name="sc2tools-desktop-resync", daemon=True)
            self._thread.start()
            return True

    def cancel(self):
        with self._lock:
            if self._worker and self._worker.ticket.current(self.state):
                self._worker.cancel.set()

    def close(self):
        self.stop.set()
        if self._thread:
            self._thread.join(timeout=2)


class _SyncRun:
    def __init__(self, controller):
        self.cfg, self.cell, self.state = controller.cfg, controller.cell, controller.state
        self.watcher, self.upload, self.ui = self.cell.watcher, self.cell.upload, self.cell.ui
        self.stop, self.parse = controller.stop, controller.parse
        self.ticket = replay_ticket(self.state)
        self.api = controller.api_factory(base_url=self.cfg.api_base, device_token=self.ticket.token,
                                          _auth_guard=lambda: self.ticket.current(self.state))
        scope = self.cfg.api_base.rstrip("/") + "\0" + str(self.ticket.owner)
        key = hashlib.sha256(scope.encode()).hexdigest()
        self.receipt = Path(self.cfg.state_dir) / f"replay-sync-{key}.json"
        self.cancel = threading.Event()
        self.retired = threading.Event()
        self.pending = deque()
        self.status = dict.fromkeys(_COUNTERS, 0)
        self.status.update(owner=self.ticket.owner, mode="incremental")
        self.request_id, self.run_id, self.outcome = str(uuid4()), None, None
        self.started = time.time()
        self.next_beat = 0
        self.last_update = 0

    def _show(self, phase, message="", *, force=False):
        now = time.monotonic()
        if not force and self.status.get("phase") == phase and now - self.last_update < .25:
            return
        self.last_update = now
        self.status.update(phase=phase, message=message)
        if self.ui and self.ticket.current(self.state):
            try:
                self.ui.on_resync_status(dict(self.status))
            except Exception:
                log.warning("replay_sync_status_unavailable")

    def _save(self):
        from core.atomic_io import atomic_write_bytes
        data = dict(requestId=self.request_id, runId=self.run_id, outcome=self.outcome, started=self.started,
                    counts={k: self.status[k] for k in _COUNTERS}, mode=self.status["mode"],
                    nextEligibleAt=self.status.get("nextAllowedAt"))
        atomic_write_bytes(str(self.receipt), json.dumps(data).encode())

    def _restore(self):
        try:
            with self.receipt.open("rb") as handle:
                data = json.loads(handle.read(4096))
            if (not isinstance(data, dict) or not isinstance(data.get("requestId"), str)
                    or not _ID.fullmatch(data["requestId"]) or data.get("mode") not in ("incremental", "force")
                    or data.get("outcome") not in (None, "completed", "failed", "cancelled")):
                return False
            started = data.get("started")
            deadline = _date(data.get("nextEligibleAt"))
            if (type(started) not in (int, float) or not 0 <= time.time() - started < 86400
                    or (data.get("runId") and not deadline)
                    or (deadline and time.time() >= deadline.timestamp())):
                self.receipt.unlink(missing_ok=True)
                return False
            self.started = started
            self.request_id = data["requestId"]
            if deadline:
                self.status["nextAllowedAt"] = data["nextEligibleAt"]
            if data.get("outcome"):
                self.outcome = data["outcome"]
                self.status["mode"] = data["mode"]
                if isinstance(data.get("counts"), dict):
                    for key in _COUNTERS:
                        n = data["counts"].get(key)
                        if type(n) is int and n >= 0:
                            self.status[key] = n
                if isinstance(data.get("runId"), str) and _ID.fullmatch(data["runId"]):
                    self.run_id = data["runId"]
            return True
        except (FileNotFoundError, ValueError, UnicodeError):
            return False

    def _owner(self):
        if self.stop.is_set() or not self.ticket.current(self.state):
            raise _Retired()

    def _active(self):
        # Called by the upload queue under its own locks. No I/O or queue calls.
        return (not self.stop.is_set() and not self.cancel.is_set() and not self.retired.is_set()
                and self.ticket.current(self.state) and all_time(self.state))

    def _call(self, method, *args):
        attempt = 0
        while True:
            self._owner()
            if method == self.api.start_replay_sync:
                deadline = _date(self.status.get("nextAllowedAt"))
                # The last checkpoint can be only seconds old after 24 hours
                # of work. Never let an old request spend another admission.
                if (not 0 <= time.time() - self.started < 86400
                        or (deadline and time.time() >= deadline.timestamp())
                        or (self.outcome and not deadline)):
                    raise _Inactive()
            try:
                result = method(*args)
                self._owner()
                return result
            except (ApiError, requests.RequestException, ReplayIngestBusy) as exc:
                if isinstance(exc, ApiError) and (exc.code == "replay_sync_cooldown"
                        or (exc.status < 500 and exc.status not in (408, 429))):
                    raise
                # Completion can race a single 4-minute server upload fence
                # after a user cancellation or a broken response. Respect it
                # without creating another run or blocking live uploads.
                busy = (getattr(exc, "code", "") == "replay_sync_batch_busy"
                        and method == self.api.finish_replay_sync)
                if attempt >= (12 if busy else 3):
                    raise
                if self.outcome == "cancelled":
                    self._show("cancelling", "Waiting for an upload already accepted by the server.")
                else:
                    self._show("paused", "Waiting for the server. Re-sync will retry automatically.")
                delay = min(30, max(2 ** attempt, getattr(exc, "retry_after_seconds", 0)))
                attempt += 1
                until = time.monotonic() + delay
                while time.monotonic() < until:
                    self._owner()
                    if not self.outcome and self.cancel.is_set() and self.run_id:
                        raise _Cancelled()
                    self.stop.wait(min(.25, until - time.monotonic()))

    def _check(self):
        while True:
            self._owner()
            if self.cancel.is_set() or not all_time(self.state):
                raise _Cancelled()
            if time.monotonic() >= self.next_beat:
                try:
                    lease = self._call(self.api.heartbeat_replay_sync, self.run_id)
                except ApiError as exc:
                    if exc.code != "replay_sync_inactive" or self.pending:
                        raise
                    # A sleeping PC may outlive its lease. Resume with the
                    # same request before checking or uploading more history.
                    self._authorize()
                    continue
                if lease.get("runId") != self.run_id or lease.get("mode") != self.status["mode"]:
                    raise _InvalidReply()
                self.next_beat = time.monotonic() + HEARTBEAT_SECONDS
            if not (self.state.paused or self.upload.history_held()
                    or (self.state.pause_on_battery and on_battery())):
                break
            self._show("paused", "Re-sync will continue when background syncing resumes.")
            self.cancel.wait(.5)

    def _authorize(self):
        self._show("authorizing", "Checking whether this account can start Re-sync.")
        self._save()  # A lost start response must never spend another admission.
        lease = self._call(self.api.start_replay_sync, self.request_id, self.provenance)
        run_id, mode = lease.get("runId"), lease.get("mode")
        if (not isinstance(run_id, str) or not _ID.fullmatch(run_id)
                or mode not in ("incremental", "force") or not _date(lease.get("nextEligibleAt"))):
            raise _InvalidReply()
        self.run_id = run_id
        self.status.update(mode=mode, nextAllowedAt=lease.get("nextEligibleAt"))
        self.next_beat = time.monotonic() + HEARTBEAT_SECONDS
        self._save()

    def _settle(self):
        future, files, gid = self.pending[0]
        while not future.done():
            self._check()
            self._show("uploading", "Waiting for replay uploads to finish.")
            self.cancel.wait(.1)
        self.pending.popleft()
        outcome = future.result()
        if outcome == "inactive":
            raise _Inactive()
        if outcome == "cancelled":
            raise _Cancelled()
        if outcome == "uploaded":
            self.status["uploaded"] += 1
            if len(files) > 1:
                self._matches([(path, gid, False) for path, stamp in files if _file_signature(path) == stamp])
        else:
            self.status["failed"] += 1

    def _matches(self, matches, excluded=()):
        if (matches or excluded) and not self.upload.record_sync_matches(
                matches, current_guard=self._active, excluded=excluded):
            self._owner()
            raise _Cancelled()

    def _process(self, digest, files):
        path, stamp = files[0]
        self.status["skipped"] += len(files) - 1
        self._check()
        if self.watcher.sync_path_busy(path, stamp[1] / 1e9):
            self.status["skipped"] += 1
            return
        self._show("uploading", "Analyzing and uploading replays that need an update.")
        try:
            parsed, reason = self.parse(path, self.ticket, self.cfg.state_dir)
        except AnalyzerImportError:
            raise
        except Exception:
            log.warning("replay_sync_parse_failed")
            self.status["failed"] += 1
            return
        self._check()
        if not parsed:
            self.status["failed" if reason in ("parse_failed", "analysis_failed", "file_unstable") else "skipped"] += 1
            return
        game = parsed.game
        if stamp != _file_signature(path) or (not game.is_resumed_from_replay and (
                game.play_signature_sha256 != digest or parsed.provenance != self.provenance)):
            self.status["failed"] += 1
            return
        future = Future()
        managed = ReanalysisUpload(transient=False, settle=future.set_result,
                                   replay_sync_run_id=self.run_id, active=self._active)
        job = UploadJob(file_path=path, game=game, provenance=parsed.provenance, reanalysis=managed)
        if not self.upload.submit(job, current_guard=self._active):
            self._check()
            self.status["skipped" if self.upload.is_pending(path) else "failed"] += 1
            return
        self.pending.append((future, files, game.game_id))
        while self.pending and (len(self.pending) >= MAX_PENDING or self.pending[0][0].done()):
            self._settle()

    def _batch(self, paths):
        hashes = {}
        for path, mtime in paths:
            self._check()
            self._show("checking", "Checking local replay hashes against the server.")
            if self.watcher.sync_path_busy(path, mtime):
                self.status["skipped"] += 1
                continue
            try:
                digest, stamp = _hash_file(path)
            except OSError:
                self.status["failed"] += 1
                continue
            hashes.setdefault(digest, []).append((path, stamp))
        self._check()
        decisions = {}
        if hashes:
            reply = self._call(self.api.replay_sync_manifest, self.run_id, list(hashes))
            decisions = _manifest(reply, self.run_id, hashes)
        self._check()
        self.status["checked"] += len(paths)
        matches, work, excluded = [], [], []
        for digest, (action, gid) in decisions.items():
            files = [entry for entry in hashes[digest] if _file_signature(entry[0]) == entry[1]]
            self.status["failed"] += len(hashes[digest]) - len(files)
            if not files:
                continue
            if action == "excluded":
                self.status["skipped"] += len(files)
                excluded.extend(path for path, _ in files)
            elif action == "parse":
                work.append((digest, files))
            else:
                archive = action == "archive"
                self.status["archived"] += int(archive)
                self.status["current"] += len(files) - int(archive)
                matches.extend((path, gid, archive and i == 0) for i, (path, _) in enumerate(files))
        self._matches(matches, excluded)
        for digest, files in work:
            self._process(digest, files)
        while self.pending:
            self._settle()
        self._save()

    def _scan(self):
        self._check()
        self._show("scanning", "Finding replay files in your watched folders.")
        paths = []
        for item in self.watcher.sync_inventory():
            if len(paths) % 100 == 0:
                self._check()
            paths.append(item)
        self.status["total"] = len(paths)
        for start in range(0, len(paths), BATCH_SIZE):
            self._batch(paths[start:start + BATCH_SIZE])
        self._check()

    def _finish(self):
        self.retired.set()
        self._save()  # Retry the terminal message, not the work, after a crash.
        self._owner()
        if self.outcome == "cancelled":
            self._show("cancelling", "Stopping Re-sync. Completed uploads are safe.")
        try:
            self._call(self.api.finish_replay_sync, self.run_id, self.outcome)
        except ApiError as exc:
            if exc.code != "replay_sync_inactive":
                raise
            # A sleeping PC may outlive the lease. Reclaim only the original
            # request to deliver this pending completion, never a new grant.
            self._authorize()
            self._call(self.api.finish_replay_sync, self.run_id, self.outcome)
        self.receipt.unlink(missing_ok=True)
        if self.outcome == "completed":
            if self.ui:
                self.ui.health.set_archive_status(0, 0)
            try:
                self.api.mark_replay_archive_resync_started(agent_version=self.provenance.agent_version)
            except Exception:
                log.warning("replay_sync_archive_ack_unavailable")
        self._show(self.outcome, {
            "completed": "Re-sync complete.",
            "cancelled": "Re-sync cancelled. Completed uploads are safe.",
            "failed": "Some replays could not be synced. Check Recent games for errors and retry affected files.",
        }[self.outcome], force=True)

    def _refused(self, exc):
        code = exc.code
        next_at = exc.error.get("nextEligibleAt") or self.status.get("nextAllowedAt")
        when = _date(next_at)
        if when:
            self.status["nextAllowedAt"] = next_at
        if code in ("replay_sync_active", "replay_sync_inactive", "replay_sync_cooldown",
                    "replay_sync_engine_downgrade", "replay_sync_request_invalid"):
            self.receipt.unlink(missing_ok=True)
        if code == "replay_sync_active":
            text = "A Re-sync is already running on this account. Check the device that started it."
        elif code == "replay_sync_cooldown":
            retry = when.astimezone().strftime("%b %d at %H:%M %Z") if when else "after the 24-hour wait"
            text = f"Re-sync is available once every 24 hours. Try again {retry}. New games still sync."
        elif code == "replay_sync_inactive":
            text = "This Re-sync is no longer active. Check the account’s sync status before trying again."
        elif code in ("replay_sync_engine_downgrade", "replay_sync_request_invalid") or exc.status in (404, 426):
            text = "Check for an Agent update and try Re-sync again."
        elif exc.status in (401, 403):
            text = "Reconnect this Agent to your account and retry Re-sync."
        else:
            text = "The server could not confirm Re-sync. Check your connection and try again to resume."
        self._show("blocked", text)

    def run(self, recover=False):
        held = False
        try:
            restored = self._restore()
            if recover and not restored:
                return
            if not self.upload or not self.watcher or not self.ticket.token or not self.ticket.owner:
                self._show("blocked", "Wait for the Agent to connect to your account, then try again.")
                return
            if not self.outcome and not restored and (self.state.paused or not all_time(self.state)):
                self._show("blocked", "Choose All time in Settings and resume syncing before starting Re-sync.")
                return
            if not self.outcome and self.ticket.toons == ():
                self._show("blocked", "Reconnect your account so the Agent can identify your games, then retry Re-sync.")
                return
            self.provenance = capture_provenance()
            if not self.provenance.agent_version or not self.provenance.engine_version:
                self._show("blocked", "The analyzer version is unavailable. Update the Agent and retry Re-sync.")
                return
            if self.outcome and self.run_id:
                self._finish()
                return
            if self.cancel.is_set() and not restored:
                self._show("cancelled", "Re-sync cancelled before it started.")
                return
            self._authorize()
            if not self.outcome:
                self.watcher.set_sync_inventory(True)
                held = True
                try:
                    self._scan()
                    self.outcome = "failed" if self.status["failed"] else "completed"
                except _Cancelled:
                    self.outcome = "cancelled"
                except (_Retired, _Inactive, ApiError, requests.RequestException, ReplayIngestBusy):
                    raise
                except Exception as exc:
                    log.warning("replay_sync_interrupted kind=%s", type(exc).__name__)
                    self.outcome = "failed"
            self._finish()
        except _Retired:
            # Shutdown and cancellation can arrive together while a parse is
            # running. Preserve the cancellation across the next startup.
            if self.run_id and self.cancel.is_set() and not self.outcome:
                self.outcome = "cancelled"
                try:
                    self._save()
                except OSError:
                    log.warning("replay_sync_cancel_receipt_unavailable")
        except _Inactive:
            # A rejected upload can never be retried as an ordinary upload.
            self._show("blocked", "Re-sync authorization expired. Retry Re-sync to check the account’s status.")
        except ApiError as exc:
            self._refused(exc)
        except Exception as exc:
            log.warning("replay_sync_unconfirmed kind=%s", type(exc).__name__)
            self._show("failed", "Re-sync could not finish. Check your connection and disk space, then retry to resume.")
        finally:
            self.retired.set()
            if held:
                self.watcher.set_sync_inventory(False)
                if self.ticket.current(self.state) and self.cell.recent_history:
                    self.cell.recent_history.refresh()
