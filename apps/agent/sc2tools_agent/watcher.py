"""Replay-folder watcher.

Two modes — both ALWAYS run:

  1. Live (watchdog FS events). The instant SC2 finishes writing a
     replay, watchdog fires on_created, we wait for the file to settle,
     parse, and enqueue an upload.

  2. Periodic sweep (the ``poll_interval_sec`` thread). It drains a cached
     newest-first inventory every N seconds, checks a lightweight directory
     fingerprint for missed filesystem events, and refreshes the full
     filesystem snapshot at most once per minute when nothing changed. This
     catches OneDrive / cloud-sync cases without re-statting and sorting a
     10k-file library on every parser wave. Each sweep also re-runs folder
     discovery, so a Multiplayer folder SC2 creates after startup (a new
     region, handle, or the PTR) is swept and handed to the observer.

Both code paths funnel into ``_handle_replay`` which is idempotent on
the dedupe set in ``state.uploaded``.

Concurrency mode (re-enabled v0.5.8):

The parse step dispatches through one of two executor types:

  * ``ProcessPoolExecutor`` (default in v0.5.8+). Each worker is a real
    OS process with its own GIL, so ``parse_concurrency=N`` delivers
    actual N-way parallelism for the CPU-bound sc2reader pipeline.
    Measured ~5× wall-clock speedup on a 12k-replay backfill vs. the
    thread-pool fallback below.

  * ``ThreadPoolExecutor`` (fallback). Used when (a) the user
    explicitly opts out via ``SC2TOOLS_PARSE_USE_PROCESSES=0`` or (b)
    the boot-time process-pool probe fails (e.g. the frozen-exe spawn
    path is broken on this user's install). Threads still serialise on
    the GIL but the watcher continues to function — graceful
    degradation rather than a hard crash.

The v0.3.9 attempt at process mode shipped enabled and crashed every
child during spawn on PyInstaller windowed exes (``BrokenProcessPool``
with empty repr). v0.3.10 disabled the feature entirely. v0.5.8
re-enables it with three guardrails: (1) the worker explicitly
re-bootstraps the analyzer ``sys.path`` in the child via
``bootstrap_analyzer_path()``, (2) a synthetic smoke-test child runs
once at boot to detect any spawn-time failure before real replays are
in flight, and (3) a runtime catch in ``_submit_parse`` swaps in a
ThreadPoolExecutor mid-session if a worker dies unexpectedly.
"""

from __future__ import annotations

import heapq
import itertools
import logging
import logging.handlers
import math
import multiprocessing
import os
import threading
import time
from collections import deque
from concurrent.futures import (
    CancelledError,
    Executor,
    Future,
    ProcessPoolExecutor,
    ThreadPoolExecutor,
)
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from typing import Callable, Iterable, Optional, Tuple

from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer
from watchdog.observers.api import ObservedWatch

from .config import AgentConfig, PARSE_CONCURRENCY_USEFUL_MAX
from .analysis_provenance import ParsedGame, as_parsed_game, capture_provenance
from .replay_finder import (
    all_multiplayer_dirs,
    drop_nested_folders,
    is_watch_later_replay, path_key,
    watched_replay_folders,
)
from .replay_files import temporarily_unreadable
from .replay_pipeline import (
    SKIP_ANALYSIS_FAILED,
    SKIP_FILE_UNSTABLE,
    SKIP_PARSE_FAILED,
    AnalyzerImportError,
    parse_replay_for_cloud_ex,
    capture_unresolved_candidates,
    owned_replay_identity,
)
from .game_activity import GameActivityGate, background_workers, lower_worker_priority as _lower_worker_priority, on_battery
from .state import AgentState, save_state, _STATE_SAVE_LOCK
from .sync_retry import replay_ticket
from .sync_filter import SyncFilter
from .uploader.queue import UploadJob, UploadQueue

log = logging.getLogger(__name__)

# Per-worker log cap. Workers mostly emit one throughput line per parse
# plus sc2reader warnings, so 2 MB x (1 backup) per process is plenty;
# the parent prunes stale files from previous sessions at startup.
WORKER_LOG_MAX_BYTES = 2 * 1024 * 1024

REPLAY_SUFFIX = ".SC2Replay"
SETTLE_TIMEOUT_SEC = 15
SETTLE_POLL_SEC = 1.0
# Consecutive settle failures, with the file observed unchanged, before a
# replay is recorded as unreadable. A replay SC2 is still writing settles
# within an attempt or two and changes size in between; one left empty by
# an interrupted save fails identically forever, so without a terminal
# outcome it was re-queued every sweep and the import card never finished.
_SETTLE_FAILURE_LIMIT = 3
# A replay OneDrive hasn't downloaded yet, or that another program holds open,
# stays unmarked and is tried again after each of these waits. One more failure
# after the last wait records the skip the parse produced (parse_failed or
# analysis_failed), which Retry, a full Re-sync and the next update retry.
_UNAVAILABLE_RETRY_SEC = (60.0, 300.0, 900.0)

# Boot-time probe budget. A healthy spawn on Windows takes ~1–3 s
# (cold) or ~0.5 s (warm); 30 s is the upper bound we'll wait before
# declaring the pool dead and falling back to threads. Keeping this
# generous avoids spurious fallbacks on slow / antivirus-heavy
# machines where the very first child spawn eats a few extra seconds
# while Windows Defender scans the freshly-written exe.
_PROBE_TIMEOUT_SEC = 30.0

# How many consecutive worker crashes via the done-callback path
# trigger a proactive runtime fallback to threading mode. One bad
# replay can legitimately crash a worker (memory corruption inside
# sc2reader on a malformed MPQ archive), so a single strike is not
# evidence the pool is broken. Three in a row is.
_PROCESS_CRASH_STRIKES_THRESHOLD = 3

# Sweep-side congestion gate. When the upload queue is backed up past
# this depth (slow / unreachable API), submitting more parses only
# burns CPU on work that ``UploadQueue.submit`` will defer anyway —
# and during the 2026-06-10 incident it buried the parse pool under
# ~12k pending futures that all got cancelled at shutdown. Pausing
# the sweep until the queue drains below the limit keeps the pipeline
# responsive; nothing is lost because the next sweep cycle re-walks
# the folders. Queue capacity is 1000, so 500 leaves headroom for
# parses already in flight to land without hitting ``queue.Full``.
_UPLOAD_QUEUE_SOFT_LIMIT = 500

# Keep the executor's internal FIFO bounded as well. Upload-queue depth
# cannot see parse futures that have been submitted but have not produced
# an UploadJob yet; a fast filesystem sweep could therefore enqueue all
# 12k historical replays before the first parse completed. Four waves of
# workers preserves throughput without letting a resync monopolise memory
# or bury ordinary maintenance work behind thousands of futures.
_PARSE_INFLIGHT_MIN = 32
_PARSE_INFLIGHT_MAX = 256
_PARSE_INFLIGHT_WAVES = 4

# Replays this fresh use the dedicated live-parse lane. A backfill can
# place thousands of historical parses into the normal executor's FIFO;
# without a separate lane, the replay from a game that just ended waits
# behind the entire backlog. Thirty minutes matches the replay pipeline's
# existing "live game" freshness window and also covers a missed watchdog
# event picked up by the next periodic sweep.
_LIVE_REPLAY_MAX_AGE_SEC = 30 * 60

# A sweep uses mtime only as a fallback signal, and OneDrive can stamp a
# whole restored library with "now". Admit just the newest eligible file
# per account root to the latency-sensitive lane on each sweep; watchdog
# events still bypass this cap immediately. This prevents a mass cloud
# restore from rebuilding an unbounded FIFO in the one-thread live lane.
_SWEEP_LIVE_PER_ROOT_LIMIT = 1

# The full replay inventory is expensive on large OneDrive libraries (several
# seconds for 10k+ files). Keep a reusable, newest-first backlog and refresh it
# periodically for missed filesystem events. Worker completions refill from
# this backlog immediately, so parser capacity no longer waits for the next
# 10-second filesystem walk. Watchdog remains the authoritative fast path for
# genuinely new games.
_HISTORY_INVENTORY_REFRESH_SEC = 60.0


def _child_smoke_test() -> Tuple[str, str]:
    """Synthetic worker payload — runs ONCE in a probe child at boot.

    Mirrors the work ``_parse_in_worker`` does at startup (re-bootstrap
    the analyzer ``sys.path``, then import the analyzer's deep-parse
    entry point) without needing a real replay file. Returns a
    ``("ok", diagnostic)`` tuple on success; raises on failure (which
    surfaces in the caller as a ``Future.result()`` exception).

    Why a synthetic probe rather than just queueing a real replay and
    catching the resulting ``BrokenProcessPool``: a real-replay spawn
    failure orphans the user's first uploaded game (or worse, every
    replay in a multi-thousand backfill). The probe lets us detect a
    broken spawn path BEFORE any user-visible work is queued, so the
    fallback to ``ThreadPoolExecutor`` is invisible to the user beyond
    a single WARNING line in agent.log.
    """
    from .replay_pipeline import bootstrap_analyzer_path
    bootstrap_analyzer_path()
    # Importing ``core.sc2_replay_parser`` is the load-bearing assertion:
    # it's the actual module ``parse_replay_for_cloud`` reaches for, and
    # historically the one that triggered the v0.3.9 BrokenProcessPool
    # crash when the child's sys.path didn't include the reveal core.
    from core.sc2_replay_parser import parse_deep  # type: ignore # noqa: F401
    return ("ok", f"pid={os.getpid()}")


