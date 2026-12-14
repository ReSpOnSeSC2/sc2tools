"""Import-job visibility layer.

The cloud has had a complete bulk-import API (`/v1/import/*`,
``import_jobs`` collection, ``import:progress`` socket fan-out) since
the SaaS cutover — but the agent never listened, so web-triggered
imports created jobs that sat "running" forever, and the agent's own
first-run history backfill (the startup sweep parsing every replay on
disk) happened invisibly.

This module closes the loop WITHOUT building a second parse pipeline.
The watcher + upload queue already do the work; the controller just
counts it and reports it:

  * counters are fed by three hooks the runner chains in —
    ``UploadQueue.on_success`` / ``on_failure`` and the watcher's new
    ``on_replay_skipped`` — so the numbers reflect exactly what the
    real pipeline did;
  * a throttled reporter thread POSTs ``/v1/import/progress`` after
    counters move or the job changes state; the cloud re-emits each
    report to the user's sockets as ``import:progress`` for the live
    card;
  * ``maybe_start_auto_backfill()`` (called once after the watcher
    starts) registers the organic startup sweep as a visible job via
    ``POST /v1/import/agent-start`` when enough un-uploaded replays
    are on disk to be worth a progress card.

Skip-reason semantics: ``ai_game`` and ``resumed_replay`` count as
*completed*: the file was processed and intentionally not uploaded, not a
failure. Both still appear in ``errorBreakdown`` so the UI can explain the
intentional skips.
Other reasons (``parse_failed``, ``player_unresolved``,
``no_result``, upload rejections) count as errors and contribute a
capped ``errorSamples`` entry with the filename so the user can act.
"""

from __future__ import annotations

import logging
import threading
import time
import copy
from contextvars import ContextVar
from functools import wraps
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from .uploader.queue import TerminalUploadError
from .import_progress import ImportRate
from .state import _STATE_SAVE_LOCK

log = logging.getLogger(__name__)

# Reasons that are "the pipeline worked as intended", not failures.
_BENIGN_REASONS = {"ai_game", "resumed_replay"}

# Minimum un-uploaded replay count for the startup sweep to register
# itself as a visible job. Below this the sweep finishes in seconds
# and a progress card would just flash. Re-attaching to a job that is
# already visible is exempt (see ``maybe_start_auto_backfill``).
AUTO_BACKFILL_MIN = 25

# Job statuses the cloud still shows as in progress; mirrors the API's
# agent-start adoption filter.
_UNFINISHED_JOB_STATUSES = frozenset({"scanning", "running", "stalled"})

_REPORT_INTERVAL_SEC = 2.0
_MAX_SAMPLES = 25
_INVENTORY_RETRY_SEC = 60.0
_AUTH_OPERATION = ContextVar("import_auth_operation", default=None)


def _auth_operation(method):
    @wraps(method)
    def scoped(self, *args, **kwargs):
        admission = _AUTH_OPERATION.get()
        if admission is None or admission[0] is not self:
            admission = self._capture_auth()
        if not self._auth_current(admission):
            return
        marker = _AUTH_OPERATION.set(admission)
        try:
            return method(self, *args, **kwargs)
        finally:
            _AUTH_OPERATION.reset(marker)
    return scoped

# Stall guard. ``total`` is a point-in-time estimate from
# ``count_pending()``; files that settle_fail, get dropped by queue
# backpressure, or sit behind a wedged upload worker never invoke a
# counted callback, so ``processed >= total`` may NEVER become true.
# Pre-guard, the reporter heartbeated ``import:progress`` every 10 s
# forever — the web app refreshed continuously even with nothing left
# to sync (observed 2026-06-10/11: job total=12661 outlived the
# session). After this long with zero counter movement we re-check
# the disk; if nothing is actually pending the job is done, and if
# something is pending but nothing has moved the pipeline is wedged.
# A non-empty inventory is reported as ``stalled`` rather than ``done``.
# The reporter then stays attached but silent: no repeated API writes,
# while a later callback can immediately restore the job to ``running``.
# Background sync itself is unaffected.
_STALL_TIMEOUT_SEC = 600.0