def _probe_process_pool() -> Tuple[bool, Optional[str]]:
    """Run ``_child_smoke_test`` in a one-worker ProcessPoolExecutor.

    Returns ``(True, None)`` if the child spawned, executed, and
    returned within ``_PROBE_TIMEOUT_SEC`` seconds. Returns
    ``(False, reason)`` on any failure: spawn error, import error
    inside the child, timeout, or unexpected return shape. The reason
    string goes straight into the WARNING log so support has something
    to triage with — most of the value here comes from including the
    exception type+repr, which is what was missing from the v0.3.9
    "parse_worker_crashed:" lines.

    Always shuts the probe pool down with ``cancel_futures=True`` and
    ``wait=True`` so we don't leak a zombie subprocess if the probe
    failed partway through (the child may have started but never
    finished its return).
    """
    ctx = multiprocessing.get_context("spawn")
    executor = ProcessPoolExecutor(max_workers=1, mp_context=ctx)
    try:
        try:
            future = executor.submit(_child_smoke_test)
        except Exception as exc:  # noqa: BLE001
            return False, f"submit_failed type={type(exc).__name__} repr={exc!r}"
        try:
            result = future.result(timeout=_PROBE_TIMEOUT_SEC)
        except BrokenProcessPool as exc:
            return False, f"broken_process_pool repr={exc!r}"
        except TimeoutError as exc:
            return False, f"probe_timeout after_sec={_PROBE_TIMEOUT_SEC}"
        except Exception as exc:  # noqa: BLE001
            return False, f"child_raised type={type(exc).__name__} repr={exc!r}"
        if not (isinstance(result, tuple) and result and result[0] == "ok"):
            return False, f"unexpected_probe_result repr={result!r}"
        return True, None
    finally:
        # Children must be reaped synchronously here. ``wait=True`` is
        # critical on Windows — without it the executor returns before
        # the spawned python.exe has cleaned up its handle to the
        # frozen exe, which on a few user installs holds a file lock
        # the auto-updater would later fail to release.
        try:
            executor.shutdown(wait=True, cancel_futures=True)
        except Exception:  # noqa: BLE001
            log.exception("probe_pool_shutdown_failed")


def _parse_pool_use_processes_env() -> bool:
    """Resolve the ``SC2TOOLS_PARSE_USE_PROCESSES`` env var.

    Default ON in v0.5.8+. Only the explicit OFF strings ("0", "false",
    "off", case-insensitive, leading/trailing whitespace tolerated)
    disable process mode. Anything else — unset, "1", "true", garbage
    — keeps process mode enabled, on the principle that the boot
    probe will catch any actual breakage and fall back automatically.
    """
    raw = os.environ.get("SC2TOOLS_PARSE_USE_PROCESSES", "")
    return raw.strip().lower() not in {"0", "false", "off", "no"}


def quiet_sc2reader() -> None:
    """Keep sc2reader's per-event errors out of the logs.

    sc2reader logs an ERROR for every replay event it can't name (13,808 of
    one PC's agent.log lines) and puts player names in them. The analyzer
    reports real parse failures itself.
    """
    logging.getLogger("sc2reader").setLevel(logging.CRITICAL)


def _install_worker_log_handler(state_dir_str: str) -> None:
    """Wire the child's root logger to a per-process worker log file.
    Idempotent and safe to call from any number of workers.

    Why this exists: ``ProcessPoolExecutor`` children don't inherit the
    parent's log handlers (spawn-mode start method re-runs ``__main__``
    fresh). Without this hook every ``log.info(...)`` call inside the
    worker — ``replay_payload_ready``, ``my_mmr_unresolved``,
    sc2reader's ``ContextLoader`` warnings — writes to the child's
    default stderr handler, which on a PyInstaller windowed exe
    points at the void. Throughput is invisible and worker-side
    diagnostics are unrecoverable on a user install.

    Why a per-process ``agent-worker-<pid>.log`` instead of the shared
    ``agent.log``: an earlier revision appended straight to the
    parent's file, but on Windows ``RotatingFileHandler.doRollover``'s
    ``os.rename`` fails with ``PermissionError`` while ANY handle is
    open — and the workers held theirs for the pool's whole lifetime,
    so during a heavy backfill the main log could never rotate and grew
    without bound (logging swallows the error silently). Each worker
    owning its own small rotating file makes rollover single-process
    (safe) on both sides. The parent prunes stale worker logs at
    startup (see runner ``_prune_worker_logs``).
    """
    # Idempotency guard. The first call sets the marker; later calls
    # in the same child (e.g. multiple parses dispatched to the same
    # warmed-up worker) skip handler creation entirely.
    root = logging.getLogger()
    if getattr(root, "_sc2tools_worker_handler", False):
        return
    log_dir = Path(state_dir_str) / "logs"
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        # Don't crash the worker if log dir creation races; the worst
        # case is the worker's diagnostics stay silent for this call.
        return
    log_path = log_dir / f"agent-worker-{os.getpid()}.log"
    try:
        handler = logging.handlers.RotatingFileHandler(
            str(log_path),
            maxBytes=WORKER_LOG_MAX_BYTES,
            backupCount=1,
            encoding="utf-8",
        )
    except OSError:
        return
    formatter = logging.Formatter(
        "%(asctime)s %(levelname)s %(name)s | %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    handler.setFormatter(formatter)
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    quiet_sc2reader()
    setattr(root, "_sc2tools_worker_handler", True)


def _parse_with_candidates(parser, *args, owned_toons=None, owned_hint=None, **kwargs):
    provenance = capture_provenance()
    with owned_replay_identity(owned_toons, owned_hint), capture_unresolved_candidates() as candidates:
        game, reason = parser(*args, **kwargs)
    return ParsedGame(game, provenance) if game is not None else None, reason, candidates


def _parse_in_worker(path_str: str, state_dir_str: str, owned_toons=None, owned_hint=None) -> tuple:
    """Top-level worker function — runs in the parse pool.

    Lives at module scope (not as a method) because
    ``ProcessPoolExecutor`` needs a picklable callable: bound methods
    on instances with file handles / threading primitives won't
    pickle. Returns a 3-tuple ``(kind, path_str, payload)`` so the
    parent thread can dispatch on ``kind`` without sharing a ``state``
    object across the process boundary:

      * ``("game", path_str, ParsedGame)`` → enqueue for upload
      * ``("skipped", path_str, reason)``  → mark as permanently
                                              skipped in ``state.uploaded``
                                              (reason = SKIP_* code or None)
      * ``("analyzer_error", path_str, str)`` → systemic import error;
                                              do NOT mark skipped
      * ``("settle_failed", path_str, None)`` → file size never
                                              stabilised within the
                                              timeout
      * ``("analysis_failed", path_str, str)`` → unexpected per-file
                                              error; recorded as a
                                              terminal skip
      * ``("file_unavailable", path_str, reason)`` → a cloud placeholder
                                              or a file in use; retried
                                              later, then skipped as
                                              ``reason``

    The function is intentionally process-mode-safe: it imports
    everything fresh, runs the file-settle loop in the worker (so
    we don't pay 15 s of parent-side wall clock per replay), and
    returns a plain dataclass over the IPC boundary.

    First-line invariant: ``bootstrap_analyzer_path()`` MUST run
    before any other import or call. PyInstaller's spawn-mode child
    doesn't inherit the parent's ``sys.path`` mutations, so without
    this explicit re-bootstrap the lazy ``from core.sc2_replay_parser
    import …`` inside ``parse_replay_for_cloud`` fails with an
    ImportError that the parent then sees as a ``BrokenProcessPool``
    with no readable detail. This was the v0.3.9 incident and the
    direct reason process mode was disabled in v0.3.10.
    """
    # Ordered imports: bootstrap_analyzer_path FIRST, before the other
    # replay_pipeline names — even though importing the module already
    # triggers the module-scope ``_ensure_analyzer_on_path()`` call,
    # going through the public name documents the dependency and
    # makes the worker robust to any future refactor that lazies the
    # module-scope call.
    from .replay_pipeline import bootstrap_analyzer_path
    bootstrap_analyzer_path()

    if owned_toons == ():
        return ("identity_pending", path_str, None)

    # Worker-side logging. By default the child process has no log
    # handlers configured (spawn doesn't inherit the parent's), and a
    # PyInstaller windowed exe has stderr redirected to /dev/null —
    # so any ``log.info(...)`` call inside the worker (e.g.
    # ``replay_payload_ready`` from inside ``parse_replay_for_cloud``,
    # the analyzer-side ``my_mmr_unresolved`` diagnostics, sc2reader's
    # tracker-bug warnings) silently vanishes. ``_install_worker_log_handler``
    # is idempotent (only adds the handler on the first call within
    # the child) and routes every log record into a per-process
    # ``state_dir/logs/agent-worker-<pid>.log`` — deliberately NOT the
    # parent's agent.log, whose Windows rotation breaks while another
    # process holds a handle open (see the handler's docstring).
    if state_dir_str:
        _install_worker_log_handler(state_dir_str)

    from pathlib import Path as _Path  # re-imported in child process
    from .replay_pipeline import (
        AnalyzerImportError as _AnalyzerImportError,
        parse_replay_for_cloud_ex as _parse_ex,
    )

    path = _Path(path_str)
    state_dir = _Path(state_dir_str) if state_dir_str else None
    if not _wait_for_file_ready(path, SETTLE_TIMEOUT_SEC):
        return ("settle_failed", path_str, None)
    try:
        game, reason, candidates = _parse_with_candidates(_parse_ex,
            path,
            owned_toons=owned_toons,
            owned_hint=owned_hint,
            state_dir=state_dir,
            resolve_pulse=False,
        )
    except _AnalyzerImportError as exc:
        return ("analyzer_error", path_str, str(exc))
    except Exception as exc:  # noqa: BLE001
        if temporarily_unreadable(path):
            return ("file_unavailable", path_str, SKIP_ANALYSIS_FAILED)
        # Returned rather than raised: a raised exception reached the parent
        # as an anonymous worker crash with no terminal outcome, so this one
        # replay was re-parsed on every sweep and never uploaded or skipped.
        log.warning("replay_analysis_failed file=%s", path.name, exc_info=True)
        return (
            "analysis_failed",
            path_str,
            f"{type(exc).__name__}: {exc}"[:500],
        )
    if not game:
        if reason == SKIP_PARSE_FAILED and temporarily_unreadable(path):
            return ("file_unavailable", path_str, SKIP_PARSE_FAILED)
        # Carry the skip-reason code over the IPC boundary so the
        # parent can persist it (``skipped:<reason>``) and report it
        # to the import-progress UI.
        payload = {"reason": reason, "unresolved": candidates} if reason == "player_unresolved" and candidates else reason
        return ("skipped", path_str, payload)
    return ("game", path_str, game)


class ReplayWatcher:
    """Owns the watchdog observer + the periodic sweeper."""

    def __init__(
        self,
        *,
        cfg: AgentConfig,
        state: AgentState,
        upload: UploadQueue,
        on_replay_skipped: Optional[Callable[[Path, Optional[str]], None]] = None,
        on_owned_skipped: Optional[Callable] = None,
        on_capture_notice: Optional[Callable[[str], None]] = None,
        activity_gate=None,
        on_roots_changed: Optional[Callable[[list[Path]], None]] = None,
        on_unresolved: Optional[Callable] = None,
    ) -> None:
        self._activity_gate = activity_gate or GameActivityGate(enabled=False)
        self._cfg = cfg
        self._state = state
        self._upload = upload
        # Optional observer for per-file skips (AI/resumed game, parse
        # failure, unresolved player). The import controller uses it to feed
        # the cloud's import-progress breakdown; everything else can leave
        # it unset.
        self._on_replay_skipped = on_replay_skipped
        self._on_owned_skipped = on_owned_skipped
        self._on_unresolved = on_unresolved
        self._on_capture_notice = on_capture_notice
        # Told the new folder list whenever a sweep starts or stops
        # watching a folder, so the tray and dashboard list stay current.
        self._on_roots_changed = on_roots_changed
        self._stop = threading.Event()
        self._observer: Optional[Observer] = None
        # Observer watch per root, keyed by ``path_key``, and the roots
        # whose watch could not be scheduled. Guarded by ``_roots_lock``
        # together with ``_roots``.
        self._watches: dict[str, ObservedWatch] = {}
        self._watch_failures: set[str] = set()
        self._sweeper: Optional[threading.Thread] = None
        # Resolve which parse-pool flavour to use up-front. The
        # boot-time probe inside ``_make_parse_executor`` is the only
        # place a ProcessPoolExecutor is allowed to be created — every
        # other code path goes through the resolved ``self._executor``
        # without caring about the underlying type. This isolates the
        # spawn-time fragility (PyInstaller frozen-exe edge cases) to
        # a single, well-logged decision point.
        executor, uses_processes = self._make_parse_executor()
        self._executor: Executor = executor
        self._uses_processes: bool = uses_processes
        # Fresh replays must never sit behind a full-history resync in
        # the normal executor's FIFO. One parent-process thread is
        # enough for live play (SC2 creates at most one replay at a
        # time) and works even when the process pool had to fall back.
        self._live_executor: Executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="sc2tools-live-parse",
        )
        # mtime-based sweep fallbacks are less authoritative than real
        # watchdog creation events (OneDrive can stamp restored history
        # with "now"). Keep them on a separate single-thread lane so a
        # slow restored file can never sit in front of the game SC2 just
        # finished writing.
        self._sweep_live_executor: Executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="sc2tools-sweep-live-parse",
        )
        # Engine capture runs in the parent, where it shares the website's
        # recorder lock and can report notices. Keep parser result callbacks
        # free: blocking the process-pool manager would stall every replay.
        # Captures retain their existing inflight slots, bounding this queue
        # by the same backpressure used for historical parsing.
        self._capture_executor: Executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="sc2tools-auto-capture",
        )
        self._capture_queue: list[tuple[int, int, Path, object]] = []
        self._capture_queue_lock = threading.Lock()
        self._capture_sequence = itertools.count()
        self._capture_draining = False
        self._capture_active = False
        self._inflight: set[str] = set()
        self._inflight_lock = threading.Lock()
        self._history_backlog: deque[tuple[Path, float]] = deque()
        self._history_lock = threading.Lock()
        self._history_drain_lock = threading.Lock()
        self._sync_inventory = threading.Event()
        self._sweep_lock = threading.Lock()
        self._history_last_refresh = 0.0
        self._history_refresh_generation = 0
        self._history_completed_generation = -1
        self._history_root_signatures: dict[
            str,
            tuple[int | None, tuple[int, int, int] | None],
        ] = {}
        self._history_pause_invalidated = False
        self._sweep_live_lock = threading.Lock()
        self._sweep_live_paths: dict[str, str] = {}
        self._sweep_live_roots: set[str] = set()
        # path -> (file signature at the last settle failure, consecutive
        # failures with that same signature). See ``_record_settle_failure``.
        self._settle_failures: dict[
            str, tuple[tuple[int, int] | None, int]
        ] = {}
        self._settle_failures_lock = threading.Lock()
        # path -> (attempts, monotonic time of the next try). See
        # ``_record_unavailable``.
        self._unavailable: dict[str, tuple[int, float]] = {}
        self._unavailable_lock = threading.Lock()
        self._parse_inflight_limit = max(
            _PARSE_INFLIGHT_MIN,
            min(
                _PARSE_INFLIGHT_MAX,
                int(self._cfg.parse_concurrency) * _PARSE_INFLIGHT_WAVES,
            ),
        )
        # Lock covering swaps of ``self._executor`` and
        # ``self._uses_processes``. Submission threads (the watchdog
        # observer and the sweep loop) read ``self._executor`` under
        # the lock and the runtime-fallback path inside
        # ``_submit_parse`` mutates them under the same lock. Without
        # this, two concurrent submissions hitting a broken pool could
        # each construct their own replacement ThreadPoolExecutor and
        # one would leak.
        self._executor_lock = threading.Lock()
        self._roots: list[Path] = []
        # Guards swaps of ``self._roots``. Pre-v0.5.8 the periodic
        # sweep was the only writer, so a plain assignment was safe
        # under the GIL. ``request_immediate_sweep`` (added v0.5.8)
        # spawns a parallel sweep thread that may also write
        # ``self._roots`` if a resync is in flight, so we serialise
        # writes (and the mutating discovery + acknowledge sequence)
        # behind this lock to avoid double-listing the same root.
        self._roots_lock = threading.Lock()
        # Throttle the systemic "analyzer not loadable" log so a stuck
        # bundle doesn't fill agent.log with thousands of identical
        # errors (one per replay × however many SC2 has on disk).
        self._analyzer_unavailable: bool = False
        self._analyzer_error_logged_at: float = 0.0
        # Strike counter for the proactive runtime fallback. The
        # original v0.5.8 fallback only triggered when ``submit()``
        # raised ``BrokenProcessPool``; that's correct for a hard pool
        # failure but misses the slower-burn pattern where individual
        # workers die mid-parse, surface as ``future.result()``
        # exceptions in ``_on_worker_done``, and the parent keeps
        # blindly submitting more work that's about to fail. After
        # ``_PROCESS_CRASH_STRIKES_THRESHOLD`` consecutive worker
        # crashes via the done-callback path we proactively swap the
        # pool. Resets to 0 on any clean worker return so a single
        # transient crash (e.g. a corrupt replay file) doesn't push
        # us into threading mode permanently.
        self._process_crash_strikes: int = 0

    def _make_parse_executor(self) -> tuple[Executor, bool]:
        """Resolve the parse-pool implementation for this session.

        Resolution order:

          1. If ``SC2TOOLS_PARSE_USE_PROCESSES`` is "0"/"false"/"off"
             (case-insensitive), use ``ThreadPoolExecutor`` directly.
             This is the explicit user opt-out — skip the probe so we
             don't pay a 1–3 s spawn delay at boot just to throw the
             result away.

          2. Otherwise, run ``_probe_process_pool()``. On success,
             construct a ``ProcessPoolExecutor`` with explicit
             ``mp_context=spawn`` and the user's
             ``parse_concurrency`` worker count. Log the chosen mode
             so the user can grep agent.log to confirm.

          3. On probe failure, fall back to ``ThreadPoolExecutor``
             with a single WARNING that includes the probe's reason
             string. Do NOT re-probe later — once the agent has
             committed to threading mode for this session, stay there.
             A new attempt happens on the next agent restart.

        Returns ``(executor, uses_processes)``. The ``uses_processes``
        flag drives the result-handling fork in ``_submit_parse``.
        """
        mode = getattr(self._state, "background_import_speed", None)
        workers = background_workers(mode, PARSE_CONCURRENCY_USEFUL_MAX) if mode else self._cfg.parse_concurrency
        if not _parse_pool_use_processes_env():
            log.info(
                "parse_pool_mode=thread workers=%d reason=env_opt_out",
                workers,
            )
            return (
                ThreadPoolExecutor(
                    max_workers=workers,
                    thread_name_prefix="sc2tools-parse",
                    initializer=_lower_worker_priority, initargs=(mode or "balanced", False),
                ),
                False,
            )
        ok, err = _probe_process_pool()
        if not ok:
            log.warning(
                "parse_pool_probe_failed err=%s falling_back_to_threads",
                err,
            )
            log.info(
                "parse_pool_mode=thread workers=%d reason=probe_failed",
                workers,
            )
            return (
                ThreadPoolExecutor(
                    max_workers=workers,
                    thread_name_prefix="sc2tools-parse",
                    initializer=_lower_worker_priority, initargs=(mode or "balanced", False),
                ),
                False,
            )
        ctx = multiprocessing.get_context("spawn")
        log.info("parse_pool_mode=process workers=%d", workers)
        return (
            ProcessPoolExecutor(max_workers=workers, mp_context=ctx,
                                initializer=_lower_worker_priority, initargs=(mode or "balanced", True)),
            True,
        )

    def start(self) -> None:
        roots = self._discover_roots()
        if not roots:
            log.warning(
                "no_replay_dirs_found; agent will park until one appears.",
            )
        # Start the observer before scheduling, so a folder that vanished
        # since discovery fails its own watch instead of the whole start.
        self._observer = Observer()
        self._observer.start()
        with self._roots_lock:
            self._roots = roots
            self._sync_observer_watches()
        self._sweeper = threading.Thread(
            target=self._sweep_loop, name="sc2tools-sweep", daemon=True,
        )
        self._sweeper.start()
        # On startup, run one immediate sweep so any replays played
        # while the agent was off get picked up. Spawned as a plain
        # daemon thread rather than going through ``self._executor``
        # because (a) sweeping is I/O-bound and doesn't need to share
        # the parse pool, and (b) when the parse pool is a
        # ``ProcessPoolExecutor`` the bound-method ``self._sweep_once``
        # is not safely picklable.
        threading.Thread(
            target=self._sweep_once, name="sc2tools-startup-sweep", daemon=True,
        ).start()

    def request_immediate_sweep(self) -> None:
        """Run one extra sweep RIGHT NOW on a daemon thread.

        Called by the runner immediately after a filter Save so the
        user doesn't have to wait up to ``poll_interval_sec`` for the
        new filter to bite. The existing ``_sweep_loop`` keeps running
        on its normal cadence — this method is purely additive.

        We deliberately do NOT signal the existing loop's
        ``Event.wait`` to wake it: that would wake it once, but the
        next iteration would still wait the full poll interval. A
        separate thread decouples the immediate sweep from the steady
        cadence and matches the pattern already used at startup
        (``sc2tools-startup-sweep``).

        Safe to call multiple times — each call spawns its own thread
        but ``_inflight`` + ``state.uploaded`` dedupe and the new
        ``_roots_lock`` keep concurrent sweeps from doubling work or
        racing on the roots list.
        """
        with self._history_lock:
            # Filter/root changes must replace, rather than reuse, an
            # inventory built under the previous eligibility rules.
            self._history_refresh_generation += 1
        threading.Thread(
            target=self._sweep_once,
            name="sc2tools-immediate-sweep",
            daemon=True,
        ).start()

    def count_pending(self) -> int:
        """Count replays on disk not yet uploaded/skipped/filtered.

        Read-only version of the sweep's eligibility walk: every
        ``.SC2Replay`` under the watched roots whose path isn't in the
        ``state.uploaded`` cursor and whose mtime passes the user's
        sync filter. Used by the import controller to size a backfill
        job (the ``total`` the progress UI counts toward) without
        submitting any parses.
        """
        with self._roots_lock:
            roots = list(self._roots)
        if not roots:
            roots = self._discover_roots()
        sync_filter = self._sync_filter()
        count = 0
        for root in roots:
            for path, mtime in _walk_replays(root):
                if str(path) in self._state.uploaded:
                    continue
                if not sync_filter.mtime_in_range(mtime):
                    continue
                count += 1
        return count

    def _notify_unresolved(self, path, candidates, ticket):
        callback = getattr(self, "_on_unresolved", None)
        if callback:
            try:
                callback(path, candidates, ticket=ticket)
            except Exception:
                log.debug("unresolved_candidates_callback_failed")

    def _ticket_current(self, ticket):
        return not self._stop.is_set() and ticket.current(self._state)

    def _librarian_moved(self, path):
        moved_source = getattr(self, "_librarian_moved_source", None)
        return moved_source(path) if moved_source is not None else False

    def _mark_replay(self, path, marker, ticket):
        # Never acquire a queue lock from this state critical section.
        with _STATE_SAVE_LOCK:
            key = str(path)
            if not self._ticket_current(ticket) or key in self._state.uploaded or self._librarian_moved(Path(key)):
                return False
            self._state.uploaded[key] = marker
            return True

    def _notify_skipped(self, path: Path, reason: Optional[str], *, ticket=None) -> None:
        """Invoke the optional skip observer; never let it break parsing."""
        if ticket is not None and not self._ticket_current(ticket):
            return
        if reason == "playback_budget_exceeded":
            # A recording's upload monitor reads durable state. No upload is
            # submitted for this terminal result, so there may be no later
            # uploader save to make the marker visible to that monitor.
            try:
                save_state(self._cfg.state_dir, self._state)
            except Exception:  # noqa: BLE001
                log.exception("playback_budget_result_save_failed path=%s", path.name)
        if ticket is not None and self._on_owned_skipped is not None:
            try:
                self._on_owned_skipped(ticket, path, reason)
            except Exception:
                log.warning("replay_owned_skip_unavailable")
        if ticket is not None and not self._ticket_current(ticket):
            return
        cb = self._on_replay_skipped
        if cb is None:
            return
        try:
            cb(path, reason)
        except Exception:  # noqa: BLE001
            log.exception("on_replay_skipped_callback_failed")

    def stop(self) -> None:
        self._stop.set()
        if self._observer:
            self._observer.stop()
            self._observer.join(timeout=3)
        if self._sweeper:
            self._sweeper.join(timeout=3)
        # Read the live executor under the lock — the runtime-fallback
        # path can swap it mid-session — and shut it down outside the
        # lock so a slow process-pool reap doesn't block other
        # cleanup. ``shutdown(wait=False, cancel_futures=True)`` is
        # supported by both ThreadPoolExecutor and ProcessPoolExecutor
        # with identical semantics from the caller's perspective.
        with self._executor_lock:
            executor = self._executor
        executor.shutdown(wait=False, cancel_futures=True)
        self._live_executor.shutdown(wait=False, cancel_futures=True)
        self._sweep_live_executor.shutdown(wait=False, cancel_futures=True)
        self._capture_executor.shutdown(wait=False, cancel_futures=True)
        with self._capture_queue_lock:
            abandoned = self._capture_queue
            self._capture_queue = []
        for _rank, _sequence, path, _game, _ticket in abandoned:
            self._finish_replay(path)

    # ---------------- internals ----------------
    def _discover_roots(self) -> list[Path]:
        """Return every folder we should watch + sweep, deduplicated.

        Each region and battle.net handle has its own
        ``Replays/Multiplayer`` directory: every one detected under any
        reachable SC2 Documents folder, plus the folders the user added
        in Settings, minus the detected ones they removed. Watchdog
        handlers and the sweep loop both operate per-root and
        recursively, so a folder inside another root is left out.
        """
        return watched_replay_folders(
            added=getattr(self._state, "replay_folders_override", None) or [],
            excluded=getattr(self._state, "replay_folders_excluded", None) or [],
            env_folder=self._cfg.replay_folder,
        )

    def set_sync_inventory(self, active: bool) -> None:
        """Only hold the historical parse lane. Watchdog and fresh games keep priority."""
        if active:
            self._sync_inventory.set()
        else:
            self._sync_inventory.clear()

    def sync_inventory(self):
        for root in self._discover_roots():
            for path, mtime in _walk_replays(root):
                if not self._librarian_moved(path):
                    yield path, mtime

    def sync_path_busy(self, path, mtime):
        """A replay being written or already parsed belongs to the regular lane."""
        key = str(path)
        if key not in self._state.uploaded and _is_fresh_replay_mtime(mtime):
            return True
        with self._inflight_lock:
            if key in self._inflight:
                return True
        return self._upload.is_pending(path) or self._librarian_moved(path)

    def _update_roots(self, found: list[Path], *, replace: bool) -> bool:
        """Adopt ``found`` as the watched roots; return whether they changed.

        ``replace`` (a resync, e.g. after a Settings Save) makes ``found``
        the whole list. Otherwise roots are only added: a folder missing
        for one sweep (OneDrive, an unplugged drive) keeps its place, and a
        newly found folder inside a watched one is already covered.
        """
        with self._roots_lock:
            previous = list(self._roots)
            roots = drop_nested_folders(found if replace else previous + found)
            before = {path_key(p) for p in previous}
            after = {path_key(p) for p in roots}
            if after != before:
                for root in roots:
                    if path_key(root) not in before:
                        log.info("replay_folder_watch_added path=%s", root)
                for root in previous:
                    if path_key(root) not in after:
                        log.info("replay_folder_watch_removed path=%s", root)
                self._roots = roots
            # Every pass, so a watch that failed to schedule is retried.
            self._sync_observer_watches()
        if after == before:
            return False
        callback = self._on_roots_changed
        if callback is not None:
            try:
                callback(list(roots))
            except Exception:  # noqa: BLE001
                log.exception("on_roots_changed_callback_failed")
        return True

    def _sync_observer_watches(self) -> None:
        """Make the observer watch exactly ``self._roots``.

        Caller holds ``_roots_lock``. Before this existed the observer
        only ever watched the startup roots, so a folder found later (a
        first PTR game's) was seen by the sweep alone.
        """
        observer = self._observer
        if observer is None or self._stop.is_set():
            return
        wanted = {path_key(root): root for root in self._roots}
        for key in [k for k in self._watches if k not in wanted]:
            watch = self._watches.pop(key)
            try:
                observer.unschedule(watch)
            except (KeyError, OSError):
                log.debug("replay_folder_unwatch_failed key=%s", key)
        for key, root in wanted.items():
            if key in self._watches:
                continue
            try:
                self._watches[key] = observer.schedule(
                    _Handler(self), str(root), recursive=True,
                )
            except OSError as exc:
                # The sweep still walks this root; the next sweep retries,
                # logging at DEBUG so a lasting failure doesn't flood the log.
                level = (
                    logging.DEBUG if key in self._watch_failures
                    else logging.WARNING
                )
                self._watch_failures.add(key)
                log.log(
                    level, "replay_folder_watch_failed path=%s error=%r",
                    root, exc,
                )
            else:
                self._watch_failures.discard(key)

    def _sweep_loop(self) -> None:
        while not self._stop.wait(self._cfg.poll_interval_sec):
            try:
                self._sweep_once()
            except Exception:  # noqa: BLE001
                log.exception("sweep_failed")

    def _sweep_once(self) -> None:
        # Pause gate (added v0.5.8). Pre-process-pool, the parser was
        # so much slower than the uploader that "pause uploads but
        # keep parsing in the background" was a fine UX — the agent
        # stayed quiet because the parser's GIL-bound throughput was
        # unable to keep up with the user's clicking. Process-mode
        # parses 5–10× faster, which means an unpaused parser floods
        # the activity log with ``replay_parsed`` lines even after
        # the user explicitly clicked Pause expecting quiet. Treat
        # pause as a global stop: skip the sweep entirely. The next
        # sweep cycle (after the user un-pauses) will re-walk the
        # filesystem and find any replays that arrived during the
        # pause, so nothing is lost. ``state.paused`` is the
        # authoritative flag — the upload queue's ``is_paused()``
        # mirrors it but the watcher reads state directly to avoid
        # taking the upload queue's lock in a hot path.
        if getattr(self._state, "paused", False):
            with self._history_lock:
                if not self._history_pause_invalidated:
                    self._history_refresh_generation += 1
                    self._history_pause_invalidated = True
            return
        with self._history_lock:
            self._history_pause_invalidated = False
        # A match pauses expensive folder discovery and inventory walks too,
        # rather than merely holding the parser after scanning the library.
        # Preserve queued resync requests; live filesystem events still use
        # their independent ingestion path and the next idle sweep catches up.
        if self._background_held():
            return
        # Startup, periodic, and user-requested sweeps share a single
        # expensive inventory refresh. Parsing remains concurrent.
        with self._sweep_lock:
            # A Settings Save or folder pick asks for a resync after
            # changing state, and the new list replaces the old one.
            # Acknowledged before discovering, so a request that lands
            # mid-discovery gets its own pass instead of being lost.
            resync = self._upload.is_resync_requested()
            if resync:
                self._upload.acknowledge_resync()
                self._clear_all_unavailable()
            # Otherwise discovery only adds. It runs every sweep because SC2
            # creates a toon folder when a new region or handle saves its
            # first replay (a PTR game's ``98-S2-1-<id>``), which a
            # startup-only scan never saw.
            changed = self._update_roots(self._discover_roots(), replace=resync)
            if changed or resync:
                with self._history_lock:
                    self._history_refresh_generation += 1
            if not self._roots:
                return

            now = time.monotonic()
            root_signatures = self._root_inventory_signatures()
            with self._history_lock:
                refresh = (
                    self._history_completed_generation
                    != self._history_refresh_generation
                    or root_signatures != self._history_root_signatures
                    or (now - self._history_last_refresh)
                    >= _HISTORY_INVENTORY_REFRESH_SEC
                )
            if refresh:
                self._refresh_history_inventory()

        # Worker completions also call this method, so free parse slots refill
        # immediately instead of waiting for another full filesystem walk.
        self._drain_history_inventory()

    def _refresh_history_inventory(self) -> None:
        """Rebuild the eligible historical replay backlog newest-first."""
        with self._history_lock:
            refresh_generation = self._history_refresh_generation
        # Snapshot directory mtimes before walking. If a replay appears while
        # the walk is in progress, the next poll observes a different mtime
        # and refreshes again rather than missing it for the cache TTL.
        root_signatures = self._root_inventory_signatures()
        sync_filter = self._sync_filter()
        historical: list[tuple[float, Path]] = []
        live_candidates: list[tuple[Path, Path]] = []

        for root in list(self._roots):
            sweep_live_staged = 0
            for path, mtime in _walk_replays(root):
                key = str(path)
                if key in self._state.uploaded:
                    continue
                if self._upload.is_pending(path):
                    continue
                if self._unavailable_waiting(key):
                    continue
                if not sync_filter.mtime_in_range(mtime):
                    continue
                with self._inflight_lock:
                    if key in self._inflight or key in self._state.uploaded or self._librarian_moved(path):
                        continue

                live = False
                if (
                    sweep_live_staged < _SWEEP_LIVE_PER_ROOT_LIMIT
                    and _is_fresh_replay_mtime(mtime)
                ):
                    live = True
                if live:
                    live_candidates.append((path, root))
                    sweep_live_staged += 1
                    continue
                historical.append((mtime, path))

        historical.sort(key=lambda pair: pair[0], reverse=True)
        with self._history_lock:
            if refresh_generation != self._history_refresh_generation:
                # Filter/roots changed while the filesystem walk was in
                # progress. Discard the stale snapshot and all staged live
                # work; the generation owner has already requested another
                # immediate sweep.
                return
            self._history_backlog = deque(
                (path, mtime) for mtime, path in historical
            )
            self._history_last_refresh = time.monotonic()
            self._history_completed_generation = refresh_generation
            self._history_root_signatures = root_signatures

        for path, root in live_candidates:
            key = str(path)
            if key in self._state.uploaded or self._upload.is_pending(path):
                continue
            if not self._reserve_sweep_live(path, root):
                continue
            with self._inflight_lock:
                if key in self._inflight or key in self._state.uploaded or self._librarian_moved(path):
                    self._release_sweep_live(path)
                    continue
                self._inflight.add(key)
            self._submit_parse(path, live=True)

    def _root_inventory_signatures(
        self,
    ) -> dict[str, tuple[int | None, tuple[int, int, int] | None]]:
        """Cheap change detector for replay-folder additions.

        Auto-discovered roots normally are Multiplayer directories already.
        A user override can point at an Accounts parent, so include every
        nested Multiplayer directory we can cheaply identify; Windows does
        not guarantee a descendant creation updates the top parent's mtime.

        NTFS may also coalesce two directory timestamp updates that happen in
        the same clock tick. Directory mtime alone could therefore miss a new
        replay when watchdog also misses the creation event. Pair it with a
        direct-entry fingerprint (count plus two order-independent name hash
        accumulators). ``os.scandir`` reads directory entries without the
        per-replay ``stat`` calls and mtime sort required by a full inventory
        refresh, so the normal poll remains inexpensive even for large replay
        libraries.
        """
        signatures: dict[
            str,
            tuple[int | None, tuple[int, int, int] | None],
        ] = {}
        for root in list(self._roots):
            # Auto-discovery already returns Multiplayer directories. Passing
            # one back through ``all_multiplayer_dirs`` would call ``is_dir``
            # on every replay file during every poll, defeating this cheap
            # signature path. Only descend when a user override points above
            # the normal Multiplayer level.
            if root.name.casefold() == "multiplayer":
                candidates = [root]
            else:
                candidates = all_multiplayer_dirs(root) or [root]
            for candidate in candidates:
                signatures[str(candidate)] = (
                    _directory_mtime_ns(candidate),
                    _direct_replay_name_fingerprint(candidate),
                )
        return signatures

    def _ingest_pending_count(self) -> int:
        """Return only server-ingest pressure when the queue exposes it."""
        counter = getattr(self._upload, "ingest_pending_count", None)
        if callable(counter):
            return int(counter())
        return int(self._upload.pending_count())

    def _background_held(self):
        return (getattr(self._state, "pause_history_in_game", True) and self._activity_gate.busy
                or getattr(self._state, "pause_on_battery", False) and on_battery())

    @property
    def capture_running(self):
        return self._capture_active

    def _drain_history_inventory(self) -> None:
        """Fill free parse slots while retaining all pressure ceilings."""
        ticket = replay_ticket(self._state)
        if not self._history_drain_lock.acquire(blocking=False):
            return
        try:
            while not self._stop.is_set():
                if self._sync_inventory.is_set() or getattr(self._state, "paused", False) or self._background_held():
                    return
                pending_depth = self._ingest_pending_count()
                if pending_depth >= _UPLOAD_QUEUE_SOFT_LIMIT:
                    log.info(
                        "history_refill_paused_upload_queue_congested "
                        "depth=%d limit=%d",
                        pending_depth,
                        _UPLOAD_QUEUE_SOFT_LIMIT,
                    )
                    return
                with self._inflight_lock:
                    if len(self._inflight) >= self._parse_inflight_limit:
                        return
                with self._history_lock:
                    if not self._history_backlog:
                        return
                    path, mtime = self._history_backlog.popleft()
                    key = str(path)

                if key in self._state.uploaded:
                    continue
                if self._upload.is_pending(path):
                    continue
                if self._unavailable_waiting(key):
                    continue
                if not self._sync_filter().mtime_in_range(mtime):
                    self._mark_replay(key, "filtered", ticket)
                    continue
                with self._inflight_lock:
                    if key in self._inflight or key in self._state.uploaded or self._librarian_moved(path):
                        continue
                    if len(self._inflight) >= self._parse_inflight_limit:
                        with self._history_lock:
                            self._history_backlog.appendleft((path, mtime))
                        return
                    self._inflight.add(key)
                self._submit_parse(path, live=False)
        finally:
            self._history_drain_lock.release()

    def _reserve_sweep_live(self, path: Path, root: Path) -> bool:
        """Reserve one outstanding mtime-fallback parse for ``root``."""
        path_key = str(path)
        root_key = str(root)
        with self._sweep_live_lock:
            if root_key in self._sweep_live_roots:
                return False
            self._sweep_live_roots.add(root_key)
            self._sweep_live_paths[path_key] = root_key
            return True

    def _release_sweep_live(self, path: Path) -> None:
        path_key = str(path)
        with self._sweep_live_lock:
            root_key = self._sweep_live_paths.pop(path_key, None)
            if root_key is not None:
                self._sweep_live_roots.discard(root_key)

    def _sync_filter(self) -> SyncFilter:
        """Resolve the user's chosen date-range filter from state.

        State carries free-text fields (``sync_filter_preset`` etc.)
        because the GUI's combo box hands us a string. SyncFilter
        validates and falls back to ``all`` on any malformed value so
        a corrupt state file doesn't silently hide the streamer's
        replays.
        """
        return SyncFilter.from_state(
            preset=getattr(self._state, "sync_filter_preset", None),
            since_iso=getattr(self._state, "sync_filter_since", None),
            until_iso=getattr(self._state, "sync_filter_until", None),
        )

    def _submit_parse(self, path: Path, *, live: bool = False) -> None:
        """Hand a replay to the executor and wire up result handling.

        Threading mode: keeps the legacy in-thread path that mutates
        ``self._state.uploaded`` directly — same code that's been in
        production since 0.2.0. Process mode: dispatches the parse to
        a child process via the picklable ``_parse_in_worker`` and
        applies the result-tuple back in the parent thread (where
        ``state`` lives). Both paths converge on the same upload-queue
        submission and dedupe-cursor write.

        Runtime fallback: if a process submit raises ``BrokenProcessPool``
        (or a RuntimeError mentioning "process pool"), we rebuild the
        executor as a ``ThreadPoolExecutor`` and re-submit. This catches
        the edge case where the boot probe passed but a later worker
        died — typically OOM during an unusually long replay parse, or
        a transient antivirus interlock against the spawned exe — so a
        single bad replay doesn't take down parse for the rest of the
        session.
        """
        ticket = replay_ticket(self._state)
        if ticket.toons == ():
            with self._inflight_lock:
                self._inflight.discard(str(path))
            self._release_sweep_live(path)
            with self._history_lock:
                self._history_refresh_generation += 1
            return
        if live:
            with self._sweep_live_lock:
                is_sweep_fallback = str(path) in self._sweep_live_paths
            live_executor = (
                self._sweep_live_executor
                if is_sweep_fallback
                else self._live_executor
            )
            try:
                live_executor.submit(
                    self._handle_replay,
                    path,
                    priority=True,
                    ticket=ticket,
                )
            except RuntimeError:
                # Shutdown raced a final watchdog/sweep event. Leave the
                # path eligible for the next agent start rather than
                # leaking its inflight reservation forever.
                with self._inflight_lock:
                    self._inflight.discard(str(path))
                self._release_sweep_live(path)
                log.debug("live_parse_submit_after_shutdown path=%s", path.name)
            return

        with self._executor_lock:
            executor = self._executor
            uses_processes = self._uses_processes
        if uses_processes:
            path_str = str(path)
            try:
                future = executor.submit(
                    _parse_in_worker, path_str,
                    str(self._cfg.state_dir) if self._cfg.state_dir else "",
                    ticket.toons,
                    ticket.hint,
                )
            except (BrokenProcessPool, RuntimeError) as exc:
                # ``RuntimeError`` filter is narrow: only "cannot
                # schedule new futures after shutdown" / "process pool"
                # variants from concurrent.futures, never an arbitrary
                # RuntimeError raised by the worker (those arrive via
                # ``future.result()`` instead).
                msg = str(exc).lower()
                if (
                    not isinstance(exc, BrokenProcessPool)
                    and "process pool" not in msg
                ):
                    raise
                if not self._fall_back_to_threading(reason=repr(exc)):
                    raise
                self._executor.submit(self._handle_replay, path, ticket=ticket)
                return
            # Capture path_str on the callback so the inflight set is
            # cleared even when the future raises (e.g., a worker
            # crashed mid-parse). Without this closure, an unhandled
            # future exception leaves a stale entry in
            # ``self._inflight`` and the same replay never gets
            # re-submitted on a subsequent sweep.
            future.add_done_callback(
                lambda fut, _ps=path_str, _ticket=ticket: self._on_worker_done(fut, _ps, _ticket),
            )
        else:
            executor.submit(self._handle_replay, path, ticket=ticket)

    def _fall_back_to_threading(self, *, reason: str) -> bool:
        """Swap the live executor for a fresh ThreadPoolExecutor.

        Returns ``True`` if the swap happened (and therefore the
        caller should retry against the new executor), ``False`` if
        another thread already swapped while we were waiting on the
        lock (in which case the caller's stale view is already wrong
        and they should re-read ``self._executor`` and try again
        rather than constructing a duplicate).

        The swap is fire-and-forget on the old ProcessPoolExecutor:
        ``shutdown(wait=False, cancel_futures=True)`` so any in-flight
        children get reaped by the OS without blocking the submission
        thread. Any results that DO straggle back from those children
        will hit ``_on_worker_done`` against the (now defunct) future
        and be discarded by the existing exception path there.
        """
        with self._executor_lock:
            if not self._uses_processes:
                return False
            log.warning(
                "parse_pool_runtime_failure_falling_back reason=%s "
                "workers=%d",
                reason,
                self._cfg.parse_concurrency,
            )
            old = self._executor
            self._executor = ThreadPoolExecutor(
                max_workers=self._cfg.parse_concurrency,
                thread_name_prefix="sc2tools-parse",
            )
            self._uses_processes = False
        # Drop the lock before shutting down the old pool — shutdown
        # can take a moment if children are mid-spawn and we don't
        # want to block other submissions on it.
        try:
            old.shutdown(wait=False, cancel_futures=True)
        except Exception:  # noqa: BLE001
            log.exception("parse_pool_old_shutdown_failed")
        log.info(
            "parse_pool_mode=thread workers=%d reason=runtime_fallback",
            self._cfg.parse_concurrency,
        )
        return True

    def _on_worker_done(self, future, submitted_path_str: str, ticket=None) -> None:
        """Callback for ProcessPoolExecutor results.

        Runs on a thread inside the parent process (concurrent.futures
        invokes done-callbacks on a thread of its choosing). Safe to
        mutate ``self._state.uploaded`` here — it's a plain dict and
        the inflight lock serialises any cross-future contention on
        the same path key.

        ``submitted_path_str`` is captured at submit time so the
        ``finally:`` cleanup of ``self._inflight`` runs even when
        ``future.result()`` raises — without it a worker crash leaks
        a stale inflight entry and the replay never gets re-submitted.
        """
        ticket = ticket or replay_ticket(self._state)
        deferred = False
        try:
            try:
                kind, path_str, payload = future.result()
            except CancelledError:
                # Pending parse cancelled by executor shutdown
                # (``stop()`` / runtime fallback both use
                # ``cancel_futures=True``). Not a crash: the file was
                # never parsed, is not marked uploaded, and the next
                # session's sweep re-discovers it. Logged at DEBUG —
                # a large backfill can have thousands of pending
                # parses at shutdown and a WARNING per file floods
                # agent.log (12,634 lines on 2026-06-10).
                log.debug(
                    "parse_cancelled path=%s",
                    Path(submitted_path_str).name,
                )
                return
            except Exception as exc:  # noqa: BLE001
                # ``BrokenProcessPool`` arrives with an empty str() in
                # some cases — log the type + repr so silent crashes
                # during child spawn are debuggable. See the v0.3.9
                # frozen-exe incident: the bare ``%s`` produced 9
                # lines of "parse_worker_crashed:" with nothing after
                # the colon.
                log.warning(
                    "parse_worker_crashed path=%s type=%s repr=%r",
                    Path(submitted_path_str).name,
                    type(exc).__name__,
                    exc,
                )
                # Proactive fallback: if the same kind of crash is
                # happening to many workers in a row, the pool is
                # systemically broken and the next ``submit()`` will
                # also fail. Count strikes only for ``BrokenProcessPool``
                # (and the related "process pool" RuntimeErrors) —
                # never for analyzer-side exceptions like a malformed
                # replay, which produce ``("analyzer_error", …)``
                # results and don't escape ``_parse_in_worker`` as a
                # raw exception. ``RuntimeError`` is name-checked to
                # avoid catching the in-worker exception path that's
                # supposed to be returned, not raised.
                if isinstance(exc, BrokenProcessPool) or (
                    isinstance(exc, RuntimeError)
                    and "process pool" in str(exc).lower()
                ):
                    self._process_crash_strikes += 1
                    if (
                        self._process_crash_strikes
                        >= _PROCESS_CRASH_STRIKES_THRESHOLD
                    ):
                        log.warning(
                            "parse_pool_strike_threshold_reached "
                            "strikes=%d threshold=%d "
                            "triggering_runtime_fallback",
                            self._process_crash_strikes,
                            _PROCESS_CRASH_STRIKES_THRESHOLD,
                        )
                        self._fall_back_to_threading(
                            reason=f"crashed_workers={self._process_crash_strikes}",
                        )
                        # Reset the counter regardless of swap result —
                        # if the swap raced and lost, we're already on
                        # threads via another path; if it won, the
                        # next done-callback should start a fresh count
                        # against whatever pool is live now.
                        self._process_crash_strikes = 0
                return
            # Reset the crash-strike counter on any clean worker
            # return. We're tracking *consecutive* crashes — one
            # successful parse means the pool is healthy and any
            # pre-existing strikes were transients (e.g. a single
            # corrupt replay), not a systemic spawn problem.
            if self._process_crash_strikes:
                log.info(
                    "parse_pool_strikes_reset prior_strikes=%d "
                    "after_clean_worker_return",
                    self._process_crash_strikes,
                )
                self._process_crash_strikes = 0
            # Defensive: a misbehaving worker that returns a different
            # path than the one we submitted would skew the inflight
            # accounting. Trust the submitted path for the inflight
            # discard (handled in ``finally:`` below) and warn loudly.
            if path_str != submitted_path_str:
                log.warning(
                    "parse_worker_path_mismatch submitted=%s returned=%s",
                    submitted_path_str,
                    path_str,
                )
            path = Path(path_str)
            if not self._ticket_current(ticket) or ticket.toons == () or kind == "identity_pending":
                return
            if kind != "settle_failed":
                self._clear_settle_failure(path)
            if kind == "file_unavailable":
                self._record_unavailable(path, payload or SKIP_PARSE_FAILED, ticket=ticket)
                return
            self._clear_unavailable(path)
            if kind == "game":
                parsed = as_parsed_game(payload)
                payload = parsed.game
                # Post-parse date-range check. The mtime pre-filter is
                # cheap but lossy (file copy / OneDrive sync stamps the
                # mtime, not the play time). The replay's actual date
                # is authoritative — re-evaluate now that we have it.
                sync_filter = self._sync_filter()
                if not sync_filter.replay_in_range(
                    getattr(payload, "date_iso", None),
                ):
                    self._mark_replay(path_str, "filtered", ticket)
                    return
                deferred = self._queue_automatic_capture(path, parsed, ticket=ticket)
                if not deferred:
                    self._upload.submit(UploadJob(file_path=path, game=payload, provenance=parsed.provenance), current_guard=lambda: self._ticket_current(ticket))
                # Parent-side throughput line. The matching
                # ``replay_payload_ready`` log inside
                # ``parse_replay_for_cloud`` runs in the WORKER
                # process; in process-pool mode workers don't inherit
                # the parent's RotatingFileHandler and on a windowed
                # PyInstaller exe their stderr is /dev/null, so the
                # worker's log lines disappear and the user can't tell
                # whether parses are actually happening. Logging a
                # summary line here — from the parent, against the
                # already-configured handler — restores throughput
                # visibility without adding cross-process log
                # forwarding. Mirrors the worker line's payload so a
                # grep against either string works.
                log.info(
                    "replay_parsed file=%s build_log=%d opp_build_log=%d "
                    "macro_breakdown=%s apm_curve=%s spatial=%s mode=%s",
                    path.name,
                    len(getattr(payload, "build_log", []) or []),
                    len(getattr(payload, "opp_build_log", []) or []),
                    "yes" if getattr(payload, "macro_breakdown", None) else "no",
                    "yes" if getattr(payload, "apm_curve", None) else "no",
                    "yes" if getattr(payload, "spatial", None) else "no",
                    "process" if self._uses_processes else "thread",
                )
                if self._analyzer_unavailable:
                    log.info("analyzer_recovered")
                    self._analyzer_unavailable = False
            elif kind == "skipped":
                # AI / unresolved / per-file parse error — record so the
                # next sweep doesn't re-attempt. The reason code rides
                # along after a colon; readers prefix-match on
                # "skipped" so pre-reason entries stay compatible.
                reason = payload.get("reason") if isinstance(payload, dict) else payload if isinstance(payload, str) else None
                if not self._mark_replay(path_str, f"skipped:{reason}" if reason else "skipped", ticket):
                    return
                self._notify_skipped(path, reason, ticket=ticket)
                if reason == "player_unresolved":
                    self._notify_unresolved(path, payload.get("unresolved", ()) if isinstance(payload, dict) else (), ticket)
                if self._analyzer_unavailable:
                    log.info("analyzer_recovered")
                    self._analyzer_unavailable = False
            elif kind == "settle_failed":
                log.warning("file_never_settled %s", path.name)
                self._record_settle_failure(path, ticket=ticket)
            elif kind == "analysis_failed":
                log.warning(
                    "replay_analysis_failed file=%s error=%s "
                    "(recorded as skipped; Re-sync retries it)",
                    path.name,
                    payload,
                )
                if not self._mark_replay(path_str, f"skipped:{SKIP_ANALYSIS_FAILED}", ticket):
                    return
                self._notify_skipped(path, SKIP_ANALYSIS_FAILED, ticket=ticket)
            elif kind == "analyzer_error":
                # Throttled — same logic as the in-thread handler.
                now = time.monotonic()
                if (
                    not self._analyzer_unavailable
                    or (now - self._analyzer_error_logged_at) > 60.0
                ):
                    log.error(
                        "analyzer_unavailable_skipping_until_restart "
                        "path=%s — replays will be re-tried on next "
                        "agent launch.",
                        path.name,
                    )
                    self._analyzer_error_logged_at = now
                self._analyzer_unavailable = True
            else:
                log.warning("parse_worker_unknown_kind=%s path=%s", kind, path.name)
        finally:
            if not deferred:
                self._finish_replay(Path(submitted_path_str))

    def _record_settle_failure(self, path: Path, *, ticket=None) -> None:
        """Give up on a replay that stays unreadable, visibly.

        Only a file observed unchanged across ``_SETTLE_FAILURE_LIMIT``
        consecutive failures is recorded as ``skipped:file_unstable``; a file
        still growing between attempts keeps being retried.
        """
        ticket = ticket or replay_ticket(self._state)
        key = str(path)
        signature = _file_signature(path)
        with self._settle_failures_lock:
            previous, count = self._settle_failures.get(key, (None, 0))
            count = count + 1 if count and previous == signature else 1
            if count < _SETTLE_FAILURE_LIMIT:
                self._settle_failures[key] = (signature, count)
                return
            self._settle_failures.pop(key, None)
        log.warning(
            "file_never_settled_giving_up file=%s attempts=%d size=%s "
            "(recorded as skipped; Re-sync retries it)",
            path.name,
            count,
            signature[0] if signature else "unreadable",
        )
        if self._mark_replay(key, f"skipped:{SKIP_FILE_UNSTABLE}", ticket):
            self._notify_skipped(path, SKIP_FILE_UNSTABLE, ticket=ticket)

    def _clear_settle_failure(self, path: Path) -> None:
        with self._settle_failures_lock:
            self._settle_failures.pop(str(path), None)

    def _record_unavailable(self, path: Path, reason: str = SKIP_PARSE_FAILED, *, ticket=None) -> None:
        """Retry a replay that couldn't be read right now; skip it as ``reason`` at last.

        OneDrive may not have downloaded it yet, or another program holds it.
        Neither is the replay's fault, so it stays unmarked through
        ``_UNAVAILABLE_RETRY_SEC``. A failure after the last wait records the
        skip it would have had at once, so the import still finishes.
        """
        key = str(path)
        with self._unavailable_lock:
            attempts = self._unavailable.get(key, (0, 0.0))[0] + 1
            if attempts > len(_UNAVAILABLE_RETRY_SEC):
                self._unavailable.pop(key, None)
                delay = None
            else:
                delay = _UNAVAILABLE_RETRY_SEC[attempts - 1]
                self._unavailable[key] = (attempts, time.monotonic() + delay)
        if delay is None:
            log.warning(
                "replay_file_unavailable_giving_up file=%s attempts=%d reason=%s "
                "(recorded as skipped; Retry, Re-sync or the next update tries it again)",
                path.name, attempts, reason,
            )
            ticket = ticket or replay_ticket(self._state)
            if self._mark_replay(key, f"skipped:{reason}", ticket):
                self._notify_skipped(path, reason, ticket=ticket)
            return
        (log.info if attempts == 1 else log.debug)(
            "replay_file_unavailable file=%s attempt=%d retry_in_sec=%d "
            "(cloud placeholder or in use; not marked skipped yet)",
            path.name, attempts, int(delay),
        )

    def _unavailable_waiting(self, key: str) -> bool:
        with self._unavailable_lock:
            entry = self._unavailable.get(key)
        return entry is not None and entry[1] > time.monotonic()

    def _clear_unavailable(self, path: Path) -> None:
        with self._unavailable_lock:
            self._unavailable.pop(str(path), None)

    def _clear_all_unavailable(self) -> None:
        with self._unavailable_lock:
            self._unavailable.clear()

    def _finish_replay(self, path: Path) -> None:
        with self._inflight_lock:
            self._inflight.discard(str(path))
        self._release_sweep_live(path)
        if str(path) not in self._state.uploaded and not self._upload.is_pending(path):
            with self._history_lock:
                self._history_refresh_generation += 1
        self._drain_history_inventory()

    def _capture_notice(self, message: str) -> None:
        if self._on_capture_notice is not None:
            try:
                self._on_capture_notice(message)
            except Exception:
                log.exception("auto_capture_notice_failed")

    def _queue_automatic_capture(self, path: Path, game, *, priority: bool = False, ticket=None) -> bool:
        from .replay_capture import replay_capture_enabled
        parsed = as_parsed_game(game)
        game = parsed.game
        ticket = ticket or replay_ticket(self._state)

        # A manually generated recording must be able to upload while its
        # website request owns the recorder lock. Cloud compaction can mark
        # that engine payload reduced-detail; it is still already recorded.
        if (self._has_engine_playback(game, allow_reduced_legacy=True) or not self._ticket_current(ticket)
                or self._state.replay_capture_enabled is not True
                or not replay_capture_enabled(self._cfg.state_dir)):
            return False
        retry_path = None
        with self._capture_queue_lock:
            if self._stop.is_set():
                return False
            # Watchdog events bypass the historical parser admission limit.
            # Bound their retained payloads too; overflow stays on disk for
            # the next sweep. Live work can replace queued history.
            if len(self._capture_queue) + int(self._capture_active) >= self._parse_inflight_limit:
                historical = [item for item in self._capture_queue if item[0] == 1]
                if priority and historical:
                    evicted = max(historical, key=lambda item: item[1])
                    self._capture_queue.remove(evicted)
                    heapq.heapify(self._capture_queue)
                    retry_path = evicted[2]
                else:
                    retry_path = path
            # Fresh games jump ahead of queued history, matching the parser's
            # dedicated live lane. A running recording still finishes first.
            if retry_path != path:
                item = (0 if priority else 1, next(self._capture_sequence), path, parsed, ticket)
                heapq.heappush(self._capture_queue, item)
                if not self._capture_draining:
                    self._capture_draining = True
                    try:
                        self._capture_executor.submit(self._drain_capture_queue)
                    except RuntimeError:
                        self._capture_draining = False
                        self._capture_queue.remove(item)
                        heapq.heapify(self._capture_queue)
                        return False
        if retry_path is not None:
            self._finish_replay(retry_path)
        return True

    @staticmethod
    def _has_engine_playback(game, *, allow_reduced_legacy=False) -> bool:
        from .playback_artifacts import has_engine_playback
        return has_engine_playback(game, allow_reduced_legacy=allow_reduced_legacy)

    def _drain_capture_queue(self) -> None:
        while True:
            if not self._stop.is_set() and (self._activity_gate.busy or (getattr(self._state, "pause_on_battery", False) and on_battery())):
                self._stop.wait(0.25)
                continue
            with self._capture_queue_lock:
                if not self._capture_queue or self._stop.is_set():
                    self._capture_draining = False
                    return
                rank, _sequence, path, game, ticket = heapq.heappop(self._capture_queue)
                self._capture_active = True
            try:
                self._capture_and_upload(path, game, priority=rank == 0, ticket=ticket)
            except Exception:
                log.exception("automatic_replay_upload_failed path=%s", path.name)
            finally:
                with self._capture_queue_lock:
                    self._capture_active = False
                self._finish_replay(path)

    def _capture_and_upload(self, path: Path, game, *, priority: bool = False, ticket=None) -> None:
        from .replay_capture import (
            capture_exact_replay, replay_capture_enabled, ReplayCaptureCancelled, ReplayCaptureDisabled,
        )
        from .socket_client import _ENGINE_REBUILD_LOCK
        parsed = as_parsed_game(game)
        game = parsed.game
        ticket = ticket or replay_ticket(self._state)

        def cancelled():
            return not self._ticket_current(ticket) or bool(self._state.paused) or self._activity_gate.busy

        if cancelled():
            return
        if not self._sync_filter().replay_in_range(getattr(game, "date_iso", None)):
            self._mark_replay(path, "filtered", ticket)
            return
        acquired = False
        try:
            # An explicit website request may be recording this same replay.
            # Even after automatic capture is switched off, wait until that
            # recording is written before uploading our older tracker result.
            while not cancelled():
                if _ENGINE_REBUILD_LOCK.acquire(timeout=0.25):
                    acquired = True
                    break
            if acquired and not cancelled():
                automatic_enabled = replay_capture_enabled(self._cfg.state_dir)
                if automatic_enabled:
                    capture_exact_replay(
                        path, self._cfg.state_dir,
                        notify_start=self._capture_notice, cancel_requested=cancelled,
                    )
                if cancelled():
                    return
                # The parser discovers the atomic adjacent artifact, including
                # a manual recording completed while this job awaited the lock.
                recorded, reason, _candidates = _parse_with_candidates(parse_replay_for_cloud_ex,
                    path, state_dir=self._cfg.state_dir, resolve_pulse=priority,
                    owned_toons=ticket.toons,
                    owned_hint=ticket.hint,
                )
                recorded_game = recorded.game if recorded is not None else None
                if automatic_enabled and recorded_game is None:
                    raise RuntimeError(f"Recorded replay analysis failed ({reason or 'unknown reason'}).")
                if automatic_enabled and not self._has_engine_playback(recorded_game):
                    raise RuntimeError("Recorded movement data could not be loaded into the replay analysis.")
                if recorded_game is not None and self._has_engine_playback(recorded_game):
                    game = recorded_game
                    parsed = recorded
                    log.info("automatic_replay_capture_complete path=%s", path.name)
        except (ReplayCaptureDisabled, ReplayCaptureCancelled):
            log.info("automatic_replay_capture_stopped path=%s", path.name)
        except Exception as exc:
            log.exception("automatic_replay_capture_failed path=%s", path.name)
            self._capture_notice(
                f"Accurate playback could not be recorded for {path.name}: {str(exc)[:300]} "
                "Normal replay analysis will still sync. Generate accurate playback on the website to retry."
            )
        finally:
            if acquired:
                _ENGINE_REBUILD_LOCK.release()
        if not cancelled():
            self._upload.submit(UploadJob(file_path=path, game=game, priority=priority, provenance=parsed.provenance), current_guard=lambda: self._ticket_current(ticket))

    def _handle_replay(self, path: Path, *, priority: bool = False, ticket=None) -> None:
        ticket = ticket or replay_ticket(self._state)
        deferred = False
        try:
            if not self._ticket_current(ticket) or ticket.toons == () or is_watch_later_replay(self._cfg, path):
                return
            if not _wait_for_file_ready(path, SETTLE_TIMEOUT_SEC):
                log.warning("file_never_settled %s", path.name)
                self._record_settle_failure(path, ticket=ticket)
                return
            self._clear_settle_failure(path)
            try:
                parsed, skip_reason, candidates = _parse_with_candidates(parse_replay_for_cloud_ex,
                    path,
                    owned_toons=ticket.toons,
                    owned_hint=ticket.hint,
                    state_dir=self._cfg.state_dir,
                    # Fresh games benefit from immediate opponent identity.
                    # Full-history work leaves the stable toon handle for the
                    # cloud backfill instead of blocking every replay on an
                    # external SC2Pulse request.
                    resolve_pulse=priority,
                )
                game = parsed.game if parsed is not None else None
            except AnalyzerImportError:
                # Systemic failure (bundled analyzer can't be loaded).
                # Do NOT mark the replay as skipped — once the user
                # restarts with a fixed bundle, every replay sitting on
                # disk should still be eligible for upload. Throttle
                # the log so we don't spam agent.log with thousands of
                # copies of the same import error.
                now = time.monotonic()
                if (
                    not self._analyzer_unavailable
                    or (now - self._analyzer_error_logged_at) > 60.0
                ):
                    log.error(
                        "analyzer_unavailable_skipping_until_restart "
                        "path=%s — replays will be re-tried on next "
                        "agent launch.",
                        path.name,
                    )
                    self._analyzer_error_logged_at = now
                self._analyzer_unavailable = True
                return
            except Exception:  # noqa: BLE001
                if temporarily_unreadable(path):
                    self._record_unavailable(path, SKIP_ANALYSIS_FAILED, ticket=ticket)
                    return
                # Executors discard a raised exception silently, and the
                # replay was then re-parsed on every sweep without ever
                # being uploaded or skipped. Record a terminal outcome.
                log.warning(
                    "replay_analysis_failed file=%s "
                    "(recorded as skipped; Re-sync retries it)",
                    path.name,
                    exc_info=True,
                )
                game, skip_reason = None, SKIP_ANALYSIS_FAILED
            else:
                # We got past the import; reset the throttle so a
                # subsequent failure (e.g., after a reload) is logged
                # promptly.
                if self._analyzer_unavailable:
                    log.info("analyzer_recovered")
                    self._analyzer_unavailable = False
            if not self._ticket_current(ticket):
                return
            if not game and skip_reason == SKIP_PARSE_FAILED and temporarily_unreadable(path):
                self._record_unavailable(path, SKIP_PARSE_FAILED, ticket=ticket)
                return
            self._clear_unavailable(path)
            if not game:
                # AI / unresolved / per-file parse error — record so we
                # don't re-attempt every sweep.
                if not self._mark_replay(path, f"skipped:{skip_reason}" if skip_reason else "skipped", ticket):
                    return
                self._notify_skipped(path, skip_reason, ticket=ticket)
                if skip_reason == "player_unresolved":
                    self._notify_unresolved(path, candidates, ticket)
                return
            # Post-parse date-range check (authoritative; the mtime
            # pre-filter only catches the obvious cases). Marking
            # "filtered" — distinct from "skipped" — lets the runner
            # clear just these entries when the user widens the
            # filter, without re-parsing AI/corrupt files.
            sync_filter = self._sync_filter()
            if not sync_filter.replay_in_range(
                getattr(game, "date_iso", None),
            ):
                self._mark_replay(path, "filtered", ticket)
                return
            deferred = self._queue_automatic_capture(path, parsed, priority=priority, ticket=ticket)
            if not deferred:
                self._upload.submit(
                    UploadJob(
                        file_path=path,
                        game=game,
                        priority=priority,
                        provenance=parsed.provenance,
                    ), current_guard=lambda: self._ticket_current(ticket),
                )
        finally:
            if not deferred:
                self._finish_replay(path)

    def on_replay_created(self, path: Path) -> None:  # Called by _Handler.
        # Keep the observer running while paused, but defer new work.
        # The next sweep after unpause finds and submits those files.
        if getattr(self._state, "paused", False):
            with self._history_lock:
                self._history_refresh_generation += 1
                self._history_pause_invalidated = True
            return
        key = str(path)
        if key in self._state.uploaded:
            return
        if self._upload.is_pending(path):
            return
        with self._inflight_lock:
            if key in self._inflight or key in self._state.uploaded or self._librarian_moved(path):
                return
            self._inflight.add(key)
        self._submit_parse(path, live=True)