class ImportController:
    """Tracks one active import job and reports its progress."""

    def __init__(
        self,
        *,
        api: Any,
        watcher: Any,
        full_resync: Optional[Callable[[], None]] = None,
        list_folders: Optional[Callable[[], List[str]]] = None,
        on_change: Optional[Callable[[Dict[str, Any]], None]] = None,
        on_change_current=None,
        owner_epoch=None,
    ) -> None:
        self._api = api
        self._owner_epoch = owner_epoch
        self._auth_generation = object()
        self._job_auth = None
        self._reporter_auth = None
        self._local_auth = None
        self._watcher = watcher
        self._full_resync = full_resync
        self._list_folders = list_folders or (lambda: [])
        self._on_change = on_change or (lambda _snapshot: None)
        self._on_change_current = on_change_current
        self._rate = ImportRate()
        self._paused = False
        self._connection_held = False
        self._local_snapshot = {"phase": "idle", "total": 0, "completed": 0, "errors": 0, "remaining": 0}
        self._lock = threading.Lock()
        self._job_id: Optional[str] = None
        self._total = 0
        self._completed = 0
        self._errors = 0
        self._breakdown: Dict[str, int] = {}
        self._samples: List[Dict[str, str]] = []
        self._dirty = False
        self._cancelled = False
        self._resume_from_stalled = False
        self._reporter: Optional[threading.Thread] = None
        self._stop = threading.Event()

    def _capture_auth(self):
        with _STATE_SAVE_LOCK:
            return self, self._api, self._auth_generation, self._owner_epoch

    def _auth_current(self, admission=None):
        admission = admission or _AUTH_OPERATION.get()
        with _STATE_SAVE_LOCK:
            return (admission is None or admission[0] is self
                and admission[1] is self._api and admission[2] is self._auth_generation)

    def replace_api(self, api, *, owner_epoch=None):
        # Called under STATE: metadata only, never take the controller lock.
        with _STATE_SAVE_LOCK:
            self._api = api
            self._owner_epoch = owner_epoch
            self._auth_generation = object()

    def _origin_current(self, origin):
        if origin is None:
            return True  # Backward-compatible standalone observers.
        api, epoch = origin
        with _STATE_SAVE_LOCK:
            return (epoch is not None and epoch is self._owner_epoch
                and (api is None or api is self._api))

    def on_owned_upload(self, context, path, exc):
        origin = context.api, context.owner_epoch
        if exc is None:
            self.on_upload_success(path, _origin=origin)
        else:
            self.on_upload_failure(path, exc, _origin=origin)

    def on_owned_skipped(self, ticket, path, reason):
        self.on_replay_skipped(path, reason, _origin=(None, ticket.epoch))

    def bind_authenticated(self, callback, token):
        admission = self._capture_auth()
        def invoke(payload):
            if not token or getattr(admission[1], "device_token", None) != token or not self._auth_current(admission):
                return
            marker = _AUTH_OPERATION.set(admission)
            try:
                callback(payload)
            finally:
                _AUTH_OPERATION.reset(marker)
        return invoke

    # ---------------- pipeline hooks ----------------
    # Chained by the runner into the existing UploadQueue / watcher
    # callbacks. No-ops while no job is active so steady-state play
    # (one replay per game) costs one lock acquire per upload.

    def snapshot(self) -> Dict[str, Any]:
        """Cached counts only: never scans disk or waits for an API request."""
        with self._lock:
            if self._local_auth is not None and not self._auth_current(self._local_auth):
                return {"phase": "idle", "total": 0, "completed": 0, "errors": 0, "remaining": 0}
            return copy.deepcopy(self._local_snapshot)

    @_auth_operation
    def set_hold(self, *, paused=None, connection=None):
        """Exclude deliberate/network holds from the local rate clock."""
        with self._lock:
            if not self._auth_current():
                return
            if paused is not None:
                self._paused = bool(paused)
            if connection is not None:
                self._connection_held = connection != "online"
            snapshot = (dict(self._local_snapshot) if self._auth_current(self._local_auth)
                else {"phase": "idle", "total": 0, "completed": 0, "errors": 0, "remaining": 0})
        # Canonical phases in the desktop cache differ from wire phases.
        snapshot["phase"] = {"scanning": "scan", "importing": "import"}.get(snapshot.get("phase"), snapshot.get("phase"))
        self._publish_local(snapshot)

    def _publish_local(self, body: Dict[str, Any]) -> None:
        with self._lock:
            if not self._auth_current():
                return
            snapshot = dict(body)
            snapshot["phase"] = "done" if body.get("done") else "scanning" if body.get("phase") == "scan" else "idle" if body.get("phase") == "idle" else "importing"
            if body.get("cancelled"):
                snapshot["phase"] = "idle"
            processed = int(body.get("completed", 0)) + int(body.get("errors", 0))
            snapshot.update(self._rate.observe(processed, max(0, int(body.get("remaining", 0))),
                                               active=snapshot["phase"] == "importing" and not body.get("stalled")
                                               and not self._paused and not self._connection_held))
            self._local_snapshot = snapshot
            publication_auth = _AUTH_OPERATION.get() or self._capture_auth()
            self._local_auth = publication_auth
        try:
            if self._auth_current(publication_auth):
                if self._on_change_current is not None:
                    self._on_change_current(copy.deepcopy(snapshot), publication_auth[3])
                else:
                    self._on_change(copy.deepcopy(snapshot))
        except Exception:
            log.debug("import_local_progress_callback_failed")

    def on_upload_success(self, path: Path, *, _origin=None) -> None:  # noqa: ARG002
        with self._lock:
            if self._job_id is None or not self._auth_current(self._job_auth) or not self._origin_current(_origin):
                return
            self._completed += 1
            self._dirty = True

    def on_upload_failure(self, path: Path, exc: Exception, *, _origin=None) -> None:
        # Only FINAL outcomes are accounted here. The queue fires this
        # hook for a transient whole-batch failure (read timeout, 5xx,
        # connection reset) too, but it re-enqueues those jobs — so the
        # same file comes back through ``on_upload_success`` (or a real
        # terminal error) later. Counting the transient hit would fill the
        # card with "N files couldn't be imported" retry noise AND
        # double-count the file once its retry lands. Terminal outcomes
        # subclass ``TerminalUploadError``; everything else is transient
        # and must not touch the tally.
        if not isinstance(exc, TerminalUploadError):
            return
        code = getattr(exc, "import_error_code", "rejected_by_server")
        is_error = getattr(exc, "counts_as_error", True)
        with self._lock:
            if self._job_id is None or not self._auth_current(self._job_auth) or not self._origin_current(_origin):
                return
            if is_error:
                self._errors += 1
                self._bump(code, path, str(exc))
            else:
                # Benign terminal outcome (e.g. a file outside the user's
                # sync window): the pipeline did exactly what the filter
                # asked, so it's a completion, not a failure. Its own
                # breakdown bucket keeps it out of the error tally — same
                # treatment as a vs-AI skip in ``on_replay_skipped``.
                self._completed += 1
                self._breakdown[code] = self._breakdown.get(code, 0) + 1
            self._dirty = True

    def on_replay_skipped(self, path: Path, reason: Optional[str], *, _origin=None) -> None:
        code = reason or "parse_failed"
        with self._lock:
            if self._job_id is None or not self._auth_current(self._job_auth) or not self._origin_current(_origin):
                return
            if code in _BENIGN_REASONS:
                self._completed += 1
                self._breakdown[code] = self._breakdown.get(code, 0) + 1
            else:
                self._errors += 1
                self._bump(code, path, None)
            self._dirty = True

    # ---------------- socket event handlers ----------------

    @_auth_operation
    def handle_scan_request(self, payload: Dict[str, Any]) -> None:
        """``import:scan_request`` — count candidates, report, done."""
        job_id = _job_id_of(payload)
        if not job_id:
            return
        total = self._try_count_pending()
        if total is None:
            self._post_progress({
                "jobId": job_id,
                "total": 0,
                "phase": "scan",
                "message": "inventory_unavailable",
                "stalled": True,
            })
            return
        log.info("import_scan jobId=%s candidates=%d", job_id, total)
        self._post_progress({
            "jobId": job_id,
            "total": total,
            "phase": "scan",
            "message": f"{total} replays eligible for import",
            "done": True,
        })

    @_auth_operation
    def handle_start_request(self, payload: Dict[str, Any]) -> None:
        """``import:start_request`` — adopt the cloud-minted job.

        A legacy force request hands off to the server-authorized history
        worker. Only ordinary imports own a watcher sweep and its counters.
        """
        job_id = _job_id_of(payload)
        if not job_id:
            return
        force = bool(payload.get("force"))
        if force:
            started = False
            try:
                if self._full_resync is not None and self._auth_current():
                    started = self._full_resync() is not False
            except Exception:  # noqa: BLE001
                log.exception("import_start_force_resync_failed")
            self._post_progress({
                "jobId": job_id, "phase": "import", "total": 0, "done": True,
                "message": ("Re-sync requested. Follow progress in the desktop Agent." if started
                            else "Check the desktop Agent for Re-sync status."),
            })
            return
        total = self._try_count_pending()
        if not self._auth_current():
            return
        if total is None:
            log.warning(
                "import_start_inventory_unavailable jobId=%s force=%s",
                job_id, force,
            )
            # Zero here means "unknown", never "nothing to import".
            # Keep the job unfinished while the reporter retries discovery.
            self._activate(job_id, 0, resume_from_stalled=True)
            self._post_progress({
                "jobId": job_id,
                "total": 0,
                "phase": "import",
                "message": "inventory_unavailable",
                "stalled": True,
            })
            try:
                self._watcher.request_immediate_sweep()
            except Exception:  # noqa: BLE001
                log.exception("import_start_sweep_failed")
            return
        log.info(
            "import_start jobId=%s total=%d force=%s", job_id, total, force,
        )
        self._activate(job_id, total)
        if total == 0:
            self._post_progress({
                "jobId": job_id,
                "total": 0,
                "phase": "import",
                "message": "nothing_to_import",
                "done": True,
            })
            self._deactivate()
            return
        self._post_progress({
            "jobId": job_id,
            "total": total,
            "phase": "import",
        })
        try:
            self._watcher.request_immediate_sweep()
        except Exception:  # noqa: BLE001
            log.exception("import_start_sweep_failed")

    @_auth_operation
    def handle_cancel_request(self, payload: Dict[str, Any]) -> None:
        """``import:cancel_request`` — stop tracking the job.

        The server already marked the job cancelled. We stop reporting;
        the watcher's organic sweep keeps syncing at its own pace (it
        always has — cancel stops the *job card*, not background sync).
        """
        job_id = _job_id_of(payload)
        log.info("import_cancel jobId=%s", job_id or "unknown")
        with self._lock:
            self._cancelled = True
        self._publish_local({**self.snapshot(), "cancelled": True})
        self._deactivate()

    @_auth_operation
    def handle_pick_folder_request(self, payload: Dict[str, Any]) -> None:  # noqa: ARG002
        """``import:pick_folder_request`` — report the watched folders.

        The headless agent can't open a native folder dialog; what the
        web actually needs is "which folders is the agent watching",
        which we already know. Reported via /v1/import/host-info.
        """
        folders = []
        try:
            folders = list(self._list_folders())[:16]
        except Exception:  # noqa: BLE001
            log.exception("import_pick_folder_list_failed")
        try:
            admission = _AUTH_OPERATION.get()
            if self._auth_current(admission):
                admission[1].import_host_info({"replayFolders": folders})
        except Exception:  # noqa: BLE001
            log.exception("import_host_info_failed")

    # ---------------- auto backfill ----------------

    @_auth_operation
    def maybe_start_auto_backfill(self, *, force_display=False) -> None:
        """Register the startup sweep as a visible job when it's big.

        Called once by the runner right after ``watcher.start()``. The
        sweep itself runs regardless — this only decides whether the
        user gets a live progress card for it.

        It is also the only way back to a job that outlived an agent
        restart. Re-attaching shows no new card, so the threshold does
        not apply to it: a job whose last few files were still pending at
        restart was otherwise never reported on again, and the website
        kept showing those files as remaining after they synced.
        """
        with self._lock:
            if self._job_id is not None and self._auth_current(self._job_auth):
                return
        total = self._try_count_pending()
        if not self._auth_current():
            return
        if total is None:
            log.info("auto_backfill_not_registered reason=inventory_unavailable")
            return
        if total < AUTO_BACKFILL_MIN and not force_display and not self._unfinished_job_exists():
            log.info(
                "auto_backfill_not_registered candidates=%d threshold=%d",
                total,
                AUTO_BACKFILL_MIN,
            )
            if total:
                self._activate("local:startup", total)
            else:
                self._publish_local({"phase": "idle", "total": 0, "remaining": 0})
            return
        try:
            admission = _AUTH_OPERATION.get()
            if not self._auth_current(admission):
                return
            out = admission[1].import_agent_start({"total": total})
        except Exception as exc:  # noqa: BLE001
            # Offline/older API must not strand the desktop card at its
            # initial inventory while normal background uploads continue.
            log.info("auto_backfill_register_failed: %s", exc)
            if total:
                self._activate("local:offline", total)
            elif force_display:
                self._post_progress({"jobId": "local:offline", "phase": "import", "total": 0,
                                     "completed": 0, "errors": 0, "remaining": 0, "done": True})
            return
        if not self._auth_current():
            return
        job_id = out.get("jobId") if isinstance(out, dict) else None
        if not job_id:
            log.info("auto_backfill_register_no_job_id resp=%r", out)
            if total:
                self._activate("local:unregistered", total)
            elif force_display:
                self._post_progress({"jobId": "local:unregistered", "phase": "import", "total": 0,
                                     "remaining": 0, "done": True})
            return
        # Adopting a job that survived an agent restart (auto-update
        # mid-backfill): seed our counters from the job's prior
        # progress so our absolute reports continue the count instead
        # of re-reporting from zero — which dragged the web card's
        # numbers backwards, then forwards again as we caught up. The
        # server also $max-guards the counters, but seeding keeps the
        # reported numbers (and the card's ETA) continuous. ``total``
        # becomes prior processed + what's still on disk.
        completed = errors = 0
        if out.get("existing"):
            completed = _as_count(out.get("completed"))
            errors = _as_count(out.get("errors"))
            total = completed + errors + total
        log.info(
            "auto_backfill_registered jobId=%s total=%d seeded_completed=%d "
            "seeded_errors=%d existing=%s",
            job_id, total, completed, errors, bool(out.get("existing")),
        )
        if total == 0:
            # Nothing was ever counted and a strict recount found nothing
            # pending: close the job now rather than after a stall window.
            self._post_progress({
                "jobId": str(job_id),
                "total": 0,
                "phase": "import",
                "message": "nothing_to_import",
                "done": True,
            })
            return
        self._activate(
            str(job_id),
            total,
            completed=completed,
            errors=errors,
            resume_from_stalled=(out.get("status") == "stalled"),
        )

    # ---------------- internals ----------------

    def _unfinished_job_exists(self) -> bool:
        """Whether the cloud still shows a job in progress for this account."""
        admission = _AUTH_OPERATION.get() or self._capture_auth()
        if not self._auth_current(admission):
            return False
        lookup = getattr(admission[1], "import_status", None)
        if not callable(lookup):
            return False
        try:
            out = lookup()
        except Exception as exc:  # noqa: BLE001
            log.info("import_status_unavailable: %s", exc)
            return False
        return (
            self._auth_current(admission) and isinstance(out, dict)
            and bool(out.get("jobId"))
            and out.get("status") in _UNFINISHED_JOB_STATUSES
        )

    def _bump(self, code: str, path: Path, message: Optional[str]) -> None:
        """Record a non-benign failure (caller holds the lock)."""
        self._breakdown[code] = self._breakdown.get(code, 0) + 1
        if len(self._samples) < _MAX_SAMPLES:
            sample: Dict[str, str] = {
                "file": path.name,
                "errorCode": code,
            }
            if message:
                sample["message"] = message[:300]
            self._samples.append(sample)

    def _activate(
        self,
        job_id: str,
        total: int,
        *,
        completed: int = 0,
        errors: int = 0,
        resume_from_stalled: bool = False,
    ) -> None:
        with self._lock:
            if not self._auth_current():
                return
            admission = _AUTH_OPERATION.get() or self._capture_auth()
            self._job_auth = admission
            self._job_id = job_id
            self._total = total
            self._completed = completed
            self._errors = errors
            self._breakdown = {}
            self._samples = []
            self._dirty = False
            self._cancelled = False
            self._resume_from_stalled = resume_from_stalled
            self._rate = ImportRate()
            local = self._snapshot_body(job_id, False)
        self._publish_local(local)
        self._stop.clear()
        if (self._reporter is None or not self._reporter.is_alive()
            or self._reporter_auth is None or self._reporter_auth[2] is not admission[2]):
            self._reporter_auth = admission
            self._reporter = threading.Thread(
                target=self._run_reporter, args=(admission,),
                name="sc2tools-import-reporter",
                daemon=True,
            )
            self._reporter.start()

    def _deactivate(self) -> None:
        with self._lock:
            if not self._auth_current():
                return
            self._job_id = None
            self._resume_from_stalled = False
        self._stop.set()

    def stop(self) -> None:
        self._deactivate()
        thr = self._reporter
        if thr is not None:
            thr.join(timeout=3.0)

    def _run_reporter(self, admission):
        marker = _AUTH_OPERATION.set(admission)
        try:
            self._report_loop()
        finally:
            _AUTH_OPERATION.reset(marker)

    def _report_loop(self) -> None:
        last_processed = -1
        last_movement = time.monotonic()
        last_inventory_check = last_movement
        stalled = False
        stalled_remaining: Optional[int] = None
        tracked_job_id: Optional[str] = None
        completion_recount_after = 0.0
        while not self._stop.wait(_REPORT_INTERVAL_SEC):
            with self._lock:
                if not self._auth_current():
                    break
                job_id = self._job_id
                if job_id is None:
                    break
                processed = self._completed + self._errors
                done = self._total > 0 and processed >= self._total
                dirty = self._dirty
                resume_from_stalled = self._resume_from_stalled
                body = self._snapshot_body(job_id, done)
                if dirty or done:
                    self._dirty = False
            now = time.monotonic()
            new_job = job_id != tracked_job_id
            if new_job:
                # A new cloud job can replace a silently-attached stalled
                # tracker without starting a second reporter thread. Reset
                # every per-job clock/state value before interpreting its
                # counters. Seed ``last_processed`` from the first snapshot:
                # adopting an existing stalled job is observation, not real
                # movement, and must not clear the warning by itself.
                tracked_job_id = job_id
                last_processed = processed
                last_movement = now
                last_inventory_check = now
                completion_recount_after = 0.0
                stalled = resume_from_stalled
                stalled_remaining = None
            if resume_from_stalled and self._total == 0:
                # Initial inventory discovery failed. Retry at a bounded
                # cadence and finish only after a successful zero recount.
                if (now - last_inventory_check) >= _INVENTORY_RETRY_SEC:
                    remaining = self._try_count_pending()
                    last_inventory_check = now
                    if remaining is not None:
                        if remaining == 0:
                            body = self._snapshot_body(job_id, True)
                            body["remaining"] = 0
                            body["message"] = "nothing_to_import"
                            done = True
                            dirty = True
                        else:
                            with self._lock:
                                if self._job_id != job_id or not self._auth_current():
                                    continue
                                self._total = remaining
                                self._resume_from_stalled = False
                                body = self._snapshot_body(job_id, False)
                            body["stalled"] = False
                            body["message"] = "import_inventory_recovered"
                            stalled = False
                            stalled_remaining = None
                            last_movement = now
                            dirty = True
            if done and now < completion_recount_after:
                done = False
                body.pop("done", None)
                body.pop("remaining", None)
            elif done:
                # ``total`` is only the inventory observed when tracking
                # began. A live game can arrive during a multi-day resync
                # and reach its terminal callback before older history;
                # processed == original total is therefore not proof that
                # the original backlog is empty. Recount only at this
                # apparent finish line (not on every progress tick).
                remaining = self._try_count_pending()
                last_inventory_check = now
                if remaining is None:
                    completion_recount_after = now + _INVENTORY_RETRY_SEC
                    done = False
                    body.pop("done", None)
                    body.pop("remaining", None)
                    log.warning(
                        "import_completion_inventory_unavailable "
                        "jobId=%s processed=%d total=%d",
                        job_id, processed, self._total,
                    )
                elif remaining > 0:
                    completion_recount_after = 0.0
                    with self._lock:
                        if self._job_id != job_id or not self._auth_current():
                            continue
                        processed = self._completed + self._errors
                        self._total = max(
                            self._total,
                            processed + remaining,
                        )
                        body = self._snapshot_body(job_id, False)
                        self._dirty = False
                    done = False
                    dirty = True
                    log.info(
                        "import_total_reconciled jobId=%s processed=%d "
                        "remaining_on_disk=%d total=%d",
                        job_id, processed, remaining, self._total,
                    )
                else:
                    completion_recount_after = 0.0
                    # Refresh after the inventory walk so callbacks that
                    # landed during it are included in the final payload.
                    with self._lock:
                        if self._job_id != job_id or not self._auth_current():
                            continue
                        processed = self._completed + self._errors
                        body = self._snapshot_body(job_id, True)
                    body["remaining"] = 0
            if not new_job and processed != last_processed:
                last_processed = processed
                last_movement = now
                if stalled:
                    # The watcher recovered after a stalled inventory
                    # report. Explicitly restore this same job to running;
                    # an ordinary stale report must never resurrect a
                    # cancelled job.
                    stalled = False
                    stalled_remaining = None
                    body["stalled"] = False
                    body["message"] = "import_progress_resumed"
                    dirty = True
            elif (
                not done
                and (now - last_movement) >= _STALL_TIMEOUT_SEC
                and (
                    not stalled
                    or (now - last_inventory_check) >= _STALL_TIMEOUT_SEC
                )
            ):
                # No counter movement for the full stall window. Check
                # what's actually left on disk. A failed inventory read
                # is UNKNOWN, never zero: it must not manufacture a
                # successful completion.
                remaining = self._try_count_pending()
                last_inventory_check = now
                if remaining is None:
                    log.warning(
                        "import_job_inventory_unavailable jobId=%s "
                        "processed=%d total=%d",
                        job_id, processed, self._total,
                    )
                    # Avoid rescanning every reporter tick. Retain the
                    # truthful current state and retry after one stall
                    # window, or sooner if a callback moves the count.
                    last_movement = now
                    continue
                log.warning(
                    "import_job_stalled jobId=%s processed=%d total=%d "
                    "remaining_on_disk=%d stall_sec=%.0f "
                    "(background sync continues)",
                    job_id, processed, self._total, remaining,
                    now - last_movement,
                )
                body["remaining"] = remaining
                if remaining == 0:
                    done = True
                    body["done"] = True
                    body["message"] = "import_complete"
                elif not stalled or remaining != stalled_remaining:
                    stalled = True
                    stalled_remaining = remaining
                    body["stalled"] = True
                    body["message"] = "import_stalled_background_continues"
                    dirty = True
            # No unchanged heartbeat: movement and state transitions are
            # enough for the socket card, while REST polling remains the
            # fallback. This avoids one database write and fan-out every
            # ten seconds for a backlog that may run for days.
            self._publish_local(body)
            if dirty or done:
                self._post_progress(body)
            if done:
                log.info(
                    "import_job_done jobId=%s completed=%d errors=%d total=%d",
                    job_id,
                    body.get("completed", 0),
                    body.get("errors", 0),
                    body.get("total", 0),
                )
                self._deactivate()
                break

    def _snapshot_body(self, job_id: str, done: bool) -> Dict[str, Any]:
        """Build the progress payload (caller holds the lock)."""
        body: Dict[str, Any] = {
            "jobId": job_id,
            "total": self._total,
            "completed": self._completed,
            "errors": self._errors,
            "remaining": max(
                0, self._total - self._completed - self._errors,
            ),
            "phase": "import",
        }
        if self._breakdown:
            body["errorBreakdown"] = dict(self._breakdown)
        if self._samples:
            body["errorSamples"] = list(self._samples)
        if done:
            body["done"] = True
        return body

    @_auth_operation
    def _post_progress(self, body: Dict[str, Any]) -> None:
        admission = _AUTH_OPERATION.get() or self._capture_auth()
        if not self._auth_current(admission):
            return
        self._publish_local(body)
        if str(body.get("jobId", "")).startswith("local:"):
            return  # Offline/manual desktop progress is never a cloud job ID.
        try:
            if self._auth_current(admission):
                admission[1].import_progress(body)
        except Exception as exc:  # noqa: BLE001
            # Reporting is best-effort: a flaky network must never
            # disturb the parse/upload pipeline it's narrating.
            log.debug("import_progress_post_failed: %s", exc)

    @_auth_operation
    def _try_count_pending(self) -> Optional[int]:
        """Return the pending inventory, or ``None`` when it is unknown.

        Inventory failures must never be interpreted as an empty disk and a
        successful job. Every caller uses this strict form; on unknown the
        auto-backfill prompt simply declines to mount or re-attach.
        """
        previous = self.snapshot()
        self._publish_local({**previous, "phase": "scan", "done": False, "inventoryKnown": False})
        try:
            remaining = max(0, int(self._watcher.count_pending()))
            if not self._auth_current():
                return None
            restored = {**previous, "phase": "import", "inventoryKnown": True, "inventoryCount": remaining}
            if not restored.get("jobId"):
                restored.update(total=remaining, remaining=remaining)
            self._publish_local(restored)
            return remaining
        except Exception:  # noqa: BLE001
            log.exception("count_pending_failed")
            return None


def _as_count(value: Any) -> int:
    """Coerce a wire counter to a non-negative int (0 on junk)."""
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _job_id_of(payload: Any) -> Optional[str]:
    if not isinstance(payload, dict):
        return None
    raw = payload.get("jobId")
    if isinstance(raw, str) and raw:
        return raw
    return None