class _Handler(FileSystemEventHandler):
    """Adapter from watchdog's events to ReplayWatcher."""

    def __init__(self, parent: ReplayWatcher) -> None:
        super().__init__()
        self._parent = parent

    def on_created(self, event) -> None:
        if event.is_directory:
            return
        path = Path(str(event.src_path))
        if path.suffix.lower() != REPLAY_SUFFIX.lower():
            return
        log.info("watchdog_seen %s", path.name)
        self._parent.on_replay_created(path)


def _file_signature(path: Path) -> tuple[int, int] | None:
    """``(size, mtime_ns)`` to tell a stuck file from one still changing."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_size, stat.st_mtime_ns


def _directory_mtime_ns(path: Path) -> int | None:
    """Read a directory timestamp without breaking sweeps on transient I/O."""
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


def _direct_replay_name_fingerprint(path: Path) -> tuple[int, int, int] | None:
    """Fingerprint replay names in one directory without statting the files.

    The count detects the normal add/remove case. XOR and modular sum make a
    same-count replacement visible while remaining independent of filesystem
    enumeration order. Python's process-local string hashes are sufficient:
    signatures are compared only within this watcher process and are never
    persisted or sent over the network.
    """
    count = 0
    name_xor = 0
    name_sum = 0
    hash_mask = (1 << 64) - 1
    try:
        with os.scandir(path) as entries:
            for entry in entries:
                normalized_name = entry.name.casefold()
                if not normalized_name.endswith(".sc2replay"):
                    continue
                value = hash(normalized_name) & hash_mask
                count += 1
                name_xor ^= value
                name_sum = (name_sum + value) & hash_mask
    except OSError:
        return None
    return count, name_xor, name_sum


def _walk_replays(root: Path) -> Iterable[tuple[Path, float]]:
    """Yield ``(path, mtime_unix)`` for every .SC2Replay under ``root``,
    newest first.

    Sorting by mtime-descending matters for UX during a backfill.
    A user with 12,000+ replays watching the dashboard sees their
    MOST RECENT games show up in 'Recent uploads' first, not the
    alphabetically-first map's thousand replays from years ago.
    Without this sort, ``os.walk`` returns files in arbitrary
    filesystem order — typically alphabetical, which means the
    sweep grinds through every "10000 Feet LE (N).SC2Replay" before
    touching any "Acid Plant" / "Old Republic" / etc., and the
    user (correctly) thinks the agent is map-filtering.

    Yielding the mtime alongside the path saves the watcher's
    date-range pre-filter a redundant ``stat()`` call per file —
    over 12k replays that's ~1 s of saved I/O per sweep.

    We materialise the full list once per sweep — fine for tens of
    thousands of files (each ``Path`` is ~80 bytes, plus one stat
    call each). Yielding lazily but unsorted would be cheaper but
    defeat the whole point of this fix.
    """
    candidates: list[tuple[float, Path]] = []
    try:
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                if not name.lower().endswith(REPLAY_SUFFIX.lower()):
                    continue
                p = Path(dirpath) / name
                try:
                    mtime = p.stat().st_mtime
                except OSError:
                    # Stale dirent or permission glitch — skip the
                    # file entirely rather than yielding it without
                    # a sort key, which would scramble the ordering.
                    continue
                candidates.append((mtime, p))
    except OSError:
        return
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    for mtime, p in candidates:
        yield (p, mtime)


def _wait_for_file_ready(path: Path, timeout_sec: float) -> bool:
    """Poll size until it stops growing — SC2 writes incrementally."""
    deadline = time.monotonic() + timeout_sec
    last = -1
    while time.monotonic() < deadline:
        try:
            cur = path.stat().st_size
        except OSError:
            time.sleep(SETTLE_POLL_SEC)
            continue
        if cur > 0 and cur == last:
            return True
        last = cur
        time.sleep(SETTLE_POLL_SEC)
    return False


def _is_fresh_replay_mtime(
    mtime_unix: float,
    *,
    now_unix: Optional[float] = None,
) -> bool:
    """Whether a replay belongs on the latency-sensitive parse lane."""
    try:
        mtime = float(mtime_unix)
    except (TypeError, ValueError):
        return False
    now = time.time() if now_unix is None else float(now_unix)
    # Small future mtimes happen with clock skew and should still be
    # treated as live. A wildly future-dated file is also harmless here:
    # it receives one priority parse, while the sync filter remains the
    # authority on whether it belongs in the user's import window.
    return (now - mtime) <= _LIVE_REPLAY_MAX_AGE_SEC
