"""Production main window — PySide6.

The GUI is the primary UX for non-technical users. It opens automatically
on first launch, surfaces the pairing code in a huge readable card, and
exposes Pause / Resync / Choose Folder / Settings without a command
line. The system tray (``ui.tray``) and the console UI (``ui.console``)
remain wired up alongside as additional sinks.

Architectural notes
-------------------

* All public ``on_*`` / ``show_*`` methods on :class:`GuiUI` are
  thread-safe — they emit a Qt signal that is dispatched onto the GUI
  thread by Qt's event loop. Background subsystems (uploader, watcher,
  updater, heartbeat) call these directly without thinking about
  threading.
* The Qt event loop runs on the main thread (a hard Qt requirement).
  The runner pushes the agent boot sequence onto a worker QThread so
  the UI is responsive during pairing, FS scanning, and HTTP retries.
* Imports of ``PySide6`` are guarded so this module can be imported on
  CI / headless boxes without the GUI extras installed — the agent
  degrades to console+tray. ``can_use_gui()`` does the probe.
* Every desktop page and panel shares the Companion console theme.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Callable, Deque, List, Optional

log = logging.getLogger(__name__)


# Re-export the parse-pool-concurrency ceiling under the legacy
# private name used inside this module. Authoritative definition
# lives in ``config.py`` so the runner and GUI share a single
# ceiling — see the comment block there for why 12.
from .qt_helpers import page_description, guard_value_widgets, install_wheel_router, validate_api_base, probe_api_health
from .help_links import help_url, help_button, site_url
from .resync_status import ACTIVE as RESYNC_ACTIVE, PHASES as RESYNC_PHASES, build_resync_panel
from .settings_page import (
    APPLIES_INSTANTLY, SAVED_WITH_SAVE, SYNC_DATE_FORMAT, build_settings_page, settings_timing,
)
from . import palette
from ..health import GAMES_HELP, SYNC_HELP
from ..config import _DEFAULT_API_BASE
from ..config import PARSE_CONCURRENCY_USEFUL_MAX as _PARSE_CONCURRENCY_USEFUL_MAX  # noqa: E402

# The switcher's default phase → scene map. The settings panel shows it
# whenever the user hasn't picked scenes themselves, so what the form
# displays is what the running switcher will actually do (see
# ``runner._effective_scene_map``) — and a Save round-trips it instead
# of erasing it into six explicit "don't switch" rows. Import is safe
# headless: ``live.obs_scene`` has no Qt dependency.
from ..live.obs_scene import DEFAULT_SCENE_MAP as _OBS_DEFAULT_SCENE_MAP  # noqa: E402


def can_use_gui() -> bool:
    """Whether PySide6 + a usable display are available.

    Returns False when:
      * PySide6 is not installed (source install without GUI extras),
      * the agent is on a headless server with no display server.

    The runner reads this and falls back to console+tray if the GUI
    can't be brought up.
    """
    try:
        import PySide6.QtWidgets  # noqa: F401
    except ImportError:
        return False
    # Headless probes: on Linux we need DISPLAY or WAYLAND_DISPLAY; on
    # Windows / macOS Qt always finds a display, so skip the check.
    if sys.platform.startswith("linux") and not (
        os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
    ):
        return False
    return True


# ---------------------------------------------------------------------
# Lazy imports — do all PySide6 work inside functions, not at module
# load, so importing this file on a no-GUI install is cheap and safe.
# ---------------------------------------------------------------------


def _qt():
    """Import the PySide6 namespaces lazily and return them."""
    from PySide6 import QtCore, QtGui, QtWidgets

    return QtCore, QtGui, QtWidgets


from . import theme

_BG = theme.BG
_SURFACE = theme.SURFACE
_ELEVATED = theme.ELEVATED
_SUBTLE = theme.SUBTLE
_TEXT = theme.TEXT
_TEXT_MUTED = theme.TEXT_MUTED
_TEXT_DIM = theme.TEXT_DIM
_ACCENT = theme.ACCENT
_ACCENT_HOVER = theme.ACCENT_HOVER
_ACCENT_CYAN = theme.ACCENT_CYAN
_SUCCESS = palette.GREEN
_STATUS_TONES = {"ok": palette.GREEN, "info": palette.CYAN, "warn": palette.AMBER, "error": palette.RED}
_WARNING = palette.AMBER
_DANGER = palette.RED
_BORDER = theme.BORDER
_BORDER_STRONG = theme.BORDER_STRONG
_STYLE = theme.STYLE


# ---------------------------------------------------------------------
# Settings DTO — what the GUI hands back when the user clicks "Save".
# ---------------------------------------------------------------------


class SettingsPayload:
    """Plain-data settings update from the GUI's Settings tab.

    Kept as a plain class (not a dataclass) so this module imports
    without ``dataclasses`` shenanigans on Python 3.8 / 3.9 stub
    environments. Fields use ``None`` to mean "no change" so the
    runner can update only what the user actually edited.

    ``replay_folders`` carries the full list the Settings tab shows;
    the runner stores it as additions on top of the detected folders.
    ``replay_folders_removed`` names the entries the user removed from
    that list, which the runner keeps unwatched; a detected folder that
    is merely absent (it appeared after the tab was filled) stays
    watched. ``replay_folder`` is the legacy single-path field — still
    accepted on input for back-compat with older callers, but the runner
    reads ``replay_folders`` first and falls back to wrapping the single
    field into a list.
    """

    __slots__ = (
        "background_import_speed", "pause_history_in_game", "pause_on_battery",
        "api_base",
        "log_level",
        "replay_folder",
        "replay_folders",
        "replay_folders_removed",
        "autostart_enabled",
        "start_minimized",
        "notify_every_game",
        "notify_milestones",
        "notify_weekly_report",
        "notifications_muted",
        "close_to_tray",
        "show_summary",
        "player_handle",
        "player_handle_origin",
        "parse_concurrency",
        "upload_concurrency",
        "upload_batch_size",
        "sync_filter_preset",
        "sync_filter_since",
        "sync_filter_until",
        "auto_update_enabled",
        "replay_capture_enabled",
        "obs_scene_switch_enabled",
        "obs_host",
        "obs_port",
        "obs_password",
        "obs_password_intent",
        "obs_credential_revision",
        "obs_credential_status",
        "obs_scene_map",
        "obs_switch_debounce_sec",
        "obs_switch_on_replays",
        "obs_website_add_enabled",
    )

    def __init__(
        self,
        *,
        background_import_speed: Optional[str] = None,
        pause_history_in_game: Optional[bool] = None,
        pause_on_battery: Optional[bool] = None,
        api_base: Optional[str] = None,
        log_level: Optional[str] = None,
        replay_folder: Optional[Path] = None,
        replay_folders: Optional[List[Path]] = None,
        replay_folders_removed: Optional[List[Path]] = None,
        autostart_enabled: Optional[bool] = None,
        start_minimized: Optional[bool] = None,
        notify_every_game: Optional[bool] = None,
        notify_milestones: Optional[bool] = None,
        notify_weekly_report: Optional[bool] = None,
        notifications_muted: Optional[bool] = None,
        close_to_tray: Optional[bool] = None,
        show_summary: bool = True,
        player_handle: Optional[str] = None,
        player_handle_origin=None,
        parse_concurrency: Optional[int] = None,
        upload_concurrency: Optional[int] = None,
        upload_batch_size: Optional[int] = None,
        sync_filter_preset: Optional[str] = None,
        sync_filter_since: Optional[str] = None,
        sync_filter_until: Optional[str] = None,
        auto_update_enabled: Optional[bool] = None,
        replay_capture_enabled: Optional[bool] = None,
        obs_scene_switch_enabled: Optional[bool] = None,
        obs_host: Optional[str] = None,
        obs_port: Optional[int] = None,
        obs_password: Optional[str] = None,
        obs_password_intent=None,
        obs_credential_revision=None,
        obs_credential_status=None,
        obs_scene_map: Optional[dict] = None,
        obs_switch_debounce_sec: Optional[float] = None,
        obs_switch_on_replays: Optional[bool] = None,
        obs_website_add_enabled: Optional[bool] = None,
    ) -> None:
        self.background_import_speed = background_import_speed
        self.pause_history_in_game = pause_history_in_game
        self.pause_on_battery = pause_on_battery
        self.api_base = api_base
        self.log_level = log_level
        self.replay_folder = replay_folder
        # Normalise: if the caller only provided the legacy single-folder
        # field, lift it into the list so the runner has a single
        # authoritative source for "replace".
        if replay_folders is None and replay_folder is not None:
            replay_folders = [replay_folder]
        self.replay_folders = replay_folders
        self.replay_folders_removed = replay_folders_removed
        self.autostart_enabled = autostart_enabled
        self.start_minimized = start_minimized
        self.notify_every_game = notify_every_game
        self.notify_milestones = notify_milestones
        self.notify_weekly_report = notify_weekly_report
        self.notifications_muted = notifications_muted
        self.close_to_tray = close_to_tray
        self.show_summary = show_summary
        # Player handle (battleTag without the # discriminator, or any
        # substring that uniquely identifies the user in their own
        # replays). ``None`` means "no change"; an empty string clears
        # the override and falls back to the cloud profile + auto-detect.
        self.player_handle = player_handle
        self.player_handle_origin = player_handle_origin
        # How many parse threads the watcher's ThreadPoolExecutor runs.
        # ``None`` means "no change"; the runner's default is 4.
        self.parse_concurrency = parse_concurrency
        # How many parallel HTTP upload workers drain the queue. ``None``
        # means "no change"; the runner's default is 2 (v0.5.8+).
        self.upload_concurrency = upload_concurrency
        # How many games to pack into one ``POST /v1/games`` request.
        # ``None`` means "no change"; the runner's default is 40 (v0.5.8+).
        self.upload_batch_size = upload_batch_size
        # Date-range filter for the watcher. ``None`` means "no change";
        # ``"all"`` (or any unrecognised value) means "no filter". See
        # ``apps/agent/sc2tools_agent/sync_filter.py`` for the preset
        # vocabulary — same ids the website uses on its filter bar.
        self.sync_filter_preset = sync_filter_preset
        self.sync_filter_since = sync_filter_since
        self.sync_filter_until = sync_filter_until
        # Auto-update consent. ``None`` means "no change"; ``True``
        # restores the default install-when-released behaviour and
        # ``False`` turns the updater notify-only (the compatibility
        # floor in ``updater.update_is_mandatory`` still overrides).
        self.auto_update_enabled = auto_update_enabled
        self.replay_capture_enabled = replay_capture_enabled
        # OBS auto scene switching. ``None`` means "no change" for each
        # field, same as everything above. ``obs_password`` uses the
        # empty string to mean "clear it" so a user can remove a saved
        # password without hand-editing agent.json.
        self.obs_scene_switch_enabled = obs_scene_switch_enabled
        self.obs_host = obs_host
        self.obs_port = obs_port
        self.obs_password = obs_password
        self.obs_password_intent = obs_password_intent
        self.obs_credential_revision = obs_credential_revision
        self.obs_credential_status = obs_credential_status
        # Phase -> scene name. An empty value means "don't switch for
        # this phase"; the full dict replaces whatever was stored.
        self.obs_scene_map = obs_scene_map
        self.obs_switch_debounce_sec = obs_switch_debounce_sec
        self.obs_switch_on_replays = obs_switch_on_replays
        self.obs_website_add_enabled = obs_website_add_enabled


# ---------------------------------------------------------------------
# GuiUI — the interface the runner talks to.
# ---------------------------------------------------------------------


class GuiUI:
    """Headless wrapper around the Qt main window.

    Keep this class pure-Python on the surface. The runner constructs
    one of these, calls ``start()`` (which builds the ``QApplication``
    + window) and then forwards events through the same interface
    the tray and console use.

    Why a wrapper around QMainWindow instead of subclassing it?
    Because the runner imports this module unconditionally — even on
    a no-GUI install — and we don't want a ``class _Window(QMainWindow)``
    declaration to evaluate at import time (it would try to import
    PySide6 and ImportError out before ``can_use_gui()`` ever runs).
    """

    def __init__(
        self,
        *,
        version: str,
        dashboard_url: str,
        pairing_url: str,
        log_dir: Path,
        log_file: Path,
        api_base: str,
        replay_folders: List[Path],
        initial_paused: bool,
        initial_paired: bool,
        initial_user_id: Optional[str],
        initial_settings: SettingsPayload,
        synced_count_provider: Optional[Callable[[], int]] = None,
        on_pause: Callable[[bool], None],
        on_resync: Callable[[], None],
        on_resync_cancel: Optional[Callable[[], None]] = None,
        on_choose_folder: Callable[[Optional[Path]], None],
        on_check_updates: Callable[[], None],
        on_save_settings: Callable[[SettingsPayload], None],
        on_quit: Callable[[], None],
        on_restart_agent: Optional[Callable[[], None]] = None,
        on_obs_probe: Optional[Callable[[str, int, str], dict]] = None,
        on_obs_probe_candidate=None,
        obs_credential_provider=None,
        auth_epoch_guard=None,
        initial_auth_epoch=None,
        on_obs_build: Optional[Callable[[dict], dict]] = None,
        stream_status_provider: Optional[Callable[[], dict]] = None,
        on_stream_action: Optional[Callable[[dict], dict]] = None,
        on_companion_action: Optional[Callable[[dict], dict]] = None,
        start_minimized: bool = False,
        build_checkin_available: bool = False,
        build_checkin_positions: Optional[dict] = None,
        on_build_checkin_moved: Optional[Callable[[str, int, int], None]] = None,
        on_build_checkin_reset: Optional[Callable[[], None]] = None,
        build_checkin_preview_race: Optional[Callable[[], Optional[str]]] = None,
        window_geometry: Optional[str] = None,
        window_page: Optional[str] = None,
        on_window_state: Optional[Callable[[str, str], None]] = None,
        window_information_layout: str = "standard",
        on_window_information_layout: Optional[Callable[[str], None]] = None,
        window_navigation: Optional[dict] = None,
        on_window_navigation: Optional[Callable[[dict], None]] = None,
        window_skin: str = "default",
        window_animations: bool = True,
        on_window_appearance: Optional[Callable[[str, bool], None]] = None,
        on_pairing_retry: Optional[Callable[[], None]] = None,
        on_pairing_refresh: Optional[Callable[[], None]] = None,
        on_link_again: Optional[Callable[[], None]] = None,
        on_sync_retry: Optional[Callable[[], None]] = None,
        settings_identity_provider: Optional[Callable] = None,
        state_dir: Optional[Path] = None,
        tray_available: bool = True,
        initial_tray_hint_shown: bool = False,
        close_without_tray: Optional[str] = None,
        on_tray_hint: Optional[Callable[[], None]] = None,
        on_close_policy: Optional[Callable[[str], None]] = None,
        on_install_update=None,
        on_update_later=None,
        on_restore_folders=None,
        recent_games_enabled=False, replay_librarian=None, pro_replays=None,
        on_recent_retry=None,
        on_import_current_season=None,
        companion_panel_positions: Optional[dict] = None,
        on_companion_panel_positions: Optional[Callable[[dict], None]] = None,
    ) -> None:
        self._recent_games_enabled, self._replay_librarian, self._pro_replays = recent_games_enabled, replay_librarian, pro_replays
        self._on_recent_retry = on_recent_retry or (lambda _paths, _reason: None)
        self._on_import_current_season = on_import_current_season or (lambda: None)
        self._on_restore_folders = on_restore_folders
        self._on_install_update = on_install_update or (lambda: None)
        self._on_update_later = on_update_later or (lambda: None)
        self._state_dir = state_dir
        self._tray_available = tray_available
        self._tray_hint_shown = initial_tray_hint_shown
        self._close_without_tray = close_without_tray
        self._on_tray_hint = on_tray_hint or (lambda: None)
        self._on_close_policy = on_close_policy or (lambda _policy: None)
        self._on_pairing_retry = on_pairing_retry or (lambda: None)
        self._on_pairing_refresh = on_pairing_refresh or (lambda: None)
        self._on_link_again = on_link_again or (lambda: None)
        self._on_sync_retry = on_sync_retry or (lambda: None)
        self._ui_event_lock = threading.RLock()
        self._ui_ready = False
        self._ui_events = deque(maxlen=256)
        # Health is latest-wins, outside the backlog: the newest snapshot and
        # whether a paint for it is already queued.
        self._health = None
        self._health_queued = False
        self._support_service = None
        self._support_latest = None
        self._window_geometry = window_geometry
        self._window_page = window_page
        self._on_window_state = on_window_state
        from ..panel_positions import normalize_panel_positions
        self._companion_panel_positions = normalize_panel_positions(companion_panel_positions)
        self._on_companion_panel_positions = on_companion_panel_positions
        from .window_sizes import normalize_information_layout
        self._window_information_layout = normalize_information_layout(window_information_layout)
        self._on_window_information_layout = on_window_information_layout
        from ..window_navigation import normalize_navigation
        self._window_navigation = normalize_navigation(window_navigation)
        self._on_window_navigation = on_window_navigation
        from .race_visuals import normalize_skin
        self._window_skin = normalize_skin(window_skin)
        self._window_animations = window_animations if type(window_animations) is bool else True
        self._on_window_appearance = on_window_appearance
        self._version = version
        self._dashboard_url = dashboard_url
        self._pairing_url = pairing_url
        self._log_dir = log_dir
        self._log_file = log_file
        self._api_base = api_base
        self._replay_folders = list(replay_folders)
        self._initial_paused = initial_paused
        self._initial_paired = initial_paired
        self._initial_user_id = initial_user_id
        self._settings_identity_provider = settings_identity_provider
        self._initial_settings = initial_settings
        # Authoritative "total replays synced" source. The runner wires
        # this to a count over ``state.uploaded``'s dated entries so the
        # dashboard stat survives agent restarts and stays truthful
        # across resyncs (the old session-local += counter reset to 0
        # on every launch and double-counted re-uploads).
        self._synced_count_provider = synced_count_provider
        self._start_minimized = start_minimized

        self._on_pause = on_pause
        self._on_resync = on_resync
        self._on_resync_cancel = on_resync_cancel
        self._on_choose_folder = on_choose_folder
        self._on_check_updates = on_check_updates
        self._on_save_settings = on_save_settings
        self._on_quit = on_quit
        self._on_restart_agent = on_restart_agent or (lambda: None)
        # OBS helpers. Both block on a network round-trip, so the
        # window calls them from a worker thread and delivers the
        # result back over ``signals.obsProbeDone``. Optional: a build
        # without the OBS dependency installed leaves them None and
        # the panel degrades to "unavailable".
        self._on_obs_probe = on_obs_probe
        self._on_obs_probe_candidate = on_obs_probe_candidate
        self._obs_credential_provider = obs_credential_provider
        self._auth_epoch_guard = auth_epoch_guard
        self._initial_auth_epoch = initial_auth_epoch
        self._on_obs_build = on_obs_build
        self._stream_status_provider = stream_status_provider
        self._on_stream_action = on_stream_action
        self._on_companion_action = on_companion_action
        # Build check-in cards (``build_checkin_window``). Unavailable
        # under --no-live, where no controller runs. The proxy is handed
        # to the controller on the boot worker; calls that arrive before
        # the window exists wait in a short backlog.
        self._build_checkin_available = build_checkin_available
        self._build_checkin_positions = dict(build_checkin_positions or {})
        self._on_build_checkin_moved = on_build_checkin_moved
        self._on_build_checkin_reset = on_build_checkin_reset
        self._build_checkin_preview_race = build_checkin_preview_race
        self._checkin_proxy = None
        self._checkin_lock = threading.Lock()
        self._checkin_ready = False
        self._checkin_backlog: Deque[tuple] = deque(maxlen=64)

        # Lazily populated at start()
        self._app = None
        self._window = None
        self._signals = None
        self._started_event = threading.Event()
        self._pending_replay_archive_status: Optional[tuple[int, int]] = None

    def _dispatch(self, name, *args):
        with self._ui_event_lock:
            if not self._ui_ready or self._signals is None:
                self._ui_events.append((name,args))
                return
        getattr(self._signals,name).emit(*args)

    def _flush_ui_events(self):
        with self._ui_event_lock:
            self._ui_ready = True
            events = list(self._ui_events)
            self._ui_events.clear()
            self._pending_replay_archive_status = None
        for name,args in events:
            getattr(self._signals,name).emit(*args)
        if self._support_latest is not None:
            self._signals.supportChanged.emit()

    # ---------------- public sink interface ----------------

    def confirm_obs_add_source(self, payload):
        import time
        if not self._ui_ready or self._signals is None:
            return False
        from ..live.widget_sizes import widget_sizes
        if payload.get("widget") not in widget_sizes():
            return False
        deadline = min(payload["expiresAt"] / 1000, time.time() + 40)
        request = dict(payload, expiresAt=deadline * 1000, done=threading.Event(), accepted=False,
                       label={"opponent": "Opponent identity", "ghost-build": "Ghost Build coach"}.get(payload["widget"], payload["widget"].replace("-", " ").title()))
        self._signals.obsAddConfirmation.emit(request)
        request["done"].wait(max(0, deadline - time.time()))
        accepted = request["done"].is_set() and request["accepted"]
        request["done"].set()
        return True if accepted else "expired" if time.time() >= deadline else False

    def choose_folder(self):
        self._dispatch("chooseFolderRequested")

    def request_resync(self):
        self._dispatch("resyncRequested")

    def on_resync_status(self, status: dict) -> None:
        """Worker sink. Freeze the counters before handing them to Qt."""
        self._dispatch("resyncStatus", dict(status))

    def check_updates(self):
        self._dispatch("checkUpdatesRequested")

    def on_phase(self, phase, detail=""):
        self._dispatch("phaseChanged", phase, detail)

    def on_analyzer_probe(self, ok, diag):
        self._dispatch("analyzerProbe", ok, diag)

    def on_health(self, snapshot) -> None:
        """Keep the newest snapshot; at most one paint waits for it.

        Never queued in the pre-window backlog, so a burst of snapshots
        can't push pairing or phase events out of it.
        """
        with self._ui_event_lock:
            self._health = snapshot
            if not self._ui_ready or self._signals is None or self._health_queued:
                return
            self._health_queued = True
        self._signals.healthChanged.emit()

    def set_support_service(self, service):
        with self._ui_event_lock:
            self._support_service, self._support_latest = service, None

    def on_support_result(self, result):
        service = self._support_service
        if service is None or not service.is_current(result.run_nonce):
            return
        with self._ui_event_lock:
            if self._support_service is not service:
                return
            self._support_latest = result  # One safe latest result, never a private plan backlog.
            ready = self._ui_ready and self._signals is not None
        if ready:
            self._signals.supportChanged.emit()

    def _take_support(self):
        with self._ui_event_lock:
            result, self._support_latest = self._support_latest, None
            return result

    def show_help(self):
        self._dispatch("helpRequested")

    def copy_support_info(self):
        self._dispatch("supportCopyRequested")

    def _take_health(self):
        with self._ui_event_lock:
            self._health_queued = False
            return self._health

    def on_paused(self, paused, until=None):
        self._dispatch("pauseChanged", paused, float(until or 0))

    def set_release_notes(self, notes):
        self._dispatch("releaseNotes", notes)

    def show_update_state(self, release, state, detail=""):
        self._dispatch("updateState", release, state, detail)

    def show_site_notice(self, notice):
        self._dispatch("siteNotice", notice)

    def show_transient_notice(self, message):
        self._dispatch("transientNotice", message)

    def on_pairing_state(self, state) -> None:
        if not self._epoch_current(getattr(state, "owner_epoch", None)):
            return
        self._dispatch("pairingState", state)

    def _epoch_current(self, epoch):
        if self._auth_epoch_guard is None:
            return True
        try:
            return self._auth_epoch_guard(epoch) is True
        except Exception:
            return False

    def _obs_credential_metadata(self):
        if self._obs_credential_provider is None:
            initial = self._initial_settings
            revision = initial.obs_credential_revision
            status = initial.obs_credential_status
            if revision is None:
                revision = 0
            if status is None:
                status = "available" if type(initial.obs_password) is str and initial.obs_password else "cleared"
            return revision, status, False
        try:
            value = self._obs_credential_provider()
            if (type(value) is tuple and len(value) == 3 and (value[0] is None or type(value[0]) is int and value[0] >= 0)
                and type(value[1]) is str and value[1] in ("available", "cleared", "missing", "unreadable", "legacy", "retired")
                and type(value[2]) is bool):
                return value
        except Exception:
            pass
        return None, "unreadable", False

    def on_unlinked(self) -> None:
        if self._auth_epoch_guard is not None:
            return
        with self._ui_event_lock:
            self._support_latest = None
        self._dispatch("unlinked")

    def on_unlinked_current(self, epoch) -> None:
        if self._epoch_current(epoch):
            self._dispatch("unlinkedCurrent", epoch)

    def on_connection_state(self, kind, since, next_retry_at, waiting_count) -> None:
        self._dispatch("connectionState", kind, since, next_retry_at, waiting_count)

    def show_pairing_code(self, code: str) -> None:
        if self._auth_epoch_guard is not None:
            return  # Guarded showing-state carries this code and its epoch.
        self._dispatch("pairingCode", code)

    def on_paired(self, user_id: str) -> None:
        if self._auth_epoch_guard is not None:
            return
        with self._ui_event_lock:
            self._support_latest = None
        self._dispatch("paired", user_id)

    def on_paired_current(self, user_id, epoch) -> None:
        if type(user_id) is str and self._epoch_current(epoch):
            self._dispatch("pairedCurrent", user_id, epoch)

    def on_status(self, status: str) -> None:
        self._dispatch("status", status)

    def on_upload_success(self, filename: str) -> None:
        self._dispatch("uploadSuccess", filename)

    def on_game_synced(self, path, summary) -> None:
        self._dispatch("gameSynced", str(path), dict(summary))

    def on_recent_snapshot(self, snapshot) -> None:
        self._dispatch("recentSnapshot", snapshot)

    def on_import_progress(self, snapshot) -> None:
        if self._auth_epoch_guard is not None:
            return
        self._dispatch("importProgress", snapshot)

    def on_import_progress_current(self, snapshot, epoch) -> None:
        if self._epoch_current(epoch):
            self._dispatch("importProgressCurrent", snapshot, epoch)

    def on_upload_failed(self, filename: str, reason: str) -> None:
        self._dispatch("uploadFailed", filename, reason)

    def on_pending(self, count: int) -> None:
        self._dispatch("pendingChanged", int(count))

    def on_update_available(self, latest: str) -> None:
        self._dispatch("updateAvailable", latest)

    def set_replay_folders(self, folders: List[Path]) -> None:
        self._dispatch("foldersChanged", [str(p) for p in folders])

    def show_settings_status(self, status: str) -> None:
        """Surface a settings-tab status line and refresh the
        dashboard's filter chip from the latest agent state.

        Called by the runner after a Settings → Save click — for the
        date-range filter we want the user to see (a) confirmation
        that the change took effect immediately, and (b) the apply
        summary (queued uploads dropped, previously-filtered replays
        re-enabled). The toast self-dismisses after ~5 s.
        """
        self._dispatch("settingsStatus", str(status))

    def show_update_notice(self, message: str, *, sticky: bool = False) -> None:
        """Surface an update-flow notice on the dashboard status card.

        The runner calls this from ``_handle_update_available`` so the
        window states exactly what the updater is doing — installing
        now, waiting because auto-update is off, or (source installs)
        needing a manual installer run. ``sticky`` notices persist
        until replaced; transient ones self-clear after a few seconds.
        """
        self._dispatch("updateNotice", str(message), bool(sticky))

    def on_replay_archive_status(
        self,
        missing_games: int,
        total_games: int,
    ) -> None:
        """Show the one-time replay archive recovery action.

        The startup worker can finish its status request just before Qt has
        constructed its signals, so retain one pending value and replay it as
        soon as the window exists instead of racing the prompt away.
        """
        status = (max(0, int(missing_games)), max(0, int(total_games)))
        if not self._ui_ready:
            self._pending_replay_archive_status = status
        self._dispatch("replayArchiveStatus", *status)

    def build_checkin_view(self):
        """The view the build check-in controller paints through.

        Called on the boot worker: returns a thread-safe proxy that
        forwards every call over ``signals.buildCheckin``; the card
        windows are created on the GUI thread.
        """
        if self._checkin_proxy is None:
            from .build_checkin_window import CheckinViewProxy

            self._checkin_proxy = CheckinViewProxy(self._emit_build_checkin)
        return self._checkin_proxy

    def _build_checkin_controller(self):
        proxy = self._checkin_proxy
        return proxy.controller if proxy is not None else None

    def _emit_build_checkin(self, method: str, args: tuple) -> None:
        with self._checkin_lock:
            if not self._checkin_ready:
                self._checkin_backlog.append((method, args))
                return
        self._signals.buildCheckin.emit(method, args)

    def _start_build_checkin_delivery(self) -> None:
        """The window is wired: deliver the backlog, then live calls.

        Runs on the GUI thread, so the backlog is painted synchronously
        ahead of any call a worker queues from here on.
        """
        with self._checkin_lock:
            self._checkin_ready = True
            backlog = list(self._checkin_backlog)
            self._checkin_backlog.clear()
        for method, args in backlog:
            self._signals.buildCheckin.emit(method, args)

    # ---------------- lifecycle ----------------

    def run(self) -> int:
        """Build the Qt app + window and block on the event loop.

        Must be called on the main thread.
        Returns the exit code from ``QApplication.exec()``.
        """
        QtCore, QtGui, QtWidgets = _qt()

        from ..crash_capture import install_qt_message_handler
        install_qt_message_handler(QtCore)  # before the app, so startup warnings are kept
        app = QtWidgets.QApplication.instance() or QtWidgets.QApplication(
            sys.argv if sys.argv else [""],
        )
        app.setApplicationName("SC2 Tools Agent")
        app.setApplicationDisplayName("SC2 Tools Agent")
        app.setQuitOnLastWindowClosed(False)
        app.setStyleSheet(_STYLE)
        self._app = app

        self._signals = _GuiSignals()
        window = _MainWindow(
            ui=self,
            signals=self._signals,
            QtCore=QtCore,
            QtGui=QtGui,
            QtWidgets=QtWidgets,
        )
        self._window = window
        app.aboutToQuit.connect(window._companion_page.shutdown)
        if self._state_dir is not None:
            from ..activation import listen
            try:
                self._activation_server = listen(self._state_dir, window._on_show_requested, parent=window)
            except OSError:
                log.exception("window_activation_listener_failed")

        if self._pending_replay_archive_status is not None:
            self._signals.replayArchiveStatus.emit(
                *self._pending_replay_archive_status,
            )
            self._pending_replay_archive_status = None
        self._start_build_checkin_delivery()

        if self._start_minimized:
            log.info("gui_starting_minimized")
        else:
            window._prepare_explicit_open()
            window.show()

        self._started_event.set()

        rc = app.exec()
        log.info("gui_event_loop_exited rc=%s", rc)
        return rc

    def request_quit(self) -> None:
        """Ask the GUI to close (e.g. from the tray's Quit menu)."""
        self._dispatch("quitRequested")

    def toggle_practice_hud_move(self):
        self._dispatch("practiceMoveRequested")

    def show_window(self) -> None:
        """Bring the window to the foreground (e.g. from a tray click)."""
        self._dispatch("showRequested")

    def started(self, timeout_sec: float = 10.0) -> bool:
        """Block until ``run()`` has built the window. Used by tests."""
        return self._started_event.wait(timeout=timeout_sec)


# ---------------------------------------------------------------------
# Internal Qt classes — only constructed inside GuiUI.run() so they
# never evaluate at import time on a no-GUI install.
# ---------------------------------------------------------------------


def _make_signals():
    """Construct the GuiSignals QObject with all sink signals.

    Defining this inside a function keeps PySide6 imports lazy.
    """
    from PySide6 import QtCore

    class GuiSignals(QtCore.QObject):
        # All UI-mutating events flow through these signals so the
        # background threads never touch widgets directly. Qt routes
        # them onto the GUI thread automatically via the default
        # AutoConnection.
        phaseChanged = QtCore.Signal(str, str)
        analyzerProbe = QtCore.Signal(bool, str)
        # A newer health snapshot is waiting; the window paints the newest.
        healthChanged = QtCore.Signal()
        supportChanged = QtCore.Signal()
        helpRequested = QtCore.Signal()
        supportCopyRequested = QtCore.Signal()
        pauseChanged = QtCore.Signal(bool, float)
        transientNotice = QtCore.Signal(str)
        updateState = QtCore.Signal(object, str, str)
        releaseNotes = QtCore.Signal(str)
        siteNotice = QtCore.Signal(object)
        chooseFolderRequested = QtCore.Signal()
        resyncRequested = QtCore.Signal()
        resyncStatus = QtCore.Signal(object)
        checkUpdatesRequested = QtCore.Signal()
        pairingState = QtCore.Signal(object)
        unlinked = QtCore.Signal()
        unlinkedCurrent = QtCore.Signal(object)
        connectionState = QtCore.Signal(str, float, float, int)
        pairingCode = QtCore.Signal(str)
        paired = QtCore.Signal(str)
        pairedCurrent = QtCore.Signal(str, object)
        status = QtCore.Signal(str)
        uploadSuccess = QtCore.Signal(str)
        gameSynced = QtCore.Signal(str, object)
        recentSnapshot = QtCore.Signal(object)
        importProgress = QtCore.Signal(object)
        importProgressCurrent = QtCore.Signal(object, object)
        uploadFailed = QtCore.Signal(str, object)
        pendingChanged = QtCore.Signal(int)
        updateAvailable = QtCore.Signal(str)
        # Free-text update-flow notice for the status card. ``sticky``
        # notices persist (pending update); transient ones self-clear.
        updateNotice = QtCore.Signal(str, bool)
        # Result of a user-initiated "Check for updates" round-trip —
        # re-enables the button and surfaces the outcome.
        updateCheckDone = QtCore.Signal(str)
        # One-time original-replay archive backfill prompt. Counts only;
        # never sends filenames or game IDs through the UI layer.
        replayArchiveStatus = QtCore.Signal(int, int)
        foldersChanged = QtCore.Signal(list)
        settingsStatus = QtCore.Signal(str)
        settingsSaveDone = QtCore.Signal(object, object)
        # Result of a Test-connection or Build-scenes round-trip. The
        # payload dict carries ``kind`` plus whatever that operation
        # discovered; see ``_on_obs_probe_done``.
        obsProbeDone = QtCore.Signal(dict)
        obsAddConfirmation = QtCore.Signal(object)
        # Build check-in view calls from the controller's state thread:
        # (BuildCheckinView method name, args tuple of frozen models).
        buildCheckin = QtCore.Signal(str, object)
        practiceChanged = QtCore.Signal(object)
        practiceMoveRequested = QtCore.Signal()
        setupRequested = QtCore.Signal(object)
        quitRequested = QtCore.Signal()
        showRequested = QtCore.Signal()

    return GuiSignals()


def _GuiSignals():  # noqa: N802 — class-style factory
    return _make_signals()


def _ObsBuildDialog(
    *, parent, QtWidgets, webcams, games, update_existing=False,
):  # noqa: N802
    """Confirm-before-write dialog for the scene builder.

    The builder changes a user's OBS, so nothing is sent until they
    have seen which sources will be
    used and what will be created. Source pickers rather than
    auto-detection: guessing wrong puts the desktop on stream.
    """

    class Dialog(QtWidgets.QDialog):
        def __init__(self) -> None:
            super().__init__(parent)
            self.setWindowTitle(
                "Update SC2 Tools scenes"
                if update_existing
                else "Build SC2 Tools scenes"
            )
            self.setMinimumWidth(460)
            outer = QtWidgets.QVBoxLayout(self)
            scroll = QtWidgets.QScrollArea()
            scroll.setWidgetResizable(True)
            scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            contents = QtWidgets.QWidget()
            scroll.setWidget(contents)
            outer.addWidget(scroll)
            v = QtWidgets.QVBoxLayout(contents)
            v.setContentsMargins(20, 18, 20, 18)
            v.setSpacing(12)

            intro = QtWidgets.QLabel(
                "This creates two new scenes:\n\n"
                "  • SC2 Tools — Between Games: big camera, chat "
                "column, small game inset and the SC2 backdrop.\n"
                "  • SC2 Tools — In Game: game full-screen with the "
                "camera tucked in the corner.\n\n"
                "Both scenes include a topmost Stream Dock cover. It is "
                "transparent during normal play, then displays Starting "
                "Soon or BRB above either layout when you select one.\n\n"
                "Your existing scenes are not touched. Both use the "
                "sources you pick below — the same capture, not a "
                "second copy, so there is no extra CPU cost."
            )
            if update_existing:
                intro.setText(
                    "This adds only the selected missing during-game sources "
                    "to your existing SC2 Tools In Game scene. Existing sources, "
                    "settings and their relative order stay in place.\n\n"
                    "A matching Browser Source is reused to avoid duplicate "
                    "audio. Nothing is removed or rebuilt. A missing generated "
                    "scene can be built separately."
                )
            intro.setWordWrap(True)
            v.addWidget(intro)

            if update_existing:
                picker_note = QtWidgets.QLabel(
                    "The capture choices below are ignored by Update. They "
                    "are used only if you choose Replace instead."
                )
                picker_note.setWordWrap(True)
                picker_note.setObjectName("muted")
                v.addWidget(picker_note)

            form = QtWidgets.QFormLayout()
            form.setHorizontalSpacing(16)
            form.setVerticalSpacing(10)

            self._webcam = QtWidgets.QComboBox()
            self._webcam.addItem("— none —", "")
            for name in webcams:
                self._webcam.addItem(name, name)
            if webcams:
                self._webcam.setCurrentIndex(1)
            form.addRow("Webcam", self._webcam)

            self._game = QtWidgets.QComboBox()
            self._game.addItem("— none —", "")
            for name in games:
                self._game.addItem(name, name)
            if games:
                self._game.setCurrentIndex(1)
            form.addRow("Game capture", self._game)
            v.addLayout(form)

            from ..live.obs_game_overlay import GAME_WIDGETS, GAME_WIDGET_LABELS
            during = QtWidgets.QGroupBox("During games")
            during_layout = QtWidgets.QVBoxLayout(during)
            self._during_game = {}
            for key in GAME_WIDGETS:
                label = GAME_WIDGET_LABELS[key] + (" (1920 × 56)" if key == "stats-ticker" else "")
                if key == "ghost-build":
                    label += " (URL setup needed)"
                checkbox = QtWidgets.QCheckBox(label)
                checkbox.setChecked(key == "overlay")
                self._during_game[key] = checkbox
                during_layout.addWidget(checkbox)
            self._show_credit = QtWidgets.QCheckBox("Show SC2 Tools credit on the all-in-one overlay")
            self._show_credit.setChecked(True)
            during_layout.addWidget(self._show_credit)
            ghost_note = QtWidgets.QLabel("Ghost Build uses your account assignments. Choose Practice on a website build or assign a timed build in Look; this source URL updates automatically.")
            ghost_note.setWordWrap(True)
            during_layout.addWidget(ghost_note)
            v.addWidget(during)

            if not webcams or not games:
                warn = QtWidgets.QLabel(
                    (
                        "Some capture choices weren't found. That does not "
                        "affect Update; it matters only if you choose Replace."
                        if update_existing
                        else "Some sources weren't found in OBS. The scenes "
                        "will still be built — add anything missing "
                        "afterwards; they're ordinary scenes you can edit."
                    )
                )
                warn.setWordWrap(True)
                warn.setObjectName("muted")
                v.addWidget(warn)

            self._rebuild = QtWidgets.QCheckBox(
                (
                    "Replace the scenes instead (resets custom changes)"
                    if update_existing
                    else "Replace them if they already exist"
                ),
            )
            self._rebuild.setToolTip(
                "Only ever removes scenes named \u201cSC2 Tools — …\u201d. "
                "Any customisation you made to those two is lost.",
            )
            v.addWidget(self._rebuild)

            buttons = QtWidgets.QDialogButtonBox(
                QtWidgets.QDialogButtonBox.Ok
                | QtWidgets.QDialogButtonBox.Cancel,
            )
            buttons.button(QtWidgets.QDialogButtonBox.Ok).setText(
                "Update" if update_existing else "Build",
            )
            buttons.button(QtWidgets.QDialogButtonBox.Cancel).setDefault(True)
            buttons.button(QtWidgets.QDialogButtonBox.Cancel).setFocus()
            self._cancel = buttons.button(QtWidgets.QDialogButtonBox.Cancel)
            buttons.accepted.connect(self.accept)
            buttons.rejected.connect(self.reject)
            outer.addWidget(buttons)
            screen = self.screen()
            height = min(720, screen.availableGeometry().height() - 60) if screen else 640
            self.resize(560, max(300, height))

        def showEvent(self, event):
            super().showEvent(event)
            self._cancel.setDefault(True)
            self._cancel.setFocus()

        def webcam(self) -> str:
            return self._webcam.currentData() or ""

        def game(self) -> str:
            return self._game.currentData() or ""

        def during_game_widgets(self):
            return [key for key, checkbox in self._during_game.items() if checkbox.isChecked()]

        def show_overlay_credit(self):
            return self._show_credit.isChecked()

        def rebuild(self) -> bool:
            return self._rebuild.isChecked()

    return Dialog()


def _MainWindow(*, ui, signals, QtCore, QtGui, QtWidgets):  # noqa: N802
    """Build and return the main window."""

    class ObsPortSpinBox(QtWidgets.QSpinBox):
        """Keep scrolling the settings page from editing the connection."""

        def wheelEvent(self, event) -> None:
            # Ignore even while focused, so the enclosing scroll area can
            # handle the wheel. Typing, arrow keys and buttons remain usable.
            event.ignore()

    class MainWindow(QtWidgets.QMainWindow):
        """Top-level window — sidebar nav + stacked content area."""

        # Cap the in-memory recent uploads. Anything past this falls off
        # the table; the cloud is the source of truth for the full list.
        _PAGE_KEYS = ("dashboard", "recent", "log", "settings", "streams", "companion", "help")
        apiTestDone = QtCore.Signal(str, int, str)
        MAX_RECENT = 200
        # Tail parsing and its record cap live in activity_log.py.
        LOG_TAIL_INTERVAL_MS = 1500

        def __init__(self) -> None:
            super().__init__()
            # Every page, panel and floating window scrolls with the mouse wheel.
            install_wheel_router(QtWidgets.QApplication.instance(), QtCore, QtWidgets)
            self.setWindowFlag(QtCore.Qt.FramelessWindowHint, True)
            self.setAttribute(QtCore.Qt.WA_TranslucentBackground)
            self.setWindowTitle(f"SC2 Tools Agent  ·  v{ui._version}")
            self.resize(1220, 800)
            self.setMinimumSize(480, 360)

            # Window icon — reuse the tray PNG so the alt-tab thumbnail
            # matches the system tray glyph.
            icon_path = Path(__file__).resolve().parent / "tray_icon.png"
            if icon_path.exists():
                icon = QtGui.QIcon()
                pixmap = QtGui.QPixmap(str(icon_path))
                for size in (16,24,32,48,64,256):
                    icon.addPixmap(pixmap.scaled(size,size,QtCore.Qt.KeepAspectRatio,QtCore.Qt.SmoothTransformation))
                self.setWindowIcon(icon)

            self._status = "starting"
            self._paused = ui._initial_paused
            # Startup state is local UI context; support output uses the safe service.
            self._boot_detail = ""
            self._analyzer_diag = ""
            self._paired = ui._initial_paired
            self._visible_auth_epoch = ui._initial_auth_epoch
            self._window_information_layout = ui._window_information_layout
            self._window_navigation = ui._window_navigation
            self._user_id = ui._initial_user_id
            self._uploaded_count = 0 if ui._recent_games_enabled else self._query_synced_count(default=0)
            self._history_facts = None
            self._import_progress = {"phase": "idle"}
            self._resync_panels = []
            self._resync_status = {}
            self._can_cancel_resync = ui._on_resync_cancel is not None
            self._folder_generation = 0
            self._folder_removed_instant = set()
            self._pending_count = 0
            self._last_upload: Optional[tuple[str, datetime]] = None
            self._update_pending: Optional[str] = None
            self._recent: Deque[tuple[datetime, str, bool, str]] = deque(
                maxlen=self.MAX_RECENT,
            )
            # The saved sync filter, which a replay-library Re-sync checks
            # (the status card's filter row comes from health snapshots).
            # Sourced from ``_initial_settings`` at boot and refreshed every
            # time the user clicks Save; never read from the live combo
            # widget, so an in-progress edit (typing a custom date,
            # hovering the dropdown) can't count before the user presses Save.
            self._active_filter_label = self._compute_filter_label(
                preset=ui._initial_settings.sync_filter_preset,
                since_iso=ui._initial_settings.sync_filter_since,
                until_iso=ui._initial_settings.sync_filter_until,
            )

            self._build_layout()
            self._refresh_recent()
            self._settings_toast_timer = QtCore.QTimer(self)
            self._settings_toast_timer.setSingleShot(True)
            self._settings_toast_timer.timeout.connect(self._settings_status.clear)
            self._save_ack = False
            self._settings_save_pending = False
            self._settings_restart_notice = ""
            self.apiTestDone.connect(self._on_api_test_done)
            self._window_state_timer = QtCore.QTimer(self)
            self._window_state_timer.setSingleShot(True)
            self._window_state_timer.setInterval(1000)
            self._window_state_timer.timeout.connect(self._save_window_state)
            self._stats_refresh_timer = QtCore.QTimer(self)
            self._stats_refresh_timer.setSingleShot(True)
            self._stats_refresh_timer.setInterval(250)
            self._stats_refresh_timer.timeout.connect(self._refresh_stats)
            self._find_log_shortcut = QtGui.QShortcut(QtGui.QKeySequence("Ctrl+F"), self)
            self._find_log_shortcut.setContext(QtCore.Qt.WindowShortcut)
            self._find_log_shortcut.activated.connect(self._focus_log_search)
            from .page_shortcuts import install_page_shortcuts
            self._page_shortcuts = install_page_shortcuts(
                self, QtCore=QtCore, QtGui=QtGui, go_to=self._go_to_page,
                refresh=self._refresh_open_page, save=self._save_settings_shortcut,
                nav_buttons=self._nav_focus_order, search=self._open_quick_jump,
            )
            self._stack.currentChanged.connect(lambda _index: self._schedule_window_state())
            guard_value_widgets(self._stack.widget(3), QtCore, QtWidgets)
            from .build_checkin_window import BuildCheckinHost

            self._checkin_host = BuildCheckinHost(
                controller=ui._build_checkin_controller,
                positions=ui._build_checkin_positions,
                on_moved=ui._on_build_checkin_moved,
                settings=self._checkin_settings,
                preview_race=ui._build_checkin_preview_race,
                on_reset_positions=ui._on_build_checkin_reset,
                assistance_reason=self._companion_page.assistance_off_reason,
            )
            self._checkin_host.set_skin(ui._window_skin)
            if callable(ui._on_companion_action):
                self._companion_page.assistanceChanged.connect(self._checkin_host.set_panels_enabled)
                self._checkin_host.set_panels_enabled(self._companion_page.assistance_enabled())
                self._companion_page.modesChanged.connect(self._checkin_host.set_feature_gates)
                from .assistance_hotkey import build_assistance_hotkey

                self._assistance_hotkey = build_assistance_hotkey(
                    QtWidgets.QApplication.instance(), self._toggle_assistance,
                    QtCore=QtCore,
                )
                self._companion_page.hotkeyEnabledChanged.connect(self._set_assistance_hotkey)
                QtWidgets.QApplication.instance().aboutToQuit.connect(self._assistance_hotkey.shutdown)
            self._wire_signals()
            self._refresh_controls()
            self._refresh_stats()
            self._refresh_pairing_card()
            self._populate_settings()
            self._install_settings_draft()
            self._saved_api_base = self._api_input.text().strip().rstrip("/")
            self._loaded_restart_values = (
                self._saved_api_base, self._log_combo.currentText(),
                ui._initial_settings.parse_concurrency or int(self._concurrency_slider.value()),
            )
            self._restore_window_state()
            # Unlike the other draft fields, this is a live safety switch: a
            # streamer who unchecks it expects the agent to stop driving OBS
            # now, not after finding and pressing Save at the bottom of the
            # page. Connect only after population so seeding the saved value
            # cannot write state during window construction.
            self._obs_enable_last_saved = self._obs_enable_check.isChecked()
            self._obs_enable_check.toggled.connect(
                self._toggle_obs_scene_switch,
            )
            self._replay_capture_last_saved = (
                self._replay_capture_check.isChecked()
            )
            self._replay_capture_check.toggled.connect(
                self._toggle_replay_capture,
            )
            self._refresh_capture_notice()
            ui._flush_ui_events()
            self._render_health(ui._take_health() or self._health_view.snapshot)
            self._tail_log_now()

            # Periodic log tail. Watchdog FS events on Windows are
            # unreliable for tail-style reads of an actively-rotating
            # file, so we poll. Cheap — the file rarely grows fast.
            self._log_timer = QtCore.QTimer(self)
            self._log_timer.setInterval(self.LOG_TAIL_INTERVAL_MS)
            self._log_timer.timeout.connect(self._tail_log_now)
            self._log_timer.start()

        # ---- layout ----

        def _build_layout(self) -> None:
            central = QtWidgets.QWidget()
            central.setObjectName("agentRoot")
            self.setCentralWidget(central)

            self._outer_layout = QtWidgets.QVBoxLayout(central)
            self._outer_layout.setContentsMargins(10, 10, 10, 10)
            self._outer_layout.setSpacing(0)
            self._agent_frame = QtWidgets.QFrame()
            self._agent_frame.setObjectName("agentFrame")
            self._agent_frame.setProperty("companion", False)
            self._outer_layout.addWidget(self._agent_frame)
            self._frame_layout = QtWidgets.QVBoxLayout(self._agent_frame)
            self._frame_layout.setContentsMargins(14, 12, 14, 14)
            self._frame_layout.setSpacing(10)
            self._agent_brandbar = QtWidgets.QWidget()
            self._agent_brandbar.setObjectName("agentBrandbar")
            brand_row = QtWidgets.QHBoxLayout(self._agent_brandbar)
            brand_row.setContentsMargins(0, 0, 0, 0)
            brand_row.setSpacing(10)
            from .brand_mark import create_brand_mark
            brand_row.addWidget(create_brand_mark(QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets))
            brand = QtWidgets.QLabel("SC2 TOOLS")
            brand.setObjectName("agentBrand")
            brand_row.addWidget(brand)
            edition = QtWidgets.QLabel("AGENT")
            edition.setObjectName("agentEdition")
            brand_row.addWidget(edition)
            self._agent_edition = edition
            brand_row.addStretch()
            version = QtWidgets.QLabel(f"v{ui._version}")
            version.setObjectName("agentEdition")
            brand_row.addWidget(version)
            self._agent_version = version
            self._agent_menu_button = QtWidgets.QToolButton()
            self._agent_menu_button.setObjectName("agentMenuButton")
            self._agent_menu_button.setText("Agent")
            self._agent_menu_button.setAccessibleName("Agent pages and settings")
            self._agent_menu_button.setPopupMode(QtWidgets.QToolButton.InstantPopup)
            self._agent_menu = QtWidgets.QMenu(self)
            menu = self._agent_menu
            from ..window_navigation import PAGE_TITLES
            menu.addAction("Search…\tCtrl+K", self._open_quick_jump)
            menu.addSeparator()
            for route in ("companion", "dashboard", "recent", "streams", "log", "settings", "help"):
                menu.addAction(PAGE_TITLES[route], lambda _checked=False, destination=route: self._go_to_page(destination))
            menu.addSeparator()
            menu.addAction("Border and animations…", self._open_companion_appearance)
            menu.addAction("Help and troubleshooting", lambda: self._go_to_page("help", keep_settings_draft=True))
            self._check_updates_action = menu.addAction("Check for updates", self._check_updates_from_menu)
            menu.addSeparator()
            menu.addAction("Quit SC2 Tools", ui._on_quit)
            self._agent_menu_button.setMenu(menu)
            brand_row.addWidget(self._agent_menu_button)
            from .window_chrome import build_window_controls
            self._agent_window_controls = build_window_controls(self._agent_brandbar, window=self, QtCore=QtCore, QtWidgets=QtWidgets)
            brand_row.addWidget(self._agent_window_controls)
            self._frame_layout.addWidget(self._agent_brandbar)
            body = QtWidgets.QHBoxLayout()
            body.setContentsMargins(0, 0, 0, 0)
            body.setSpacing(12)
            self._frame_layout.addLayout(body, 1)
            self._agent_body = body

            self._sidebar = self._build_sidebar()
            body.addWidget(self._sidebar)

            self._agent_display = QtWidgets.QFrame()
            self._agent_display.setObjectName("agentDisplay")
            self._agent_display.setProperty("companion", False)
            display_layout = QtWidgets.QVBoxLayout(self._agent_display)
            display_layout.setContentsMargins(0, 0, 0, 0)
            display_layout.setSpacing(0)
            self._agent_toolbar = QtWidgets.QWidget()
            self._agent_toolbar.setObjectName("agentPageToolbar")
            toolbar = QtWidgets.QHBoxLayout(self._agent_toolbar)
            toolbar.setContentsMargins(12, 10, 12, 0)
            toolbar.setSpacing(8)
            self._agent_companion_button = QtWidgets.QPushButton("‹ Companion")
            self._agent_companion_button.setToolTip("Return to Companion without losing your place or unsaved settings.")
            self._agent_companion_button.clicked.connect(lambda: self._go_to_page("companion"))
            toolbar.addWidget(self._agent_companion_button)
            home_button = QtWidgets.QPushButton("Home")
            home_button.setAccessibleName("Agent dashboard")
            home_button.clicked.connect(lambda: self._go_to_page("dashboard"))
            toolbar.addWidget(home_button)
            self._agent_section_label = QtWidgets.QLabel()
            self._agent_section_label.setObjectName("agentBreadcrumb")
            self._agent_section_label.setTextFormat(QtCore.Qt.PlainText)
            self._agent_section_label.setMinimumWidth(0)
            self._agent_section_label.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Preferred)
            toolbar.addWidget(self._agent_section_label, 1)
            toolbar_search = QtWidgets.QPushButton("Search")
            toolbar_search.setAccessibleName("Search pages, tabs and settings")
            toolbar_search.setToolTip("Jump to any page, tab or setting (Ctrl+K)")
            toolbar_search.clicked.connect(self._open_quick_jump)
            toolbar.addWidget(toolbar_search)
            display_layout.addWidget(self._agent_toolbar)
            self._stack = QtWidgets.QStackedWidget()
            self._stack.setObjectName("agentPageStack")
            display_layout.addWidget(self._stack, stretch=1)
            body.addWidget(self._agent_display, stretch=1)

            self._stack.addWidget(self._build_dashboard())
            self._stack.addWidget(self._build_recent_tab())
            self._stack.addWidget(self._build_logs_tab())
            self._stack.addWidget(self._build_settings_tab())
            from .streams_page import build_streams_page
            self._stack.addWidget(build_streams_page(
                self, provider=ui._stream_status_provider,
                handler=ui._on_stream_action, QtCore=QtCore,
                QtWidgets=QtWidgets,
            ))
            from .companion_page import build_companion_page
            self._companion_page = build_companion_page(
                self, handler=ui._on_companion_action, QtCore=QtCore,
                QtGui=QtGui, QtWidgets=QtWidgets,
                checkin_controller_provider=ui._build_checkin_controller,
                panel_positions=ui._companion_panel_positions,
                on_panel_positions=ui._on_companion_panel_positions,
                agent_menu=self._agent_menu, open_help=self._open_help,
            )
            self._stack.addWidget(self._companion_page)
            from .help_page import build_help_page
            self._help_page = build_help_page(self, QtCore=QtCore, QtWidgets=QtWidgets,
                service=lambda: ui._support_service, deliver=ui.on_support_result,
                open_help=self._open_help, open_settings=lambda _row: self._go_to_page("settings"),
                link_again=self._link_pc, open_url=lambda url: webbrowser.open(url, new=2),
                clipboard=self._support_clipboard,
                busy_changed=self._support_busy_changed)
            self._stack.addWidget(self._help_page)
            from .window_nav import install_window_navigation
            install_window_navigation(self, QtCore=QtCore, QtWidgets=QtWidgets, on_changed=self._save_window_navigation)
            for index in range(self._stack.count()):
                page = self._stack.widget(index)
                page.setProperty("agentPage", page is not self._companion_page)
            self._normal_stack_policy = self._stack.sizePolicy()
            self._companion_page.windowSizeRequested.connect(self._set_window_size)
            self._companion_page.agentPageRequested.connect(self._go_to_page)
            if hasattr(self._companion_page, "set_density"):
                self._companion_page.set_density(ui._window_information_layout)
                self._companion_page.densityChanged.connect(self._information_layout_changed)
            console = self._companion_page.console
            self._companion_window_controls = build_window_controls(console, window=self, QtCore=QtCore, QtWidgets=QtWidgets)
            console.attach_window_controls(self._companion_window_controls)
            self._companion_page.compact_card.minimizeRequested.connect(self.showMinimized)
            self._companion_page.compact_card.closeRequested.connect(self.close)
            from .window_chrome import install_window_interactions
            self._window_interactions = install_window_interactions(
                self, drag_widgets=[self._agent_brandbar, console.brand_widget, self._companion_page.compact_card],
                QtCore=QtCore, QtWidgets=QtWidgets, can_maximize=lambda: not self._compact_window_active(),
            )
            from .race_visuals import create_race_effects
            self._race_effects = create_race_effects(self, QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets)
            QtWidgets.QApplication.instance().aboutToQuit.connect(self._race_effects.shutdown)
            from .overlay_input import install_overlay_input
            self._overlay_input = install_overlay_input(
                self, panels_provider=lambda: [*self._companion_page.overlays.values(),
                    self._companion_page.ghost_page.panel, self._companion_page.session_panel],
                compact_provider=self._compact_window_active, QtCore=QtCore, QtWidgets=QtWidgets,
                scouting_buttons_provider=self._companion_page.scouting_buttons,
            )
            self._companion_page.inputTargetsChanged.connect(self._coalesce_compact_opponent)
            self._companion_page.inputTargetsChanged.connect(self._overlay_input.refresh)
            QtWidgets.QApplication.instance().aboutToQuit.connect(self._overlay_input.shutdown)
            self._companion_page.set_appearance(ui._window_skin, ui._window_animations)
            self._companion_page.appearanceChanged.connect(self._window_appearance_changed)
            self._apply_window_appearance()

        def _build_sidebar(self) -> QtWidgets.QWidget:
            frame = QtWidgets.QFrame()
            frame.setObjectName("agentSidebar")
            frame.setFixedWidth(theme.SIDEBAR_WIDTH)

            layout = QtWidgets.QVBoxLayout(frame)
            layout.setContentsMargins(theme.SPACE_S + 2, theme.SPACE_S + 2, theme.SPACE_S + 2, theme.SPACE_S + 2)
            layout.setSpacing(theme.SPACE_XS)

            # Live status first: what a player wants to know before choosing a page.
            status = QtWidgets.QPushButton()
            status.setObjectName("sidebarStatus")
            status.setSizePolicy(QtWidgets.QSizePolicy.Expanding, QtWidgets.QSizePolicy.Fixed)
            status.setMinimumHeight(theme.SIDEBAR_STATUS_HEIGHT)
            status.setCursor(QtCore.Qt.PointingHandCursor)
            status.setAccessibleName("Agent status. Open dashboard")
            status.setToolTip("Open the dashboard")
            status.clicked.connect(lambda: self._go_to_page("dashboard"))
            status_row = QtWidgets.QHBoxLayout(status)
            status_row.setContentsMargins(theme.SPACE_M, theme.SPACE_S, theme.SPACE_M, theme.SPACE_S)
            status_row.setSpacing(theme.SPACE_S)
            self._sidebar_status_dot = QtWidgets.QLabel("●")
            self._sidebar_status_dot.setStyleSheet("color: " + palette.GREY)
            status_row.addWidget(self._sidebar_status_dot, 0, QtCore.Qt.AlignVCenter)
            self._sidebar_status_text = QtWidgets.QWidget()
            self._sidebar_status_text.setAttribute(QtCore.Qt.WA_TransparentForMouseEvents)
            status_text = QtWidgets.QVBoxLayout(self._sidebar_status_text)
            status_text.setContentsMargins(0, 0, 0, 0)
            status_text.setSpacing(0)
            self._sidebar_status = QtWidgets.QLabel()
            self._sidebar_status.setObjectName("sidebarStatusTitle")
            self._sidebar_status_detail = QtWidgets.QLabel()
            self._sidebar_status_detail.setObjectName("sidebarStatusDetail")
            for label in (self._sidebar_status, self._sidebar_status_detail):
                label.setWordWrap(False)
                label.setMinimumWidth(0)
                label.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Preferred)
                label.setAttribute(QtCore.Qt.WA_TransparentForMouseEvents)
                status_text.addWidget(label)
            self._sidebar_status_dot.setAttribute(QtCore.Qt.WA_TransparentForMouseEvents)
            status_row.addWidget(self._sidebar_status_text, 1)
            self._sidebar_status_row = status_row
            layout.addWidget(status)
            self._sidebar_status_button = status

            # Search, pages and their sub-items; Activity log sits under Help (see window_navigation).
            from .sidebar_nav import build_sidebar_nav
            self._sidebar_nav = build_sidebar_nav(
                frame, QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets, navigation=ui._window_navigation,
                go_to_page=self._go_to_page, open_destination=lambda item: self._open_destination(item),
                open_search=self._open_quick_jump, on_changed=self._save_window_navigation)
            self._sidebar_nav.railChanged.connect(self._apply_sidebar_rail)
            self._nav_group = QtWidgets.QButtonGroup(self)
            self._nav_group.setExclusive(True)
            for page, btn in self._sidebar_nav.page_buttons.items():
                self._nav_group.addButton(btn, self._PAGE_KEYS.index(page))
            self._nav_group.button(0).setChecked(True)
            self._nav_focus_order = self._sidebar_nav.focus_order
            layout.addWidget(self._sidebar_nav, 1)

            rule = QtWidgets.QFrame()
            rule.setObjectName("sidebarRule")
            rule.setFixedHeight(1)
            layout.addWidget(rule)

            quit_btn = QtWidgets.QPushButton("Quit SC2 Tools")
            quit_btn.setObjectName("sidebarLink")
            quit_btn.setCursor(QtCore.Qt.PointingHandCursor)
            quit_btn.clicked.connect(ui._on_quit)
            quit_row = QtWidgets.QHBoxLayout()
            quit_row.setSpacing(theme.SPACE_S)
            quit_row.addWidget(quit_btn)
            quit_row.addStretch(1)
            quit_row.addWidget(help_button(QtWidgets, "Window and tray", lambda: self._open_help("desktop-app-tray")))
            layout.addLayout(quit_row)

            version_lbl = QtWidgets.QLabel(f"v{ui._version}")
            version_lbl.setObjectName("dim")
            footer = QtWidgets.QHBoxLayout()
            footer.setContentsMargins(theme.SPACE_S, 0, 0, 0)
            footer.addWidget(version_lbl)
            footer.addStretch(1)
            self._updates_btn = QtWidgets.QPushButton("Updates")
            self._updates_btn.setObjectName("sidebarLink")
            self._updates_btn.setAccessibleName("Check for updates")
            self._updates_btn.setToolTip("Check for updates")
            self._updates_btn.setFlat(True)
            self._updates_btn.setCursor(QtCore.Qt.PointingHandCursor)
            self._updates_btn.clicked.connect(self._click_check_updates)
            footer.addWidget(self._updates_btn)
            layout.addLayout(footer)
            # The icon rail keeps Updates and Quit within reach as two icon buttons.
            from .sidebar_nav import glyph_icon
            self._rail_footer = QtWidgets.QWidget()
            rail_column = QtWidgets.QVBoxLayout(self._rail_footer)
            rail_column.setContentsMargins(0, 0, 0, 0)
            rail_column.setSpacing(theme.SPACE_XS)
            self._rail_actions = {}
            for name, label, initial, action in (("updates", "Check for updates", "U", self._click_check_updates),
                                                 ("quit", "Quit SC2 Tools", "Q", ui._on_quit)):
                rail_action = QtWidgets.QToolButton()
                rail_action.setObjectName("navRailAction")
                rail_action.setCursor(QtCore.Qt.PointingHandCursor)
                rail_action.setAccessibleName(label)
                rail_action.setToolTip(label)
                icon = glyph_icon(name, QtCore=QtCore, QtGui=QtGui)
                if icon is not None:
                    rail_action.setIcon(icon)
                    rail_action.setIconSize(QtCore.QSize(18, 18))
                else:
                    rail_action.setText(initial)
                rail_action.clicked.connect(lambda _checked=False, run=action: run())
                rail_column.addWidget(rail_action, 0, QtCore.Qt.AlignHCenter)
                self._rail_actions[name] = rail_action
            layout.addWidget(self._rail_footer)
            self._sidebar_frame = frame
            self._sidebar_footer = [quit_btn, quit_row.itemAt(2).widget(), version_lbl, self._updates_btn]
            self._apply_sidebar_rail(ui._window_navigation["rail"])

            return frame

        def _apply_sidebar_rail(self, rail):
            """Icon rail: a narrow sidebar that keeps the status dot, search and page icons."""
            self._sidebar_frame.setFixedWidth(theme.SIDEBAR_RAIL_WIDTH if rail else theme.SIDEBAR_WIDTH)
            self._sidebar_status_text.setVisible(not rail)
            margin = 0 if rail else theme.SPACE_M
            self._sidebar_status_row.setContentsMargins(margin, theme.SPACE_S, margin, theme.SPACE_S)
            self._sidebar_status_row.setAlignment(self._sidebar_status_dot, QtCore.Qt.AlignCenter if rail else QtCore.Qt.AlignVCenter)
            for widget in self._sidebar_footer:
                widget.setVisible(not rail)
            self._rail_footer.setVisible(rail)

        def _open_quick_jump(self):
            self._quick_jump.open()

        def _save_window_navigation(self):
            if not ui._on_window_navigation:
                return
            try:
                ui._on_window_navigation(ui._window_navigation)
            except Exception:
                log.exception("gui_window_navigation_save_failed")

        # ---- Dashboard tab ----

        def _build_dashboard(self) -> QtWidgets.QWidget:
            page = QtWidgets.QWidget()
            v = QtWidgets.QVBoxLayout(page)
            v.setContentsMargins(theme.PAGE_MARGIN_X, theme.PAGE_MARGIN_Y, theme.PAGE_MARGIN_X, theme.PAGE_MARGIN_Y)
            v.setSpacing(theme.SPACE_L)

            header = QtWidgets.QVBoxLayout()
            header.setSpacing(theme.SPACE_2XS)
            title = QtWidgets.QLabel("Dashboard")
            title.setObjectName("h1")
            header.addWidget(title)
            header.addWidget(page_description("Sync status, recent uploads and quick actions", QtWidgets))
            v.addLayout(header)
            from .window_nav import build_dashboard_shortcuts
            self._dashboard_shortcuts = build_dashboard_shortcuts(self, QtCore=QtCore, QtWidgets=QtWidgets)
            v.addWidget(self._dashboard_shortcuts)

            # Notices come first and only take room while they apply.
            from .service_notice import build_service_notice
            self._site_notice_card = build_service_notice(self, QtCore=QtCore, QtWidgets=QtWidgets,
                dashboard_url=ui._dashboard_url, open_browser=lambda url: webbrowser.open(url,new=2))
            v.addWidget(self._site_notice_card)
            from .update_card import build_update_card
            self._update_card = build_update_card(self, QtCore=QtCore, QtWidgets=QtWidgets,
                install=lambda: self._run_update_action(ui._on_install_update),
                later=lambda: self._run_update_action(ui._on_update_later),
                download=lambda: webbrowser.open(site_url(ui._dashboard_url,"/download"),new=2),
                help_button=help_button(QtWidgets,"Updates",lambda:self._open_help("desktop-app-updates")))
            v.addWidget(self._update_card)
            # The status card owns offline/busy recovery; the kind picks its help anchor.
            self._connection_kind = "online"
            v.addWidget(self._build_replay_archive_card())
            v.addWidget(build_resync_panel(self, QtCore=QtCore, QtWidgets=QtWidgets))
            v.addWidget(self._build_pairing_card())
            # The hero: status, the main actions of the page, then the checklist behind them.
            v.addWidget(self._build_status_card())
            self._stats_row = self._build_stats_row()
            v.addWidget(self._stats_row)
            from .game_dashboard import build_game_dashboard
            self._game_dashboard = build_game_dashboard(self, QtCore=QtCore, QtWidgets=QtWidgets,
                open_game=self._open_recent_game, pause=self._click_pause,
                current_season=self._import_current_season,
                open_website=self._open_checkin_queue, open_help=self._open_help)
            self._game_dashboard.right_column.insertWidget(0, self._build_folders_card())
            v.addWidget(self._game_dashboard)
            v.addStretch(1)
            scroll = QtWidgets.QScrollArea()
            scroll.setWidgetResizable(True)
            scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            scroll.setWidget(page)
            self._dashboard_reflow = self._install_dashboard_reflow(scroll)
            return scroll

        def _install_dashboard_reflow(self, scroll):
            """Two columns on a wide page, one on a narrow one; the hero actions drop below the headline."""
            window = self

            class Reflow(QtCore.QObject):
                def __init__(self):
                    super().__init__(scroll)
                    self.viewport = scroll.viewport()
                    self.viewport.installEventFilter(self)

                def apply(self):
                    width = self.viewport.width()
                    window._game_dashboard.set_wide(width >= theme.DASHBOARD_TWO_COLUMN_WIDTH)
                    window._health_view.set_stacked(width < theme.DASHBOARD_STACKED_HERO_WIDTH)

                def eventFilter(self, watched, event):
                    if watched is self.viewport and event.type() in (QtCore.QEvent.Resize, QtCore.QEvent.Show):
                        self.apply()
                    return False

            reflow = Reflow()
            reflow.apply()
            return reflow

        def _build_folders_card(self) -> QtWidgets.QFrame:
            card = QtWidgets.QFrame()
            card.setObjectName("card")
            column = QtWidgets.QVBoxLayout(card)
            column.setContentsMargins(theme.CARD_PADDING_X, theme.CARD_PADDING_Y, theme.CARD_PADDING_X, theme.CARD_PADDING_Y)
            column.setSpacing(theme.SPACE_S)
            heading = QtWidgets.QLabel("Replay folders")
            heading.setObjectName("h2")
            column.addWidget(heading)
            about = QtWidgets.QLabel("The agent watches these folders for new replays. Add one per region or account you play on.")
            about.setObjectName("muted")
            about.setWordWrap(True)
            column.addWidget(about)
            from .qt_helpers import build_flow_layout
            actions = build_flow_layout(QtCore=QtCore, QtWidgets=QtWidgets)
            choose_btn = QtWidgets.QPushButton("Add replay folder…")
            self._choose_btn = choose_btn
            choose_btn.setSizePolicy(QtWidgets.QSizePolicy.Maximum, QtWidgets.QSizePolicy.Fixed)
            choose_btn.setToolTip(
                "Add another StarCraft II Replays folder to the watch "
                "list. Each region/account has its own folder, so add "
                "one entry per region you play on.",
            )
            choose_btn.clicked.connect(self._click_choose_folder)
            actions.addWidget(choose_btn)
            manage = QtWidgets.QPushButton("Manage in Settings")
            manage.setToolTip("See, rename or remove the watched folders in Settings.")
            manage.clicked.connect(lambda: self._go_to_page("settings"))
            actions.addWidget(manage)
            column.addLayout(actions)
            return card

        def _build_replay_archive_card(self) -> QtWidgets.QFrame:
            card = QtWidgets.QFrame()
            card.setObjectName("cardArchive")
            card.hide()
            self._replay_archive_card = card

            from .qt_helpers import build_flow_layout
            row = build_flow_layout(card, QtCore=QtCore, QtWidgets=QtWidgets, spacing=18)
            row.setContentsMargins(20, 16, 20, 16)
            copy_body = QtWidgets.QWidget()
            copy = QtWidgets.QVBoxLayout(copy_body)
            copy.setContentsMargins(0, 0, 0, 0)
            copy.setSpacing(4)
            heading = QtWidgets.QLabel("Enable original replay downloads")
            heading.setObjectName("h2")
            heading.setWordWrap(True)
            copy.addWidget(heading)
            self._replay_archive_text = QtWidgets.QLabel("")
            self._replay_archive_text.setObjectName("muted")
            self._replay_archive_text.setWordWrap(True)
            copy.addWidget(self._replay_archive_text)
            row.addWidget(copy_body)

            self._replay_archive_button = QtWidgets.QPushButton(
                "Re-sync replay library",
            )
            self._replay_archive_button.setObjectName("primary")
            self._replay_archive_button.setSizePolicy(
                QtWidgets.QSizePolicy.Maximum,
                QtWidgets.QSizePolicy.Fixed,
            )
            self._replay_archive_button.clicked.connect(
                self._click_archive_resync,
            )
            row.addWidget(self._replay_archive_button)
            return card

        def _build_status_card(self) -> QtWidgets.QFrame:
            card = QtWidgets.QFrame()
            card.setObjectName("cardElevated")

            column = QtWidgets.QVBoxLayout(card)
            column.setContentsMargins(theme.CARD_PADDING_X, theme.CARD_PADDING_Y, theme.CARD_PADDING_X, theme.CARD_PADDING_Y)
            column.setSpacing(theme.SPACE_S)

            # The newest health snapshot is the card's only source of status.
            from .health_card import build_health_view
            self._health_view = build_health_view(
                card, QtCore=QtCore, QtWidgets=QtWidgets,
                status_help=help_button(QtWidgets, "Status lights", lambda: self._open_help("desktop-app-status")),
                run_action=self._run_health_action, open_row_help=self._open_row_help,
                row_tooltip=self._health_row_tooltip,
                header_actions=self._build_action_row(),
            )
            column.addWidget(self._health_view)

            self._update_badge = QtWidgets.QLabel("")
            self._update_badge.setObjectName("badgeWarn")
            self._update_badge.hide()
            column.addWidget(self._update_badge, 0, QtCore.Qt.AlignLeft)

            # Update-flow notice line — populated by the runner's
            # update handler ("installing now…", "auto-update off",
            # "run installer manually") and by the Check-for-updates
            # round-trip result. Hidden while empty so the card stays
            # two rows tall in the common case.
            self._update_notice = QtWidgets.QLabel("")
            self._update_notice.setObjectName("muted")
            self._update_notice.setWordWrap(True)
            self._update_notice.hide()
            column.addWidget(self._update_notice)
            self._replay_capture_notice = QtWidgets.QLabel(
                "Automatic replay capture is on. New replays "
                "are recorded with StarCraft II before upload. This can use "
                "substantial CPU. Turn it off in Settings to stop automatic capture."
            )
            self._replay_capture_notice.setObjectName("muted")
            self._replay_capture_notice.setWordWrap(True)
            self._replay_capture_notice.hide()
            column.addWidget(self._replay_capture_notice)
            self._notice_timer = QtCore.QTimer(self)
            self._notice_timer.setSingleShot(True)
            self._notice_timer.timeout.connect(self._clear_update_notice)

            self._status_card = card
            from .qt_helpers import build_flow_layout
            actions = build_flow_layout(QtCore=QtCore, QtWidgets=QtWidgets)
            # Shown for errors, next to a boot failure's Restart agent.
            self._status_copy = QtWidgets.QPushButton("Copy support info")
            self._status_copy.clicked.connect(self._copy_status_details)
            self._status_copy.hide()
            actions.addWidget(self._status_copy)
            column.addLayout(actions)
            self._transient_notice = QtWidgets.QLabel()
            self._transient_notice.setTextFormat(QtCore.Qt.PlainText)
            self._transient_notice.setWordWrap(True)
            self._transient_notice.hide()
            column.addWidget(self._transient_notice)
            self._release_notes = ""
            self._whats_new_btn = QtWidgets.QPushButton("What's new")
            self._whats_new_btn.clicked.connect(self._show_release_notes)
            self._whats_new_btn.hide()
            actions.addWidget(self._whats_new_btn)
            self._transient_timer = QtCore.QTimer(self)
            self._transient_timer.setSingleShot(True)
            self._transient_timer.timeout.connect(self._transient_notice.hide)
            self._folder_undo_dash = QtWidgets.QPushButton("Undo folder change")
            self._folder_undo_dash.clicked.connect(self._undo_folder_change)
            self._folder_undo_dash.hide()
            column.addWidget(self._folder_undo_dash, 0, QtCore.Qt.AlignLeft)
            return card

        def _set_update_notice(self, message: str, *, sticky: bool) -> None:
            self._notice_timer.stop()
            if not message:
                self._clear_update_notice()
                return
            self._update_notice.setText(message)
            self._update_notice.show()
            if not sticky:
                self._notice_timer.start(8000)

        def _clear_update_notice(self) -> None:
            self._update_notice.clear()
            self._update_notice.hide()

        def _build_pairing_card(self) -> QtWidgets.QFrame:
            from .pairing_card import build_pairing_card
            self._pairing_card = build_pairing_card(
                self, QtCore=QtCore, QtWidgets=QtWidgets,
                open_browser=lambda url: webbrowser.open(url, new=2),
                copy_text=lambda code: QtWidgets.QApplication.clipboard().setText(code),
                dashboard_url=ui._dashboard_url, retry_now=ui._on_pairing_retry,
                new_code=ui._on_pairing_refresh, link_again=ui._on_link_again,
                open_log=lambda: self.show_log("errors"),
                open_help=lambda: self._open_help("pairing-troubleshooting"),
            )
            self._pairing_code_label = self._pairing_card.code_label
            self._copy_btn = self._pairing_card.copy
            return self._pairing_card

        def _on_connection_state(self, kind, since, next_retry_at, waiting_count):
            self._connection_kind = kind
            self._request_stats_refresh()

        def _build_stats_row(self) -> QtWidgets.QWidget:
            row = QtWidgets.QFrame()
            h = QtWidgets.QGridLayout(row)
            h.setContentsMargins(0, 0, 0, 0)
            h.setSpacing(14)
            self._stats_layout = h

            self._stat_synced = self._make_stat_card("Synced", "0")
            self._stat_queued = self._make_stat_card("Waiting", "0")
            self._stat_last = self._make_stat_card("Last upload", "—")
            self._stat_failed = self._make_stat_card("Failed (24 h)", "0")
            failures = QtWidgets.QPushButton("View problems")
            failures.setObjectName("statAction")
            failures.setFlat(True)
            failures.clicked.connect(self._show_recent_problems)
            # Below the stretch, so every card's number and caption share one line.
            self._stat_failed["frame"].layout().addWidget(failures)

            self._stat_cards = (self._stat_synced, self._stat_queued, self._stat_last, self._stat_failed)
            for column, card in enumerate(self._stat_cards):
                h.addWidget(card["frame"], 0, column)
                h.setColumnStretch(column, 1)

            return row

        def _make_stat_card(self, label: str, value: str) -> dict:
            card = QtWidgets.QFrame()
            card.setObjectName("card")
            v = QtWidgets.QVBoxLayout(card)
            v.setContentsMargins(18, 14, 18, 14)
            v.setSpacing(2)

            value_lbl = QtWidgets.QLabel(value)
            value_lbl.setObjectName("stat")
            v.addWidget(value_lbl)

            label_lbl = QtWidgets.QLabel(label)
            label_lbl.setObjectName("muted")
            label_lbl.setWordWrap(True)
            v.addWidget(label_lbl)
            v.addStretch(1)

            return {"frame": card, "value": value_lbl, "label": label_lbl}

        def _build_action_row(self) -> QtWidgets.QWidget:
            # Pause beside the one primary action, in the status hero. Add replay folder lives in
            # the Replay folders card; Re-sync is placed in Settings Maintenance.
            outer = QtWidgets.QWidget()
            row = QtWidgets.QHBoxLayout(outer)
            row.setContentsMargins(0, 0, 0, 0)
            row.setSpacing(theme.SPACE_S)

            self._pause_btn = QtWidgets.QPushButton(
                "Resume syncing" if self._paused else "Pause syncing",
            )
            self._pause_btn.setSizePolicy(
                QtWidgets.QSizePolicy.Maximum, QtWidgets.QSizePolicy.Fixed,
            )
            self._pause_btn.setToolTip(
                "Pause keeps the watcher running but stops uploads; "
                "resume drains the queue.",
            )
            self._pause_btn.clicked.connect(self._click_pause)
            row.addWidget(self._pause_btn)

            resync_btn = QtWidgets.QPushButton("Re-sync")
            self._resync_btn = resync_btn
            resync_btn.setSizePolicy(
                QtWidgets.QSizePolicy.Maximum, QtWidgets.QSizePolicy.Fixed,
            )
            resync_btn.setToolTip(
                "Check for missing games, outdated analysis and missing backups. "
                "Current games normally skip analysis.",
            )
            resync_btn.clicked.connect(self._click_resync)

            dash_btn = QtWidgets.QPushButton("Open dashboard")
            dash_btn.setObjectName("primary")
            dash_btn.setSizePolicy(
                QtWidgets.QSizePolicy.Maximum, QtWidgets.QSizePolicy.Fixed,
            )
            dash_btn.clicked.connect(self._open_dashboard)
            row.addWidget(dash_btn)

            return outer

        def _build_recent_tab(self) -> QtWidgets.QWidget:
            from .recent_games import build_recent_games, build_replay_tabs
            self._recent_widget = build_recent_games(self, QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets,
                open_game=self._open_recent_game, reveal=self._show_recent_file,
                retry=self._retry_recent, open_help=self._open_help, watch_later_library=ui._pro_replays)
            self._recent_table, self._recent_empty = self._recent_widget.table, self._recent_widget.empty
            page = build_replay_tabs(self, self._recent_widget, QtCore=QtCore, QtWidgets=QtWidgets,
                librarian=ui._replay_librarian, library=ui._pro_replays,
                folders=lambda: ui._replay_folders, open_help=self._open_help)
            self._page_tabs = {"recent": page if isinstance(page, QtWidgets.QTabWidget) else None}
            return page

        def _build_logs_tab(self) -> QtWidgets.QWidget:
            from .activity_log import build_activity_log
            self._activity_log = build_activity_log(
                self, log_file=ui._log_file, QtCore=QtCore, QtGui=QtGui,
                QtWidgets=QtWidgets, open_folder=self._open_log_folder,
                open_help=lambda: self._open_help("desktop-app-activity-log"),
                copy_support=ui.copy_support_info,
                palette={"error": _DANGER, "warning": _WARNING,
                         "muted": _TEXT_MUTED, "text": _TEXT, "accent": _ACCENT},
            )
            self._log_view = self._activity_log.view
            self._log_filter_combo = self._activity_log.filter_combo
            return self._activity_log

        def _focus_log_search(self):
            self._go_to_page("log")
            self._activity_log.search.setFocus()
            self._activity_log.search.selectAll()

        def show_log(self, filter="errors", jump_to_last=True):
            self._go_to_page("log")
            combo = self._activity_log.filter_combo
            index = combo.findData(filter)
            combo.setCurrentIndex(max(0, index))
            self._tail_log_now()
            if jump_to_last:
                self._activity_log.jump_to_latest()

        # ---- Settings tab ----

        def _build_settings_tab(self) -> QtWidgets.QWidget:
            return build_settings_page(
                self, QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets,
                initial_settings=ui._initial_settings,
                checkin_controller=ui._build_checkin_controller,
                checkin_available=ui._build_checkin_available,
                open_folder=_open_path_in_explorer,
            )

        def _on_upload_conc_clicked(self, btn: QtWidgets.QAbstractButton) -> None:
            if not btn.isChecked():
                # Defensive: an exclusive group never reports
                # the unchecked button via buttonClicked, but
                # this guard makes the contract explicit.
                return
            n = self._upload_conc_group.id(btn)
            if n == self._upload_conc_last_saved:
                return
            payload = SettingsPayload(upload_concurrency=n, show_summary=False)
            try:
                ui._on_save_settings(payload)
            except Exception:  # noqa: BLE001
                log.warning("upload_concurrency_save_failed")
                saved_button = self._upload_conc_group.button(self._upload_conc_last_saved)
                if saved_button:
                    saved_button.setChecked(True)
                self._upload_concurrency_feedback.setText("Couldn't save upload concurrency. Try again.")
            else:
                self._upload_conc_last_saved = n
                self._upload_concurrency_feedback.setText(f"Applied instantly · {n} concurrent upload" + ("s" if n != 1 else ""))

        def _populate_obs_settings(self, initial) -> None:
            """Seed the OBS card from saved state.

            Scene dropdowns start with only the saved values in them —
            we have not talked to OBS yet at this point, and blocking
            boot on a connect to a program that may not be running
            would be a bad trade. "Test connection" fills in the real
            list.
            """
            self._obs_sources = {"webcam": [], "game": []}
            self._obs_manual_update_scenes = []
            self._obs_needs_manual_update = False
            self._obs_enable_check.setChecked(
                bool(initial.obs_scene_switch_enabled),
            )
            if initial.obs_host:
                self._obs_host_input.setText(str(initial.obs_host))
            if initial.obs_port:
                self._obs_port_input.setValue(int(initial.obs_port))
            # Saved credentials stay in the private runtime, never in a widget.
            self._obs_password_input.clear()
            self._obs_password_operation = "keep"
            self._obs_edit_revision = None
            self._obs_form_serial = 0
            self._obs_job = None
            self._refresh_obs_credential_status()
            if initial.obs_switch_debounce_sec is not None:
                self._obs_debounce_spin.setValue(
                    float(initial.obs_switch_debounce_sec),
                )
            self._obs_website_add_check.setChecked(getattr(initial, "obs_website_add_enabled", False) is True)
            self._obs_replay_check.setChecked(
                bool(initial.obs_switch_on_replays),
            )
            saved = dict(initial.obs_scene_map or {})
            if not any(saved.values()):
                # Nothing configured yet (fresh install, or a map of
                # six blanks from an earlier Save). The switcher runs
                # the default map in that case, so show the defaults —
                # a panel full of "don't switch" here both lied about
                # what would happen and, once saved, made it true by
                # persisting the blanks over the defaults.
                saved = dict(_OBS_DEFAULT_SCENE_MAP)
            for phase, combo in self._obs_scene_combos.items():
                name = saved.get(phase) or ""
                if not name:
                    combo.setCurrentIndex(0)
                    continue
                idx = combo.findData(name)
                if idx < 0:
                    combo.addItem(name, name)
                    idx = combo.count() - 1
                combo.setCurrentIndex(idx)

        # ---- OBS scene switching ----

        #: Phase ids the switcher understands, paired with the wording
        #: a streamer actually thinks in. Order is the order a match
        #: goes through, so the panel reads top-to-bottom like a game.
        OBS_PHASE_ROWS = (
            ("menu", "In the menu / queueing"),
            ("match_loading", "Match loading"),
            ("match_started", "Match started"),
            ("match_in_progress", "Match in progress"),
            ("match_ended", "Match ended (score screen)"),
            ("idle", "StarCraft II closed"),
        )

        #: Placeholder for "leave the scene alone for this phase".
        OBS_NO_SWITCH = "— don't switch —"

        def _build_obs_card(self) -> "QtWidgets.QWidget":
            """Settings card for automatic OBS scene switching.

            Scene names come from a dropdown populated by a real
            ``GetSceneList`` rather than a free-text field: a typo'd
            scene name is the single most predictable way for this
            feature to silently do nothing.
            """
            card = QtWidgets.QFrame()
            card.setObjectName("card")
            self._obs_card = card
            outer = QtWidgets.QVBoxLayout(card)
            outer.setContentsMargins(20, 18, 20, 18)
            outer.setSpacing(12)

            heading = QtWidgets.QLabel("OBS scene switching")
            heading.setObjectName("h2")
            heading_row = QtWidgets.QHBoxLayout()
            heading_row.addWidget(heading)
            heading_row.addWidget(help_button(QtWidgets, "OBS scene switching", lambda: self._open_help("obs-auto-scene-switching")))
            heading_row.addStretch(1)
            outer.addLayout(heading_row)

            blurb = QtWidgets.QLabel(
                "Switch OBS scenes automatically when a game starts and "
                "ends. Automatic switching only changes which scene is live. "
                "Scene contents change only when you explicitly build, update, "
                "or replace the two SC2 Tools scenes."
            )
            blurb.setObjectName("muted")
            blurb.setWordWrap(True)
            outer.addWidget(blurb)

            self._obs_enable_check = QtWidgets.QCheckBox(
                "Switch scenes automatically while I play",
            )
            self._obs_enable_check.setToolTip(
                "Requires obs-websocket, which ships with OBS 28 and "
                "later: OBS → Tools → WebSocket Server Settings → "
                "Enable WebSocket server.",
            )
            self._obs_enable_check.setAccessibleDescription(APPLIES_INSTANTLY)
            outer.addWidget(self._obs_enable_check)
            self._obs_toggle_feedback = self._instant_feedback()
            outer.addWidget(self._obs_toggle_feedback)

            conn = QtWidgets.QFormLayout()
            conn.setRowWrapPolicy(QtWidgets.QFormLayout.WrapLongRows)
            conn.setHorizontalSpacing(20)
            conn.setVerticalSpacing(10)
            conn.setLabelAlignment(
                QtCore.Qt.AlignRight | QtCore.Qt.AlignVCenter,
            )

            self._obs_host_input = QtWidgets.QLineEdit()
            self._obs_host_input.setPlaceholderText("127.0.0.1")
            self._obs_host_input.setToolTip(
                "Leave as 127.0.0.1 when OBS runs on this PC. For a "
                "two-PC setup, enter the stream PC's LAN address and "
                "allow the port through its firewall.",
            )
            conn.addRow("OBS host", self._obs_host_input)

            port_block = QtWidgets.QWidget()
            port_v = QtWidgets.QVBoxLayout(port_block)
            port_v.setContentsMargins(0, 0, 0, 0)
            port_v.setSpacing(6)
            self._obs_port_input = ObsPortSpinBox()
            self._obs_port_input.setRange(1, 65535)
            self._obs_port_input.setValue(4455)
            self._obs_port_input.setToolTip(
                "obs-websocket v5 listens on 4455 by default. The old "
                "v4 plugin's 4444 is not supported.",
            )
            port_v.addWidget(self._obs_port_input)
            port_help = QtWidgets.QLabel(
                "Default: 4455. Match OBS → Tools → WebSocket Server Settings."
            )
            port_help.setObjectName("muted")
            port_help.setWordWrap(True)
            port_v.addWidget(port_help)
            conn.addRow("Port", port_block)

            self._obs_password_input = QtWidgets.QLineEdit()
            self._obs_password_input.setEchoMode(QtWidgets.QLineEdit.Password)
            self._obs_password_input.setPlaceholderText(
                "from OBS → Tools → WebSocket Server Settings",
            )
            conn.addRow("Password", self._obs_password_input)
            self._obs_password_input.textEdited.connect(self._on_obs_password_edited)
            self._obs_clear_password = QtWidgets.QCheckBox("Remove saved password")
            self._obs_clear_password.toggled.connect(self._on_obs_clear_password)
            conn.addRow("", self._obs_clear_password)
            self._obs_credential_status = QtWidgets.QLabel("")
            self._obs_credential_status.setWordWrap(True)
            self._obs_credential_status.setObjectName("muted")
            conn.addRow("Saved password", self._obs_credential_status)
            self._obs_host_input.textEdited.connect(self._obs_connection_edited)
            self._obs_port_input.valueChanged.connect(self._obs_connection_edited)
            outer.addLayout(conn)

            btns = QtWidgets.QHBoxLayout()
            btns.setSpacing(6)
            self._obs_test_btn = QtWidgets.QPushButton("Test connection")
            self._obs_test_btn.clicked.connect(self._click_obs_test)
            btns.addWidget(self._obs_test_btn)
            self._obs_build_btn = QtWidgets.QPushButton("Build my scenes…")
            self._obs_build_btn.setToolTip(
                "Create a Between Games scene (big camera, chat column, "
                "small game inset, SC2 backdrop) and an In Game scene "
                "from the sources you already have. Both get a topmost "
                "Stream Dock cover so Starting Soon and BRB override "
                "automatic switches. Existing generated scenes can be "
                "updated without resetting their layout or added sources.",
            )
            self._obs_build_btn.setEnabled(False)
            self._obs_build_btn.clicked.connect(self._click_obs_build)
            btns.addWidget(self._obs_build_btn)
            btns.addStretch(1)
            self._obs_status = QtWidgets.QLabel("")
            self._obs_status.setObjectName("muted")
            self._obs_status.setWordWrap(True)
            btns.addWidget(self._obs_status)
            outer.addLayout(btns)

            self._obs_website_add_check = QtWidgets.QCheckBox("Allow website requests to add an OBS source")
            self._obs_website_add_check.setToolTip("Off by default. Only this paired account can request a source. Every request still needs your local confirmation.")
            outer.addWidget(self._obs_website_add_check)
            website_note = QtWidgets.QLabel("Off by default. Every request asks for confirmation here before adding a source to the current program scene.")
            website_note.setWordWrap(True)
            website_note.setObjectName("muted")
            outer.addWidget(website_note)

            scenes_form = QtWidgets.QFormLayout()
            scenes_form.setRowWrapPolicy(QtWidgets.QFormLayout.WrapLongRows)
            scenes_form.setHorizontalSpacing(20)
            scenes_form.setVerticalSpacing(8)
            scenes_form.setLabelAlignment(
                QtCore.Qt.AlignRight | QtCore.Qt.AlignVCenter,
            )
            self._obs_scene_combos = {}
            for phase, label in self.OBS_PHASE_ROWS:
                combo = QtWidgets.QComboBox()
                combo.setEditable(False)
                combo.addItem(self.OBS_NO_SWITCH, "")
                self._obs_scene_combos[phase] = combo
                scenes_form.addRow(label, combo)
            outer.addLayout(scenes_form)

            hint = QtWidgets.QLabel(
                "Every row is optional. Leaving one on "
                f"\u201c{self.OBS_NO_SWITCH}\u201d means the scene stays "
                "put for that phase — set just two if that's all you want. "
                "\u201cMatch ended\u201d deliberately holds the gameplay "
                "scene so viewers see the score screen."
            )
            hint.setObjectName("muted")
            hint.setWordWrap(True)
            outer.addWidget(hint)

            self._obs_replay_check = QtWidgets.QCheckBox(
                "Also switch when I watch a replay",
            )
            self._obs_replay_check.setToolTip(
                "Off by default. Replay playback reports the same "
                "phases a real match does, so leaving this off keeps "
                "reviewing games from flipping your scenes.",
            )
            outer.addWidget(self._obs_replay_check)

            delay_row = QtWidgets.QHBoxLayout()
            delay_row.setSpacing(8)
            delay_label = QtWidgets.QLabel("Wait before leaving a match")
            delay_row.addWidget(delay_label)
            self._obs_debounce_spin = QtWidgets.QDoubleSpinBox()
            self._obs_debounce_spin.setRange(0.0, 30.0)
            self._obs_debounce_spin.setSingleStep(0.5)
            self._obs_debounce_spin.setSuffix(" s")
            self._obs_debounce_spin.setValue(3.0)
            self._obs_debounce_spin.setToolTip(
                "How long the agent waits before switching away from "
                "the gameplay scene. Stops a dropped poll or an "
                "alt-tab from yanking your layout mid-game. Entering a "
                "match is never delayed.",
            )
            delay_row.addWidget(self._obs_debounce_spin)
            delay_row.addStretch(1)
            outer.addLayout(delay_row)
            outer.addWidget(settings_timing(
                QtWidgets, SAVED_WITH_SAVE,
                self._obs_host_input, self._obs_port_input, self._obs_password_input, self._obs_clear_password,
                self._obs_website_add_check, *self._obs_scene_combos.values(),
                self._obs_replay_check, self._obs_debounce_spin,
            ))

            return card

        def _obs_conn_fields(self) -> tuple:
            return (
                self._obs_host_input.text().strip() or "127.0.0.1",
                int(self._obs_port_input.value()),
                self._obs_password_input.text(),
            )

        def _refresh_obs_credential_status(self):
            _revision, status, override = ui._obs_credential_metadata()
            text = {"available": "Saved securely for this Windows user.",
                "cleared": "No saved password.", "missing": "No saved password.",
                "unreadable": "Saved password is unavailable. Re-enter it or explicitly remove it.",
                "legacy": "Secure storage is unavailable. Restart the app.",
                "retired": "Saved password is unavailable."}.get(status, "Saved password is unavailable.")
            if override:
                text += " An environment password overrides the saved value for this run."
            self._obs_credential_status.setText(text)

        def _obs_connection_edited(self, *_args):
            self._obs_form_serial = getattr(self, "_obs_form_serial", 0) + 1
            self._obs_build_btn.setEnabled(False)

        def _on_obs_password_edited(self, _text):
            self._obs_edit_revision = ui._obs_credential_metadata()[0]
            self._obs_password_operation = "set" if self._obs_password_input.text() else "clear"
            self._obs_clear_password.blockSignals(True)
            self._obs_clear_password.setChecked(self._obs_password_operation == "clear")
            self._obs_clear_password.blockSignals(False)
            self._obs_connection_edited()

        def _on_obs_clear_password(self, checked):
            self._obs_edit_revision = ui._obs_credential_metadata()[0]
            self._obs_password_operation = "clear" if checked else "keep"
            self._obs_password_input.clear()
            self._obs_connection_edited()

        def _obs_candidate(self):
            operation = self._obs_password_operation
            revision = self._obs_edit_revision if operation != "keep" else ui._obs_credential_metadata()[0]
            return operation, revision, self._obs_password_input.text() if operation == "set" else None

        def _obs_form_current(self, revision, serial, epoch=None):
            return (revision is not None and ui._obs_credential_metadata()[0] == revision
                and self._obs_form_serial == serial and (epoch is None or ui._epoch_current(epoch)))

        def _run_obs_job(self, kind: str, fn, *, revision=None, serial=None, epoch=None) -> None:
            """Run a blocking OBS round-trip off the GUI thread.

            A connect attempt can sit for several seconds; doing it
            inline would freeze the window and look like a crash.
            """
            if self._obs_job is not None:
                return  # Cancellation/edits never admit a second live worker.
            nonce = object()
            revision = ui._obs_credential_metadata()[0] if revision is None else revision
            serial = self._obs_form_serial if serial is None else serial
            self._obs_job = (nonce, revision, serial, epoch)
            self._obs_test_btn.setEnabled(False)
            self._obs_build_btn.setEnabled(False)
            started = threading.Event()

            def _worker() -> None:
                started.set()
                try:
                    result = dict(fn() or {})
                except Exception:  # noqa: BLE001
                    result = {"ok": False, "message": "The OBS operation could not finish. Check its connection settings and try again."}
                result["kind"] = kind
                result["_job_nonce"] = nonce
                signals.obsProbeDone.emit(result)

            try:
                worker = threading.Thread(target=_worker, name=f"sc2tools-obs-{kind}", daemon=True)
                worker.start()
            except Exception:
                if not started.is_set() and ("worker" not in locals() or worker.ident is None):
                    if self._obs_job is not None and self._obs_job[0] is nonce:
                        self._obs_job = None
                        self._obs_test_btn.setEnabled(True)
                        self._obs_status.setText("The OBS operation could not start. Try again.")
                # An entered worker retains the reservation until queued settlement.

        def _click_obs_test(self) -> None:
            if self._obs_job is not None:
                return
            if ui._on_obs_probe is None and ui._on_obs_probe_candidate is None:
                self._obs_status.setText(
                    "OBS support unavailable in this build.",
                )
                return
            host, port, password = self._obs_conn_fields()
            operation, revision, password = self._obs_candidate()
            serial = self._obs_form_serial
            if not self._obs_form_current(revision, serial):
                self._obs_status.setText("Saved credentials changed. Re-enter the password and try again.")
                return
            self._obs_status.setText("Connecting…")
            callback = (lambda: ui._on_obs_probe_candidate(host, port, password, operation, revision)) if ui._on_obs_probe_candidate else (lambda: ui._on_obs_probe(host, port, password or ""))
            self._run_obs_job(
                "probe", callback, revision=revision, serial=serial,
            )

        def _click_obs_build(self) -> None:
            if ui._on_obs_build is None or self._obs_job is not None:
                return
            webcam = self._obs_sources.get("webcam", [])
            game = self._obs_sources.get("game", [])
            host, port, password = self._obs_conn_fields()
            operation, revision, password = self._obs_candidate()
            serial, epoch = self._obs_form_serial, self._visible_auth_epoch
            if not self._obs_form_current(revision, serial, epoch) or (ui._auth_epoch_guard is not None and epoch is None):
                return

            confirm = _ObsBuildDialog(
                parent=self,
                QtWidgets=QtWidgets,
                webcams=webcam,
                games=game,
                update_existing=self._obs_needs_manual_update,
            )
            if not confirm.exec():
                return
            if not self._obs_form_current(revision, serial, epoch):
                self._obs_status.setText("Settings changed while the dialog was open. Test the connection again.")
                return
            request = {
                "host": host,
                "port": port,
                "password": password,
                "password_intent": operation,
                "credential_revision": revision,
                "owner_epoch": epoch,
                "webcam_source": confirm.webcam(),
                "game_source": confirm.game(),
                "rebuild": confirm.rebuild(),
                "during_game_widgets": confirm.during_game_widgets(),
                "show_overlay_credit": confirm.show_overlay_credit(),
                # Carry the exact names shown by Test connection so the
                # backend never infers permission to edit an existing scene.
                "update_existing_scenes": list(
                    self._obs_manual_update_scenes
                ),
            }
            self._obs_status.setText(
                "Updating scenes…"
                if self._obs_needs_manual_update
                else "Building scenes…"
            )
            self._run_obs_job("build", lambda: ui._on_obs_build(request), revision=revision, serial=serial, epoch=epoch)

        def _on_obs_probe_done(self, result: dict) -> None:
            nonce = result.get("_job_nonce")
            if nonce is not None:
                job = self._obs_job
                if job is None or job[0] is not nonce:
                    return
                self._obs_job = None  # Only settlement releases the reservation.
                self._obs_test_btn.setEnabled(True)
                if not self._obs_form_current(job[1], job[2], job[3]):
                    self._obs_build_btn.setEnabled(False)
                    self._obs_status.setText("Settings changed. Test the connection again.")
                    return
            elif ui._obs_credential_provider is not None:
                return
            self._obs_test_btn.setEnabled(True)
            ok = bool(result.get("ok"))
            self._obs_status.setText(str(result.get("message") or ""))
            if not ok:
                self._obs_build_btn.setEnabled(False)
                return
            self._obs_build_btn.setEnabled(ui._on_obs_build is not None)
            if result.get("kind") == "probe":
                self._obs_manual_update_scenes = [
                    str(name) for name in (
                        result.get("generated_update_scenes", result.get("manual_override_update_scenes")) or []
                    )
                ]
                self._obs_needs_manual_update = bool(
                    self._obs_manual_update_scenes
                )
            elif result.get("kind") == "build":
                self._obs_manual_update_scenes = []
                self._obs_needs_manual_update = False
            self._obs_build_btn.setText(
                "Update my scenes…"
                if self._obs_needs_manual_update
                else "Build my scenes…"
            )
            # Build/Update responses intentionally contain no source scan.
            # Keep the choices from the last successful probe so a second
            # build or explicit replacement does not lose camera/game inputs.
            if result.get("kind") == "probe":
                self._obs_sources = {
                    "webcam": list(result.get("webcams") or []),
                    "game": list(result.get("games") or []),
                }
            scenes = [str(x) for x in (result.get("scenes") or [])]
            if scenes:
                self._repopulate_obs_scene_combos(scenes)
            if result.get("kind") == "build":
                # The user just built the two layouts; wire the still-
                # blank rows to them so the natural next click — Save —
                # produces a working switcher. Leaving this manual was
                # a trap: Save with untouched dropdowns persisted six
                # blanks, which disabled switching entirely.
                self._autofill_obs_scene_combos()

        def _autofill_obs_scene_combos(self) -> None:
            """Point unset rows at the freshly built scenes.

            Only rows still on "don't switch" are touched — a row the
            user already mapped is their choice, build or no build —
            and only when the target scene really exists in the
            dropdown's just-refreshed list.
            """
            for phase, combo in self._obs_scene_combos.items():
                if combo.currentData():
                    continue
                name = _OBS_DEFAULT_SCENE_MAP.get(phase) or ""
                if not name:
                    continue
                idx = combo.findData(name)
                if idx >= 0:
                    combo.setCurrentIndex(idx)

        def _repopulate_obs_scene_combos(self, scenes: list) -> None:
            """Refresh the dropdowns from the live scene list, keeping
            whatever the user had selected if it still exists."""
            for combo in self._obs_scene_combos.values():
                previous = combo.currentData()
                combo.blockSignals(True)
                combo.clear()
                combo.addItem(self.OBS_NO_SWITCH, "")
                for name in scenes:
                    combo.addItem(name, name)
                if previous:
                    idx = combo.findData(previous)
                    # A scene that vanished from OBS keeps its saved
                    # value rather than silently resetting to "don't
                    # switch" — the user renamed something and should
                    # see that, not lose their configuration.
                    if idx < 0:
                        combo.addItem(f"{previous} (missing)", previous)
                        idx = combo.count() - 1
                    combo.setCurrentIndex(idx)
                combo.blockSignals(False)

        def _obs_scene_map_from_form(self) -> dict:
            return {
                phase: (combo.currentData() or "")
                for phase, combo in self._obs_scene_combos.items()
            }

        # ---- signal wiring ----

        def _wire_signals(self) -> None:
            signals.phaseChanged.connect(self._on_phase)
            signals.analyzerProbe.connect(self._on_analyzer_probe)
            signals.healthChanged.connect(self._paint_health)
            signals.supportChanged.connect(self._paint_support, QtCore.Qt.QueuedConnection)
            signals.helpRequested.connect(lambda: self._go_to_page("help"))
            signals.supportCopyRequested.connect(self._copy_status_details)
            signals.pauseChanged.connect(self._on_paused)
            signals.transientNotice.connect(self._show_transient_notice)
            signals.updateState.connect(self._on_update_state)
            signals.releaseNotes.connect(self._on_release_notes)
            signals.siteNotice.connect(self._site_notice_card.apply)
            signals.chooseFolderRequested.connect(self._click_choose_folder)
            signals.resyncRequested.connect(self._click_archive_resync)
            signals.resyncStatus.connect(self._on_resync_status)
            signals.checkUpdatesRequested.connect(self._click_check_updates)
            signals.practiceChanged.connect(self._companion_page.ghost_page.refresh_practice, QtCore.Qt.QueuedConnection)
            signals.practiceMoveRequested.connect(self._companion_page.ghost_page.toggle_hud_move, QtCore.Qt.QueuedConnection)
            signals.setupRequested.connect(self._show_first_run, QtCore.Qt.QueuedConnection)
            signals.pairingState.connect(self._on_pairing_state, QtCore.Qt.QueuedConnection)
            signals.unlinked.connect(self._on_unlinked)
            signals.unlinkedCurrent.connect(self._on_unlinked_current, QtCore.Qt.QueuedConnection)
            signals.connectionState.connect(self._on_connection_state)
            signals.pairingCode.connect(self._on_pairing_code)
            signals.paired.connect(self._on_paired)
            signals.pairedCurrent.connect(self._on_paired_current, QtCore.Qt.QueuedConnection)
            signals.status.connect(self._on_status)
            signals.uploadSuccess.connect(self._on_upload_success)
            signals.gameSynced.connect(self._on_game_synced)
            signals.recentSnapshot.connect(self._on_recent_snapshot)
            signals.importProgress.connect(self._on_import_progress)
            signals.importProgressCurrent.connect(self._on_import_progress_current, QtCore.Qt.QueuedConnection)
            signals.uploadFailed.connect(self._on_upload_failed)
            signals.pendingChanged.connect(self._on_pending_changed)
            signals.updateAvailable.connect(self._on_update_available)
            signals.updateNotice.connect(self._on_update_notice)
            signals.updateCheckDone.connect(self._on_update_check_done)
            signals.replayArchiveStatus.connect(
                self._on_replay_archive_status,
            )
            signals.foldersChanged.connect(self._on_folders_changed)
            signals.settingsStatus.connect(self._on_settings_status)
            signals.settingsSaveDone.connect(self._on_settings_save_done)
            signals.obsProbeDone.connect(self._on_obs_probe_done)
            from .obs_confirmation import show_obs_confirmation
            signals.obsAddConfirmation.connect(lambda request: show_obs_confirmation(request, parent=self, QtCore=QtCore, QtWidgets=QtWidgets))
            signals.buildCheckin.connect(self._on_build_checkin)
            signals.quitRequested.connect(self._on_quit_requested)
            signals.showRequested.connect(self._on_show_requested)

        # ---- signal handlers (always on the GUI thread) ----

        def _toggle_assistance(self) -> None:
            page = self._companion_page
            page.set_preference("overlaysEnabled", not page._preferences["overlaysEnabled"])

        def _set_assistance_hotkey(self, enabled: bool) -> None:
            self._companion_page.set_hotkey_status(self._assistance_hotkey.set_enabled(enabled))

        def _on_build_checkin(self, method: str, args: object) -> None:
            self._checkin_host.dispatch(method, args)
            self._companion_page.dispatch_build_checkin(method, args)

        def _on_pairing_state(self, state):
            if not ui._epoch_current(getattr(state, "owner_epoch", None)):
                return
            self._pairing_card.apply(state)
            self._accept_auth_epoch(getattr(state, "owner_epoch", None))
            if state.kind in ("requesting", "showing"):
                self._paired = False
                self._refresh_controls()
            if state.kind == "showing":
                self._pairing_code_label.setText(state.code)

        def _accept_auth_epoch(self, epoch):
            if self._visible_auth_epoch is not epoch:
                self._visible_auth_epoch = epoch
                self._import_progress = {"phase": "idle"}
                self._request_stats_refresh()

        def _on_unlinked_current(self, epoch):
            if ui._epoch_current(epoch):
                self._accept_auth_epoch(epoch)
                self._on_unlinked()

        def _on_paired_current(self, user_id, epoch):
            if ui._epoch_current(epoch):
                self._accept_auth_epoch(epoch)
                self._on_paired(user_id)

        def _on_unlinked(self):
            self._clear_resync()
            self._help_page.clear()
            self._handle_input.clear()
            self._handle_input.setModified(False)
            self._handle_edit_origin = None
            self._paired = False
            self._user_id = None
            self._on_recent_snapshot({"owner": None, "rows": [], "facts": {}, "today": {}, "skipped": []})
            self._pairing_card.apply("unlinked")
            self._refresh_controls()
            self._go_to_page("dashboard")

        def _on_pairing_code(self, code: str) -> None:
            if ui._auth_epoch_guard is not None:
                return
            self._paired = False
            self._status = f"Awaiting pairing — code {code}"
            self._pairing_code_label.setText(code)
            self._refresh_pairing_card()
            self._refresh_controls()
            # Bring window forward so the user actually sees the code.
            if not self.isVisible():
                self.showNormal()
                self.raise_()

        def _show_first_run(self, request):
            from .setup_wizard import build_setup_wizard

            self.showNormal()
            previous = getattr(self, "_first_run_wizard", None)
            if previous is not None:
                previous.deleteLater()
            # Kept so the status card's "Finish setup" can reopen it after "Finish later".
            self._first_run_request = request
            self._first_run_wizard = build_setup_wizard(
                self, request, QtCore=QtCore, QtWidgets=QtWidgets,
                open_help=lambda: self._open_help("desktop-app-first-run"),
            )
            # Esc, the title-bar X and "Finish later" only close the wizard. The boot
            # worker keeps waiting for the choices and the status card offers Finish setup.
            self._first_run_wizard.rejected.connect(self._first_run_postponed)
            self._first_run_wizard.completed.connect(self._first_run_completed)
            self._first_run_wizard.show()

        def _first_run_postponed(self):
            self._go_to_page("dashboard")
            self._show_transient_notice("Setup is waiting. Choose Finish setup when you're ready.")

        def _reopen_first_run(self):
            request = getattr(self, "_first_run_request", None)
            if request is None or request.finished:
                return
            wizard = getattr(self, "_first_run_wizard", None)
            if wizard is not None and wizard.isVisible():
                wizard.raise_()
                wizard.activateWindow()
                return
            try:
                request.refresh()  # folders and start-up changed in Settings meanwhile
            except Exception:  # noqa: BLE001 - reopen with the last snapshot
                log.warning("first_run_refresh_failed", exc_info=True)
            self._show_first_run(request)

        def _first_run_completed(self, result):
            from ..sync_filter import PRESET_SINCE_SETUP

            choices, replay_range = result
            initial = ui._initial_settings
            initial.sync_filter_preset = replay_range.preset
            initial.sync_filter_since = replay_range.since_iso
            initial.sync_filter_until = replay_range.until_iso
            if choices.start_with_windows is not None:
                initial.autostart_enabled = choices.start_with_windows
                self._autostart_check.setChecked(choices.start_with_windows)
            if choices.preset == PRESET_SINCE_SETUP and self._filter_combo.findData(PRESET_SINCE_SETUP) < 0:
                self._filter_combo.addItem("Only games since setup", PRESET_SINCE_SETUP)
            self._filter_combo.setCurrentIndex(self._filter_combo.findData(choices.preset))
            self._settings_draft.commit()
            self._refresh_settings_draft()
            self._go_to_page("dashboard")

        def _on_paired(self, user_id: str) -> None:
            self._help_page.clear()
            if self._user_id != user_id:
                self._clear_resync()
                self._handle_input.clear()
                self._handle_input.setModified(False)
                self._handle_edit_origin = None
            was_paired = self._paired
            self._paired = True
            self._user_id = user_id
            self._status = "paired"
            self._pairing_card.apply("paired")
            self._refresh_controls()
            if not was_paired:
                self._go_to_page(self._preferred_paired_page())
            self._companion_page.refresh()

        def _on_status(self, status: str) -> None:
            self._status = status

        def _query_synced_count(self, default: int) -> int:
            """Read the authoritative synced total from the provider.

            The upload queue writes ``state.uploaded`` BEFORE invoking
            the success callback, so re-querying here always includes
            the upload that triggered the signal. Falls back to
            ``default`` (the legacy increment) when no provider is
            wired or the read fails."""
            provider = ui._synced_count_provider
            if provider is None:
                return default
            try:
                return int(provider())
            except Exception:  # noqa: BLE001
                return default

        def _on_upload_success(self, filename: str) -> None:
            self._uploaded_count += 1
            # Pending count comes from the queue's authoritative callback.
            self._last_upload = (filename, datetime.now())
            self._recent.appendleft(
                (datetime.now(), filename, True, "Uploaded"),
            )
            if not ui._recent_games_enabled:
                self._paint_stats()
            self._request_stats_refresh()
            if not ui._recent_games_enabled:
                self._insert_recent(self._recent[0])

        def _on_upload_failed(self, filename: str, reason: str) -> None:
            self._recent.appendleft(
                (datetime.now(), filename, False, reason or "Failed"),
            )
            if not ui._recent_games_enabled:
                self._insert_recent(self._recent[0])

        def _on_pending_changed(self, count: int) -> None:
            self._pending_count = int(count)
            if not ui._recent_games_enabled:
                self._paint_stats()
            self._request_stats_refresh()

        def _on_game_synced(self, path, summary):
            if self._paired and summary.get("_owner", self._user_id) == self._user_id:
                self._recent_widget.append({**summary, "path": path, "status": "uploaded",
                                            "updatedAt": datetime.now().astimezone().isoformat()})
                self._request_stats_refresh()

        def _on_recent_snapshot(self, snapshot):
            if snapshot.get("owner") != self._user_id or not self._paired:
                snapshot = {"rows": [], "facts": {}, "today": {}, "skipped": []}
            self._history_facts = snapshot.get("facts", {})
            self._recent_widget.set_rows(snapshot.get("rows", []), snapshot.get("skipped", []))
            self._game_dashboard.set_snapshot(snapshot)
            self._request_stats_refresh()

        def _on_import_progress(self, snapshot):
            self._import_progress = snapshot
            self._request_stats_refresh()

        def _on_import_progress_current(self, snapshot, epoch):
            if ui._epoch_current(epoch):
                self._accept_auth_epoch(epoch)
                self._on_import_progress(snapshot)

        def _show_recent_problems(self):
            self._go_to_page("recent")
            self._recent_widget.set_filter("problem")

        def _open_recent_game(self, identifier):
            from urllib.parse import quote
            if isinstance(identifier, str) and identifier:
                webbrowser.open(site_url(ui._dashboard_url, "/app/game/" + quote(identifier, safe="")), new=2)

        def _show_recent_file(self, path):
            if not path:
                return
            target = ui._replay_librarian.current_path(path) if ui._replay_librarian else Path(path)
            if not target.is_file():
                self._show_transient_notice("This replay file is no longer on this PC.")
            elif sys.platform == "win32":
                subprocess.Popen(["explorer.exe", "/select," + str(target.resolve())])
            else:
                QtGui.QDesktopServices.openUrl(QtCore.QUrl.fromLocalFile(str(target.resolve().parent)))

        def _on_release_notes(self, notes):
            self._release_notes = notes
            self._whats_new_btn.setVisible(bool(notes))

        def _show_release_notes(self):
            dialog=QtWidgets.QDialog(self)
            dialog.setWindowTitle("What's new in SC2 Tools")
            dialog.resize(600,450)
            layout=QtWidgets.QVBoxLayout(dialog)
            browser=QtWidgets.QTextBrowser()
            browser.setOpenExternalLinks(True)
            browser.setMarkdown(self._release_notes or "Release notes aren't available yet.")
            layout.addWidget(browser)
            close=QtWidgets.QDialogButtonBox(QtWidgets.QDialogButtonBox.Close)
            close.rejected.connect(dialog.reject)
            layout.addWidget(close)
            dialog.exec()

        def _run_update_action(self, callback):
            threading.Thread(target=callback, name="sc2tools-update-action", daemon=True).start()

        def _on_update_state(self, release, state, detail):
            self._update_card.apply(release,state,detail)

        def _on_update_available(self, latest: str) -> None:
            self._update_pending = latest
            self._update_badge.setText(f"Update available: v{latest}")
            self._update_badge.show()

        def _on_update_notice(self, message: str, sticky: bool) -> None:
            self._set_update_notice(message, sticky=sticky)

        def _on_update_check_done(self, message: str) -> None:
            self._updates_btn.setEnabled(True)
            self._updates_btn.setText("Updates")
            self._check_updates_action.setEnabled(True)
            # Empty message = an update was found and the runner's
            # handler owns the (sticky) notice — leave it alone.
            if message:
                self._show_transient_notice(message)

        def _on_replay_archive_status(
            self,
            missing_games: int,
            total_games: int,
        ) -> None:
            if missing_games <= 0 or total_games <= 0:
                self._replay_archive_card.hide()
                return
            progress = (
                f"One of your {total_games:,} saved games still needs"
                if missing_games == 1
                else (
                    f"{missing_games:,} of your {total_games:,} saved games "
                    "still need"
                )
            )
            self._replay_archive_text.setText(
                f"{progress} the original file archived. Run a replay library "
                "re-sync to recover missing originals, even for games with "
                "current analysis. Files no longer on this PC will remain "
                "unavailable.",
            )
            self._replay_archive_button.setText("Re-sync replay library")
            self._refresh_controls()
            self._replay_archive_card.show()

        def _on_folders_changed(self, folders: List[str]) -> None:
            self._folder_generation += 1
            folders=[raw for raw in folders if str(raw) not in self._folder_removed_instant]
            ui._replay_folders = [Path(p) for p in folders]
            missing = [str(path) for path in ui._initial_settings.replay_folders or [] if not Path(path).exists() and str(path) not in self._folder_removed_instant]
            folders=list(dict.fromkeys([*folders,*missing]))
            if self._folders_dirty:
                # Keep the user's unsaved edits; only add what is new.
                shown = {
                    self._folder_list.item(i).text()
                    for i in range(self._folder_list.count())
                }
                for raw in folders:
                    if raw not in shown and raw not in self._folders_removed:
                        self._folder_list.addItem(raw)
            else:
                self._sync_folder_list_widget(folders)
            # Same snapshot, fresh folder paths on the folders row's hover.
            self._health_view.apply(self._health_view.snapshot)

        def _on_settings_status(self, status: str) -> None:
            """Render the runner's post-Save toast in the Settings tab.
            The status card's filter row arrives with the next health
            snapshot, which the same Save pushes."""
            self._save_ack = True
            self._show_settings_toast(status + self._settings_restart_notice, "success")

        def _sync_folder_list_widget(self, folders: List[str]) -> None:
            """Mirror the canonical folder list into the Settings list
            widget without disturbing the user's selection state."""
            current = [
                self._folder_list.item(i).text()
                for i in range(self._folder_list.count())
            ]
            if current == list(folders):
                self._folder_rows.render()
                self._folder_empty.setVisible(not current)
                self._folder_list.setVisible(bool(current))
                return
            self._folder_list.clear()
            for raw in folders:
                self._folder_list.addItem(raw)
            self._folder_rows.render()
            self._folder_empty.setVisible(not folders)
            self._folder_list.setVisible(bool(folders))

        def _on_quit_requested(self) -> None:
            self._really_quit = True
            self._checkin_host.close()
            QtWidgets.QApplication.instance().quit()

        def _prepare_explicit_open(self) -> None:
            if self._compact_window_active():
                self._set_window_size("Standard")

        def _on_show_requested(self) -> None:
            self._prepare_explicit_open()
            self.showNormal()
            self.raise_()
            self.activateWindow()

        # ---- click handlers ----

        def _retry_recent(self, paths, reason):
            def retry():
                try:
                    ui._on_recent_retry([ui._replay_librarian.current_path(path) for path in paths] if ui._replay_librarian else paths, reason)
                except Exception:
                    ui.show_transient_notice("Could not retry these files. Check the Activity log and try again.")
            threading.Thread(target=retry, name="sc2tools-recent-retry", daemon=False).start()

        def _import_current_season(self):
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            context = dict(api_base=self._saved_api_base, preset="current_season", since_iso=None,
                           until_iso=None, removals=self._folders_removed, dirty=self._folders_dirty,
                           externalFilter=True)
            self._settings_save_pending = True
            self._settings_page.setEnabled(False)
            self._game_dashboard.season.setEnabled(False)
            self._refresh_controls()
            def persist():
                error = None
                try:
                    ui._on_import_current_season()
                except Exception:
                    error = "Could not apply the season filter. Try again in Settings."
                signals.settingsSaveDone.emit(context, error)
            threading.Thread(target=persist, name="sc2tools-import-season", daemon=False).start()

        def _click_pause(self) -> None:
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            self._paused = not self._paused
            self._pause_btn.setText(
                "Resume syncing" if self._paused else "Pause syncing",
            )
            try:
                ui._on_pause(self._paused)
            except Exception:  # noqa: BLE001
                log.exception("gui_pause_callback_failed")

        def _click_resync(self) -> None:
            self._click_archive_resync()

        def _click_archive_resync(self) -> None:
            if not self._paired:
                self._show_transient_notice("Link your account before re-syncing.")
                return
            if self._resync_status.get("phase") in RESYNC_ACTIVE:
                self._show_transient_notice("A re-sync is already active. Check progress on Dashboard.")
                return
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            if self._paused:
                QtWidgets.QMessageBox.information(
                    self,
                    "Resume syncing first",
                    "Replay-library Re-sync cannot start while syncing is "
                    "paused. Click Resume syncing, then click Re-sync replay "
                    "library again.",
                )
                return
            filter_block = _replay_archive_filter_block_message(
                self._active_filter_label,
            )
            if filter_block:
                settings_button = self._nav_group.button(3)
                if settings_button is not None:
                    settings_button.setChecked(True)
                self._go_to_page("settings")
                QtWidgets.QMessageBox.information(
                    self,
                    "Select All time first",
                    filter_block,
                )
                return
            self._confirm_and_request_resync()

        def _clear_resync(self) -> None:
            self._resync_status = {}
            for paint in self._resync_panels:
                paint(None)
            self._replay_archive_card.hide()

        def _on_resync_status(self, status: dict) -> None:
            if not self._paired or status.get("owner", self._user_id) != self._user_id:
                return
            phase = status.get("phase")
            if phase not in RESYNC_PHASES:
                return
            was_busy = self._resync_status.get("phase") in RESYNC_ACTIVE
            self._resync_status = dict(status)
            for paint in self._resync_panels:
                paint(status)
            if was_busy != (phase in RESYNC_ACTIVE):
                self._refresh_controls()
            if phase == "completed" and not status.get("failed"):
                self._replay_archive_card.hide()

        def _cancel_resync(self) -> None:
            phase = self._resync_status.get("phase")
            if not ui._on_resync_cancel or phase not in RESYNC_ACTIVE or phase == "cancelling":
                return
            owner = self._user_id
            answer = QtWidgets.QMessageBox.question(
                self, "Cancel this re-sync?",
                "Completed work stays saved. Cancelling does not reset the 24-hour cooldown.",
                QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No, QtWidgets.QMessageBox.No,
            )
            if (answer != QtWidgets.QMessageBox.Yes or owner != self._user_id
                    or self._resync_status.get("phase") not in RESYNC_ACTIVE
                    or self._resync_status.get("phase") == "cancelling"):
                return
            previous = self._resync_status
            self._on_resync_status({**previous, "phase": "cancelling", "message": ""})
            try:
                ui._on_resync_cancel()
            except Exception:
                log.exception("gui_resync_cancel_failed")
                self._on_resync_status({**previous, "message": "Could not cancel. Try again."})

        def _confirm_and_request_resync(self) -> bool:
            owner = self._user_id
            confirm = QtWidgets.QMessageBox.question(
                self,
                "Check your replay library?",
                "SC2 Tools checks files on this PC against your account. It processes "
                "missing games and outdated analysis, skips current results and queues "
                "missing backups. An admin approval can require all eligible games to be reprocessed.\n\n"
                "Only one re-sync can run per account. The 24-hour wait starts when "
                "the server approves the run, even if you cancel. New games still sync normally.\n\n"
                "Start re-sync?",
                QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No,
                QtWidgets.QMessageBox.No,
            )
            if (confirm != QtWidgets.QMessageBox.Yes or owner != self._user_id or not self._paired
                    or self._paused or self._settings_save_pending or self._active_filter_label
                    or self._resync_status.get("phase") in RESYNC_ACTIVE):
                return False
            self._on_resync_status({"phase": "authorizing", "owner": owner})
            try:
                ui._on_resync()
            except Exception:  # noqa: BLE001
                log.exception("gui_resync_failed")
                self._on_resync_status({"phase": "failed", "owner": owner,
                                        "message": "Could not request a re-sync. Check your connection and retry."})
                return False
            return True

        def _click_choose_folder(self) -> None:
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            from .folder_rows import confirm_empty_folder
            while True:
                picked = QtWidgets.QFileDialog.getExistingDirectory(
                    self, "Choose your StarCraft II Replays folder",
                    str(ui._replay_folders[0]) if ui._replay_folders else "")
                if not picked:
                    return
                if confirm_empty_folder(self, picked, QtWidgets):
                    break
            previous = [self._folder_list.item(i).text() for i in range(self._folder_list.count())]
            try:
                generation = self._folder_generation
                token = ui._on_choose_folder(Path(picked))
                self._folder_undo_token = token
                self._folder_removed_instant.discard(picked)
                paths = previous + ([picked] if picked not in previous else [])
                if self._folder_generation == generation:
                    self._sync_folder_list_widget(paths)
                self._folders_dirty = False
                self._show_folder_undo(previous)
                self._show_settings_toast("Replay folder added. You can undo this change.", "success")
            except Exception:
                log.exception("gui_choose_folder_failed")

        def _show_folder_undo(self, previous):
            self._folder_before = list(previous)
            self._folder_undo.show()
            self._folder_undo_dash.show()
            self._show_transient_notice("Replay folder updated. Choose Undo to restore the previous folders.")

        def _undo_folder_change(self):
            before = getattr(self, "_folder_before", None)
            if before is None:
                return
            self._folder_removed_instant.difference_update(before)
            token = getattr(self,"_folder_undo_token",None)
            if ui._on_restore_folders and isinstance(token,dict):
                ui._on_restore_folders(token)
            else:
                ui._on_save_settings(SettingsPayload(replay_folders=[Path(raw) for raw in before]))
                self._sync_folder_list_widget(before)
            self._folder_undo.hide()
            self._folder_undo_dash.hide()
            self._folders_dirty = False
            self._show_settings_toast("Replay folder change undone.", "success")

        def _open_companion_appearance(self):
            self._go_to_page("companion", keep_settings_draft=True)
            if self._stack.currentWidget() is self._companion_page:
                self._companion_page.show_appearance_settings()

        def _check_updates_from_menu(self):
            self._go_to_page("dashboard")
            self._click_check_updates()

        def _click_check_updates(self) -> None:
            if not self._updates_btn.isEnabled():
                return
            # The update check is a blocking HTTP round-trip (up to the
            # urllib timeout). Running it on the Qt thread froze the
            # whole window for the duration — spawn a worker and land
            # the outcome back on the GUI thread via updateCheckDone.
            self._updates_btn.setEnabled(False)
            self._updates_btn.setText("Checking…")
            self._check_updates_action.setEnabled(False)
            self._show_transient_notice("Checking for updates…")

            def _worker() -> None:
                message = "Update check failed — see the activity log."
                try:
                    release = ui._on_check_updates()
                    if release is not None:
                        latest = getattr(release, "latest", None)
                        current = getattr(release, "current", None) or ui._version
                        if getattr(release, "update_available", False) and latest:
                            # The runner's update handler has already
                            # posted a branch-accurate sticky notice
                            # ("installing now…" / "auto-update is
                            # off…") via show_update_notice — emit an
                            # empty message so we re-enable the button
                            # without stomping it.
                            message = ""
                        else:
                            message = (
                                f"You're up to date — v{current} is the "
                                "latest release."
                            )
                except Exception:  # noqa: BLE001
                    log.exception("gui_check_updates_failed")
                signals.updateCheckDone.emit(message)

            threading.Thread(
                target=_worker, name="sc2tools-gui-update-check", daemon=True,
            ).start()

        def _help_url(self, slug):
            return help_url(ui._dashboard_url, slug)

        def _open_checkin_queue(self) -> None:
            from ..build_checkin.links import web_queue_url
            webbrowser.open(web_queue_url(ui._dashboard_url), new=2)

        def _open_help(self, slug, anchor=""):
            webbrowser.open(self._help_url(slug) + ("#" + anchor if anchor else ""), new=2)

        def _help_label(self, topic, slug):
            label = QtWidgets.QWidget()
            row = QtWidgets.QHBoxLayout(label)
            row.setContentsMargins(0, 0, 0, 0)
            row.addWidget(QtWidgets.QLabel(topic))
            row.addWidget(help_button(QtWidgets, topic, lambda: self._open_help(slug)))
            row.addStretch(1)
            return label

        def _show_settings_toast(self, text, tone="info", ms=6000):
            self._settings_toast_timer.stop()
            self._settings_status.setObjectName({"success": "settingsToastOk", "error": "settingsToastErr"}.get(tone, "muted"))
            self._settings_status.style().unpolish(self._settings_status)
            self._settings_status.style().polish(self._settings_status)
            self._settings_status.setText(text)
            if ms > 0:
                self._settings_toast_timer.start(ms)

        def _validate_api_address(self):
            error = validate_api_base(self._api_input.text())
            self._api_error.setText(error or "")
            return error is None

        def _reset_api_address(self):
            self._api_input.clear()
            self._validate_api_address()

        def _on_api_text_changed(self, _text):
            self._api_test_generation += 1
            self._api_test_status.clear()

        def _test_api_address(self):
            if not self._validate_api_address():
                self._api_input.setFocus()
                return
            requested = self._api_input.text().strip().rstrip("/")
            self._api_test_btn.setEnabled(False)
            self._api_test_status.setText("Testing…")
            done = self.apiTestDone
            generation = self._api_test_generation

            class Probe(QtCore.QRunnable):
                def run(self):
                    done.emit(requested, generation, probe_api_health(requested or _DEFAULT_API_BASE))

            QtCore.QThreadPool.globalInstance().start(Probe())

        def _on_api_test_done(self, requested, generation, message):
            self._api_test_btn.setEnabled(True)
            if self._api_test_generation == generation and self._api_input.text().strip().rstrip("/") == requested:
                self._api_test_status.setText(message)

        def _go_to_page(self, key, *, keep_settings_draft=False):
            if (key != "settings" and self._stack.currentIndex() == self._PAGE_KEYS.index("settings")
                    and not self._can_leave_settings(allow_keep=keep_settings_draft)):
                self._nav_group.button(self._stack.currentIndex()).setChecked(True)
                return
            if key != "companion" and self._window_information_layout == "compact":
                if not self._set_window_size("Standard"):
                    return
            index = self._PAGE_KEYS.index(key) if key in self._PAGE_KEYS else 0
            if self._stack.currentWidget() is self._help_page and key != "help":
                self._help_page.leave()
            self._stack.setCurrentIndex(index)
            button = self._nav_group.button(index)
            if button is not None:
                button.setChecked(True)
            from .window_nav import breadcrumb
            self._agent_section_label.setText(breadcrumb(self._PAGE_KEYS[index]))
            self._sidebar_nav.set_current(self._PAGE_KEYS[index])
            self._companion_page.set_active(key == "companion")
            self._apply_window_chrome()
            self._schedule_window_state()

        def _reset_advanced_draft_defaults(self):
            from ..config import _DEFAULT_UPLOAD_BATCH_SIZE

            self._api_input.clear()
            self._log_combo.setCurrentText("INFO")
            self._speed_combo.setCurrentIndex(self._speed_combo.findData("balanced"))
            self._upload_batch_slider.setValue(_DEFAULT_UPLOAD_BATCH_SIZE)

        def _install_settings_draft(self):
            from .settings_draft import SettingsDraft

            self._settings_draft = draft = SettingsDraft()

            def bind(widget, read, write, signal):
                draft.add(getattr(widget, read), getattr(widget, write))
                getattr(widget, signal).connect(self._refresh_settings_draft)

            for widget in (self._api_input, self._handle_input, self._obs_host_input):
                bind(widget, "text", "setText", "textChanged")
            for widget in (self._log_combo, self._filter_combo, self._speed_combo, self._notifications_combo, self._close_behavior_combo):
                bind(widget, "currentIndex", "setCurrentIndex", "currentIndexChanged")
            for widget in (self._filter_since, self._filter_until):
                bind(widget, "date", "setDate", "dateChanged")
            for widget in (self._concurrency_slider, self._upload_batch_slider, self._obs_port_input, self._obs_debounce_spin):
                bind(widget, "value", "setValue", "valueChanged")
            for widget in (self._pause_history_check, self._battery_check, self._autostart_check, self._minimized_check,
                           self._milestones_check, self._autoupdate_check, self._obs_replay_check,
                           self._obs_website_add_check, self._obs_clear_password):
                bind(widget, "isChecked", "setChecked", "toggled")
            for widget in self._obs_scene_combos.values():
                bind(widget, "currentText", "setCurrentText", "currentTextChanged")

            # A dirty bit is sufficient for a password. Never copy it into a draft.
            draft.add(lambda: bool(self._obs_password_input.text()), lambda _: self._obs_password_input.clear())
            self._obs_password_input.textChanged.connect(self._refresh_settings_draft)
            draft.commit()
            self._refresh_settings_draft()

        def _refresh_settings_draft(self, *_):
            count = self._settings_draft.count()
            self._settings_draft_label.setText(f"{count} unsaved change" + ("s" if count != 1 else ""))
            self._settings_draft_footer.setVisible(count > 0 or self._settings_save_pending)
            self._save_settings_btn.setEnabled(count > 0 and not self._settings_save_pending)

        def _revert_settings_draft(self):
            self._settings_draft.revert()
            self._handle_input.setModified(False)
            self._handle_edit_origin = None
            self._validate_api_address()
            self._refresh_settings_draft()

        def _can_leave_settings(self, *, allow_keep=False):
            if self._settings_save_pending:
                return True
            draft = getattr(self, "_settings_draft", None)
            if not draft or not draft.count():
                return True
            if allow_keep:
                return self._confirm_settings_detour()
            answer = QtWidgets.QMessageBox.question(
                self, "Discard unsaved settings?", "Save your changes before leaving Settings, or discard them.",
                QtWidgets.QMessageBox.Discard | QtWidgets.QMessageBox.Cancel, QtWidgets.QMessageBox.Cancel,
            )
            if answer != QtWidgets.QMessageBox.Discard:
                return False
            self._revert_settings_draft()
            return True

        def _confirm_settings_detour(self):
            dialog = QtWidgets.QMessageBox(self)
            dialog.setWindowTitle("Unsaved settings")
            dialog.setText("Keep this draft open while you visit another page, or discard it.")
            dialog.setStandardButtons(QtWidgets.QMessageBox.Discard | QtWidgets.QMessageBox.Cancel)
            dialog.setDefaultButton(QtWidgets.QMessageBox.Cancel)
            keep = dialog.addButton("Keep draft", QtWidgets.QMessageBox.AcceptRole)
            dialog.exec()
            selected = dialog.clickedButton()
            if selected is keep:
                return True
            if selected is dialog.button(QtWidgets.QMessageBox.Discard):
                self._revert_settings_draft()
                return True
            return False

        def _save_settings_shortcut(self):
            if self._PAGE_KEYS[self._stack.currentIndex()] == "settings" and not self._settings_save_pending:
                self._save_settings_btn.click()

        def _refresh_open_page(self):
            key = self._PAGE_KEYS[self._stack.currentIndex()]
            if key == "dashboard":
                self._refresh_controls()
                self._refresh_stats()
            elif key == "recent":
                self._refresh_recent()
            elif key == "log":
                self._tail_log_now()
            elif key == "settings":
                self._validate_api_address()
                self._refresh_obs_credential_status()
            elif key == "streams":
                self._stack.currentWidget().refresh()
            elif key == "companion":
                self._companion_page.refresh()

        def _preferred_paired_page(self):
            if ui._window_page in self._PAGE_KEYS:
                return ui._window_page
            return "companion" if ui._window_page is None and callable(ui._on_companion_action) else "dashboard"

        def _schedule_window_state(self):
            timer = getattr(self, "_window_state_timer", None)
            if timer is not None and self.isVisible() and not self.isMinimized():
                timer.start()

        def _save_window_state(self):
            if self._settings_save_pending:
                self._window_state_timer.start()
                return
            if not self.isVisible() or self.isMinimized() or not ui._on_window_state:
                return
            try:
                ui._on_window_state(bytes(self.saveGeometry().toBase64()).decode("ascii"), self._PAGE_KEYS[self._stack.currentIndex()])
            except Exception:
                log.exception("gui_window_state_save_failed")

        def moveEvent(self, event):
            super().moveEvent(event)
            self._schedule_window_state()

        def resizeEvent(self, event):
            super().resizeEvent(event)
            if hasattr(self, "_companion_page"):
                self._update_responsive_chrome()
            self._update_window_size_label()
            self._schedule_window_state()

        def changeEvent(self, event):
            super().changeEvent(event)
            if event.type() == QtCore.QEvent.WindowStateChange:
                self._update_window_size_label()
                self._schedule_window_state()
                effects = getattr(self, "_race_effects", None)
                if effects is not None and self.isMaximized() and not event.oldState() & QtCore.Qt.WindowMaximized:
                    effects.play_expand()

        def showEvent(self, event):
            super().showEvent(event)
            QtCore.QTimer.singleShot(0, self._coalesce_compact_opponent)

        def hideEvent(self, event):
            super().hideEvent(event)
            controller = getattr(self, "_overlay_input", None)
            if controller is not None:
                controller.refresh()

        def _coalesce_compact_opponent(self):
            page = getattr(self, "_companion_page", None)
            if page is None or not self._compact_window_active() or not self.isVisible():
                return
            opponent = page.overlays["opponent"]
            if opponent.isVisible() and not opponent.isMinimized():
                # The pinned HUD already owns the compact identity and scouting
                # control. Keep its saved position; explicit reopen uses Standard.
                self.hide()

        def _window_size_screen(self):
            return self.screen() or QtWidgets.QApplication.primaryScreen()

        def _window_frame_size(self):
            frame = self.frameGeometry()
            return max(0, frame.width() - self.width()), max(0, frame.height() - self.height())

        def _information_layout_changed(self, level):
            from .window_sizes import normalize_information_layout
            self._window_information_layout = normalize_information_layout(level)
            self._apply_window_chrome()
            self._fit_current_window_to_screen()
            self._update_window_size_label()

        def _compact_window_active(self):
            return self._window_information_layout == "compact" and self._stack.currentWidget() is self._companion_page

        def _apply_window_appearance(self):
            from .race_visuals import css_for_skin
            application = QtWidgets.QApplication.instance()
            if application.property("raceBaseStyle") is None:
                application.setProperty("raceBaseStyle", application.styleSheet())
            override = css_for_skin(ui._window_skin)
            application_style = application.property("raceBaseStyle") + override
            if application.styleSheet() != application_style:
                application.setStyleSheet(application_style)
            widgets = [self, *self.findChildren(QtWidgets.QWidget)]
            for widget in widgets:
                base_style = widget.property("raceBaseStyle")
                # A style of bare declarations (a status dot's colour) styles only its
                # own widget; rules appended to it would not parse and drop that colour.
                if base_style is None and "{" in widget.styleSheet():
                    base_style = widget.styleSheet()
                    widget.setProperty("raceBaseStyle", base_style)
                if base_style is not None:
                    widget_style = base_style + override
                    if widget.styleSheet() != widget_style:
                        widget.setStyleSheet(widget_style)
                set_skin = getattr(widget, "set_skin", None)
                if callable(set_skin):
                    set_skin(ui._window_skin)
            self._race_effects.apply_skin(ui._window_skin)
            self._race_effects.set_motion_enabled(ui._window_animations)
            panels = [*self._companion_page.overlays.values(), self._companion_page.ghost_page.panel,
                      self._companion_page.session_panel]
            for panel in panels:
                panel.set_appearance(ui._window_skin, ui._window_animations)

        def _window_appearance_changed(self, skin, animations):
            from .race_visuals import normalize_skin
            previous = (ui._window_skin, ui._window_animations)
            requested = (normalize_skin(skin), animations is True)
            if requested == previous:
                return
            try:
                if ui._on_window_appearance:
                    ui._on_window_appearance(*requested)
            except Exception:
                log.exception("gui_window_appearance_save_failed")
                self._companion_page.set_appearance(*previous)
                self._companion_page.set_appearance_notice("Couldn't save appearance. Your previous skin and animation choice are unchanged. Try again.")
                return
            ui._window_skin, ui._window_animations = requested
            self._companion_page.set_appearance_notice("")
            self._apply_window_appearance()
            self._checkin_host.set_skin(ui._window_skin)

        def _update_responsive_chrome(self):
            narrow = self.width() < 900
            companion = self._stack.currentWidget() is self._companion_page
            sidebar = not companion and not narrow
            self._sidebar.setVisible(sidebar)
            # The sidebar is the navigation on agent pages; the back / Home / breadcrumb bar is for
            # the windows where it is hidden.
            self._agent_toolbar.setVisible(not companion and not sidebar)
            self._agent_edition.setVisible(not narrow)
            self._agent_version.setVisible(not narrow)
            columns = 2 if narrow else 4
            if getattr(self, "_stats_columns", None) != columns:
                self._stats_columns = columns
                for column in range(4):
                    self._stats_layout.setColumnStretch(column, 1 if column < columns else 0)
                for index, card in enumerate(self._stat_cards):
                    self._stats_layout.removeWidget(card["frame"])
                    self._stats_layout.addWidget(card["frame"], index // columns, index % columns)

        def _apply_window_chrome(self):
            compact = self._compact_window_active()
            companion = self._stack.currentWidget() is self._companion_page
            for surface in (self, self.centralWidget(), self._agent_frame, self._agent_display, self._stack):
                if surface.property("textOverlay") != compact:
                    surface.setProperty("textOverlay", compact)
                    surface.style().unpolish(surface)
                    surface.style().polish(surface)
                    surface.update()
            self._update_responsive_chrome()
            self._agent_brandbar.setVisible(not companion)
            self._outer_layout.setContentsMargins(*((0, 0, 0, 0) if companion else (10, 10, 10, 10)))
            self._frame_layout.setContentsMargins(*((0, 0, 0, 0) if companion else (14, 12, 14, 14)))
            self._frame_layout.setSpacing(0 if companion else 10)
            self._agent_body.setSpacing(0 if companion else 12)
            for widget in (self._agent_frame, self._agent_display):
                if widget.property("companion") != companion:
                    widget.setProperty("companion", companion)
                    widget.style().unpolish(widget)
                    widget.style().polish(widget)
                    widget.update()
            effects = getattr(self, "_race_effects", None)
            if effects is not None:
                effects.set_frame_target(self._companion_page.compact_card if compact else self._companion_page.console if companion else self._agent_frame)
            if compact:
                self._stack.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Ignored)
            else:
                self._stack.setSizePolicy(self._normal_stack_policy)
            from .window_sizes import minimum_window_size
            minimum = minimum_window_size("compact" if compact else "standard")
            screen = self._window_size_screen()
            if screen is not None:
                available = screen.availableGeometry()
                frame = self._window_frame_size()
                self.setMinimumSize(min(minimum[0], max(1, available.width() - frame[0])), min(minimum[1], max(1, available.height() - frame[1])))
            else:
                self.setMinimumSize(*minimum)
            self._coalesce_compact_opponent()
            if hasattr(self, "_overlay_input"):
                self._overlay_input.refresh()

        def _fit_current_window_to_screen(self):
            screen = self._window_size_screen()
            if screen is None or self.isMaximized() or self.isMinimized():
                return
            available = screen.availableGeometry()
            frame = self._window_frame_size()
            width = min(self.width(), max(1, available.width() - frame[0]))
            height = min(self.height(), max(1, available.height() - frame[1]))
            self.resize(width, height)
            position = self.frameGeometry().topLeft()
            left = min(max(position.x(), available.x()), available.x() + max(0, available.width() - width - frame[0]))
            top = min(max(position.y(), available.y()), available.y() + max(0, available.height() - height - frame[1]))
            self.move(left, top)

        def _update_window_size_label(self):
            from .window_sizes import window_size_label
            page = getattr(self, "_companion_page", None)
            screen = self._window_size_screen()
            if page is None or screen is None:
                return
            page.set_window_size_label(window_size_label(
                (self.width(), self.height()), available=screen.availableGeometry().getRect(),
                frame=self._window_frame_size(), layout=self._window_information_layout,
                maximized=self.isMaximized(),
            ))

        def _set_window_size(self, name):
            from .window_sizes import WINDOW_SIZE_PRESETS, fit_window_preset
            preset = next((item for item in WINDOW_SIZE_PRESETS if item[0] == name or item[1] == name), None)
            if preset is None:
                return False
            screen = self._window_size_screen()
            if screen is None:
                return False
            previous_area = self.width() * self.height()
            level = preset[1]
            try:
                if ui._on_window_information_layout:
                    ui._on_window_information_layout(level)
            except Exception:
                log.exception("gui_window_information_layout_save_failed")
                self._companion_page.set_window_size_notice("Couldn't save this layout. Your current size and information layout are unchanged. Try again.")
                self._update_window_size_label()
                return False
            ui._window_information_layout = level
            self._window_information_layout = level
            self._companion_page.set_window_size_notice("")
            if hasattr(self._companion_page, "set_density"):
                self._companion_page.set_density(level)
            if level == "compact":
                self._go_to_page("companion")
            self._apply_window_chrome()
            if preset[2] is None:
                self.showMaximized()
            else:
                if self.isMaximized() or self.isMinimized() or self.isFullScreen():
                    self.showNormal()
                available = screen.availableGeometry()
                frame = self._window_frame_size()
                position = self.frameGeometry().topLeft()
                left, top, width, height = fit_window_preset(
                    preset[0], available.getRect(), position=(position.x(), position.y()), frame=frame,
                )
                self.resize(width, height)
                self.move(left, top)
            self._update_window_size_label()
            QtCore.QTimer.singleShot(0, self._update_window_size_label)
            self._schedule_window_state()
            if self.isVisible() and level != "compact" and self.width() * self.height() > previous_area:
                self._race_effects.play_expand()
            return True

        def _restore_window_state(self):
            from .build_checkin_window import clamp_card_position, screen_rects
            from .window_sizes import LEGACY_STANDARD_SIZE, fit_window_preset, minimum_window_size
            key = "companion" if self._window_information_layout == "compact" else self._preferred_paired_page() if self._paired else "dashboard"
            self._go_to_page(key)
            restored = bool(ui._window_geometry) and self.restoreGeometry(
                QtCore.QByteArray.fromBase64(ui._window_geometry.encode("ascii"))
            )
            if restored and self._compact_window_active() and self.width() <= 360 and self.height() in {68, 78}:
                self.resize(420, 44)
            screens = QtWidgets.QApplication.screens()
            if screens:
                rects = screen_rects(screens)
                frame = self.frameGeometry()
                point = clamp_card_position((frame.x(), frame.y()), (frame.width(), frame.height()), rects, min_visible=120)
                target = QtWidgets.QApplication.primaryScreen().availableGeometry()
                if point is not None:
                    target = next((screen.availableGeometry() for screen in screens if screen.availableGeometry().contains(QtCore.QPoint(*point))), target)
                minimum = minimum_window_size("compact" if self._compact_window_active() else "standard")
                frame_size = self._window_frame_size()
                self.setMinimumSize(min(minimum[0], max(1, target.width() - frame_size[0])), min(minimum[1], max(1, target.height() - frame_size[1])))
                fresh_companion = not restored and key == "companion"
                legacy_standard = (
                    restored and not self.isMaximized() and not self.isFullScreen()
                    and self.size().toTuple() == LEGACY_STANDARD_SIZE
                )
                if self._window_information_layout == "standard" and (fresh_companion or legacy_standard):
                    left, top, width, height = fit_window_preset(
                        "Standard", target.getRect(), position=point or (target.x(), target.y()), frame=frame_size,
                    )
                    self.resize(width, height)
                    point = (left, top)
                    if fresh_companion:
                        point = (target.x() + (target.width() - width - frame_size[0]) // 2,
                                 target.y() + (target.height() - height - frame_size[1]) // 2)
                elif point is None:
                    self.resize(min(960, target.width()), min(640, target.height()))
                    point = (target.x() + (target.width() - self.width()) // 2, target.y() + (target.height() - self.height()) // 2)
                else:
                    self.resize(min(self.width(), max(1, target.width() - frame_size[0])), min(self.height(), max(1, target.height() - frame_size[1])))
                self.move(*point)
            self._update_window_size_label()

        def _click_save_settings(self) -> None:
            if self._settings_save_pending:
                return
            if not self._validate_api_address():
                self._show_settings_toast("Fix the API address before saving.", "error")
                self._settings_advanced.setChecked(True)
                self._api_input.setFocus()
                return
            api_base = self._api_input.text().strip().rstrip("/")
            loaded_api, loaded_log, loaded_parse = self._loaded_restart_values
            changed = []
            if self._log_combo.currentText() != loaded_log:
                changed.append("Log level")
            if int(self._concurrency_slider.value()) != loaded_parse:
                changed.append("Import speed")
            if api_base != loaded_api:
                changed.append("API address")
            fields = (", ".join(changed[:-1]) + " and " + changed[-1]) if len(changed) > 1 else "".join(changed)
            self._settings_restart_notice = f" {fields} {'changes' if len(changed) == 1 else 'change'} after you restart SC2 Tools." if fields else ""
            folders: List[Path] = []
            for i in range(self._folder_list.count()):
                raw = self._folder_list.item(i).text().strip()
                if raw:
                    folders.append(Path(raw))
            preset = self._filter_combo.currentData() or "all"
            since_iso: Optional[str] = None
            until_iso: Optional[str] = None
            if preset == "custom":
                since_iso = self._filter_since.date().toString(SYNC_DATE_FORMAT)
                until_iso = self._filter_until.date().toString(SYNC_DATE_FORMAT)
            elif preset == "since_setup":
                since_iso = ui._initial_settings.sync_filter_since
            # Upload concurrency comes from the QButtonGroup's
            # ``checkedId()`` (1 or 2). Falls back to whatever we
            # last saved if no button is checked — should never
            # happen because the group is exclusive and we set a
            # default in __init__, but defensive coding keeps Save
            # Settings from blowing up if Qt ever returns -1.
            checked_upload_conc = self._upload_conc_group.checkedId()
            if checked_upload_conc <= 0:
                checked_upload_conc = self._upload_conc_last_saved
            handle_origin = self._handle_edit_origin
            obs_operation, obs_revision, obs_password = self._obs_candidate()
            if obs_operation != "keep" and not self._obs_form_current(obs_revision, self._obs_form_serial):
                self._show_settings_toast("Saved OBS credentials changed. Re-enter the password before saving.", "error")
                return
            payload = SettingsPayload(
                player_handle_origin=handle_origin,
                background_import_speed=self._speed_combo.currentData(),
                pause_history_in_game=self._pause_history_check.isChecked(),
                pause_on_battery=self._battery_check.isChecked(),
                api_base=api_base if api_base != self._saved_api_base else None,
                log_level=self._log_combo.currentText(),
                replay_folders=folders,
                replay_folders_removed=[
                    Path(raw) for raw in self._folders_removed
                ],
                replay_folder=folders[0] if folders else None,
                autostart_enabled=self._autostart_check.isChecked(),
                start_minimized=self._minimized_check.isChecked(),
                notify_every_game=self._notifications_combo.currentData() == "all",
                notify_milestones=self._milestones_check.isChecked(),
                notify_weekly_report=self._weekly_report_check.isChecked(),
                notifications_muted=self._notifications_combo.currentData() == "off",
                close_to_tray=self._close_behavior_combo.currentData() is True,
                auto_update_enabled=self._autoupdate_check.isChecked(),
                replay_capture_enabled=self._replay_capture_last_saved,
                player_handle=(self._handle_input.text().strip() if self._handle_input.isModified()
                               and (ui._settings_identity_provider is None or
                                    (handle_origin is not None and handle_origin[0] == self._user_id)) else None),
                parse_concurrency=int(self._concurrency_slider.value()),
                upload_concurrency=checked_upload_conc,
                upload_batch_size=int(self._upload_batch_slider.value()),
                sync_filter_preset=preset,
                sync_filter_since=since_iso,
                sync_filter_until=until_iso,
                obs_scene_switch_enabled=self._obs_enable_check.isChecked(),
                obs_host=self._obs_host_input.text().strip() or "127.0.0.1",
                obs_port=int(self._obs_port_input.value()),
                obs_password=obs_password,
                obs_password_intent=obs_operation,
                obs_credential_revision=obs_revision,
                obs_scene_map=self._obs_scene_map_from_form(),
                obs_switch_debounce_sec=float(
                    self._obs_debounce_spin.value(),
                ),
                obs_switch_on_replays=self._obs_replay_check.isChecked(),
                obs_website_add_enabled=self._obs_website_add_check.isChecked(),
            )
            context = dict(api_base=api_base, preset=preset, since_iso=since_iso,
                           until_iso=until_iso, removals=self._folders_removed,
                           dirty=self._folders_dirty, close_to_tray=payload.close_to_tray)
            self._folders_removed = []
            self._folders_dirty = False
            self._save_ack = False
            self._settings_save_pending = True
            self._settings_page.setEnabled(False)
            self._save_settings_btn.setText("Saving…")
            self._show_settings_toast("Saving settings…")
            self._settings_toast_timer.stop()
            self._refresh_controls()

            def persist():
                error = None
                try:
                    ui._on_save_settings(payload)
                except Exception:  # noqa: BLE001
                    log.warning("gui_save_settings_unavailable")
                    error = "The settings write did not finish. Restart the app if this continues."
                try:
                    signals.settingsSaveDone.emit(context, error)
                except RuntimeError:
                    # The durable write still finishes if the window quits.
                    log.debug("settings_save_finished_after_window_closed")

            # Keep this short-lived persistence worker alive through Quit so a
            # completed Save cannot silently lose its atomic state commit.
            threading.Thread(target=persist, name="sc2tools-settings-save", daemon=False).start()

        def _on_handle_edited(self, _text):
            self._handle_edit_origin = ui._settings_identity_provider() if ui._settings_identity_provider else None

        def _on_settings_save_done(self, context, error):
            self._settings_save_pending = False
            self._settings_page.setEnabled(True)
            self._game_dashboard.season.setEnabled(True)
            self._save_settings_btn.setText("Save (Ctrl+S)")
            if error:
                self._folders_removed = context["removals"]
                self._folders_dirty = context["dirty"]
                self._show_settings_toast(f"Couldn't save settings: {error}", "error")
            else:
                self._obs_password_input.clear()
                self._obs_clear_password.blockSignals(True)
                self._obs_clear_password.setChecked(False)
                self._obs_clear_password.blockSignals(False)
                self._obs_password_operation = "keep"
                self._obs_edit_revision = None
                self._obs_connection_edited()
                self._refresh_obs_credential_status()
                self._saved_api_base = context["api_base"]
                self._handle_input.setModified(False)
                preset = context["preset"]
                if context.get("externalFilter"):
                    self._filter_combo.setCurrentIndex(self._filter_combo.findData(preset))
                self._active_filter_label = self._compute_filter_label(
                    preset=None if preset == "all" else preset,
                    since_iso=context["since_iso"], until_iso=context["until_iso"],
                )
                if not self._save_ack:
                    self._show_settings_toast("Saved." + self._settings_restart_notice, "success")
            if not error:
                self._settings_draft.commit()
                self._close_to_tray_last_saved = context["close_to_tray"]
                self._settings_restart_button.setVisible(bool(self._settings_restart_notice))
            self._refresh_settings_draft()
            self._refresh_controls()

        def _refresh_capture_notice(self) -> None:
            self._replay_capture_notice.setVisible(
                self._replay_capture_last_saved,
            )

        def _instant_feedback(self):
            feedback = QtWidgets.QLabel("Applies instantly")
            feedback.setObjectName("muted")
            feedback.setWordWrap(True)
            return feedback

        def _toggle_replay_capture(self, enabled: bool) -> None:
            desired = bool(enabled)
            if desired == self._replay_capture_last_saved:
                return
            if desired:
                answer = QtWidgets.QMessageBox.warning(
                    self,
                    "Enable automatic replay capture?",
                    "The agent will automatically record new "
                    "replays with StarCraft II in the background on this PC. "
                    "It can use substantial CPU for several minutes per replay and slow "
                    "down your game or stream.\n\n"
                    "Saved recordings can be reused without running "
                    "StarCraft II again. You can turn this setting off at "
                    "any time to stop automatic capture.\n\nEnable this feature?",
                    QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No,
                    QtWidgets.QMessageBox.No,
                )
                if answer != QtWidgets.QMessageBox.Yes:
                    self._replay_capture_check.blockSignals(True)
                    self._replay_capture_check.setChecked(False)
                    self._replay_capture_check.blockSignals(False)
                    return
            try:
                ui._on_save_settings(SettingsPayload(
                    replay_capture_enabled=desired, show_summary=False,
                ))
            except Exception:  # noqa: BLE001
                log.warning("gui_replay_capture_toggle_failed")
                self._replay_capture_check.blockSignals(True)
                self._replay_capture_check.setChecked(
                    self._replay_capture_last_saved,
                )
                self._replay_capture_check.blockSignals(False)
                self._replay_capture_feedback.setText("Couldn't save replay capture. Try again.")
                return
            self._replay_capture_last_saved = desired
            self._refresh_capture_notice()
            self._replay_capture_feedback.setText(
                "Applied instantly · automatic replay capture on" if desired
                else "Applied instantly · automatic replay capture off",
            )

        def _toggle_obs_scene_switch(self, enabled: bool) -> None:
            """Persist and hot-apply the OBS master gate immediately."""
            desired = bool(enabled)
            if desired == self._obs_enable_last_saved:
                return
            try:
                # A partial payload changes only the gate. Connection fields,
                # scene mappings, and other unsaved form edits remain drafts.
                ui._on_save_settings(SettingsPayload(
                    obs_scene_switch_enabled=desired, show_summary=False,
                ))
            except Exception:  # noqa: BLE001
                log.warning("gui_obs_scene_toggle_failed")
                self._obs_enable_check.blockSignals(True)
                self._obs_enable_check.setChecked(
                    self._obs_enable_last_saved,
                )
                self._obs_enable_check.blockSignals(False)
                self._obs_toggle_feedback.setText("Couldn't save automatic scene switching. Try again.")
                return
            self._obs_enable_last_saved = desired
            self._obs_toggle_feedback.setText(
                "Applied instantly · automatic scene switching on" if desired
                else "Applied instantly · automatic scene switching off",
            )

        def _copy_pairing_code(self) -> None:
            code = self._pairing_code_label.text()
            if not code or "-" in code and len(set(code)) <= 1:
                return
            QtWidgets.QApplication.clipboard().setText(code)
            # Confirm on the button itself — the status-card line is
            # in a different card and easy to miss mid-pairing.
            self._copy_btn.setText("Copied ✓")
            QtCore.QTimer.singleShot(
                2000, lambda: self._copy_btn.setText("Copy code"),
            )

        def _open_pairing_page(self) -> None:
            try:
                self._pairing_card.act()
            except Exception:  # noqa: BLE001
                log.exception("gui_open_pairing_failed")

        def _open_dashboard(self) -> None:
            try:
                webbrowser.open(ui._dashboard_url, new=2)
            except Exception:  # noqa: BLE001
                log.exception("gui_open_dashboard_failed")

        def _open_log_folder(self) -> None:
            _open_path_in_explorer(ui._log_dir)

        def _add_folder_row(self) -> None:
            self._click_choose_folder()

        def _remove_folder_rows(self) -> None:
            previous = [self._folder_list.item(i).text() for i in range(self._folder_list.count())]
            removed = [item.text() for item in self._folder_list.selectedItems()]
            if not removed:
                return
            paths = [raw for raw in previous if raw not in removed]
            self._folder_removed_instant.update(removed)
            generation = self._folder_generation
            self._folder_undo_token = ui._on_save_settings(SettingsPayload(replay_folders=[Path(raw) for raw in paths],
                                                replay_folders_removed=[Path(raw) for raw in removed]))
            if generation == self._folder_generation:
                self._sync_folder_list_widget(paths)
            self._folders_dirty = False
            self._show_folder_undo(previous)
            self._show_settings_toast("Replay folders removed. You can undo this change.", "success")

        def _auto_detect_folders(self) -> None:
            """Actively scan the StarCraft II Accounts tree and populate
            the list with every Replays/Multiplayer dir we find.

            Previously this just cleared the list and relied on the
            runner doing auto-discovery on the next start — but the
            user couldn't *see* what was about to be watched, and if
            the rediscovery picked up extra (or missed) folders they'd
            only find out by relaunching. Doing the scan inline here
            is fast (just a couple of iterdir calls), and the result
            is dropped straight into the list widget so the user can
            review and Save.
            """
            from .. import replay_finder

            roots = replay_finder.find_all_replays_roots()
            if not roots:
                QtWidgets.QMessageBox.information(
                    self,
                    "Auto-detect",
                    "Couldn't find a StarCraft II Accounts folder. "
                    "Pick one manually with the Add folder… button.",
                )
                return
            multi = replay_finder.all_multiplayer_dirs_anywhere()
            # Final fallback: if no Multiplayer subdirs exist yet
            # (brand-new SC2 install with no replays played), watch
            # every detected Accounts root so they get picked up the
            # moment SC2 writes its first replay.
            if not multi:
                multi = list(roots)
            # Preserve any user-added folders that the auto-scan didn't
            # find — they may be on a removable drive that's currently
            # disconnected, or a custom path the user wants kept.
            existing: list[str] = []
            existing_keys: set[str] = set()
            for i in range(self._folder_list.count()):
                raw = self._folder_list.item(i).text().strip()
                if not raw:
                    continue
                try:
                    key = str(Path(raw).resolve())
                except OSError:
                    key = raw
                if key in existing_keys:
                    continue
                existing_keys.add(key)
                existing.append(raw)

            new_entries: list[str] = []
            for mp in multi:
                try:
                    key = str(mp.resolve())
                except OSError:
                    key = str(mp)
                if key in existing_keys:
                    continue
                existing_keys.add(key)
                new_entries.append(str(mp))

            # If neither the existing list nor the scan found anything,
            # fall back to the detected Accounts roots so the user has a
            # place to start. (This path previously referenced an
            # undefined variable and crashed the button on brand-new
            # SC2 installs with no replays yet.)
            if not existing and not new_entries:
                new_entries.extend(str(r) for r in roots)

            combined = existing + new_entries
            self._folder_list.clear()
            for entry in combined:
                self._folder_list.addItem(entry)

            self._folder_rows.render()
            self._folder_removed_instant.difference_update(new_entries)
            if new_entries:
                self._folder_undo_token=ui._on_save_settings(SettingsPayload(replay_folders=[Path(raw) for raw in combined]))
                self._folders_dirty = False
                self._show_folder_undo(existing)
                self._show_settings_toast(
                    f"Auto-detect added {len(new_entries)} folder"
                    f"{'s' if len(new_entries) != 1 else ''}.", "success")
            else:
                self._show_settings_toast(
                    "Auto-detect: no new folders found",
                )

        def _reveal_replay(
            self, item: "QtWidgets.QTableWidgetItem",
        ) -> None:
            row = item.row()
            name_item = self._recent_table.item(row, 1)
            if not name_item:
                return
            name = name_item.text()
            if not name:
                return
            # The recent list stores filenames, not full paths, so we
            # probe every watched folder — the previous folder[0]-only
            # lookup opened the wrong folder for multi-region players
            # whose replay came from the second or third entry.
            for folder in ui._replay_folders or []:
                try:
                    if (Path(folder) / name).exists():
                        _open_path_in_explorer(Path(folder))
                        return
                except OSError:
                    continue
            if ui._replay_folders:
                _open_path_in_explorer(ui._replay_folders[0])

        # ---- close behaviour ----

        _really_quit = False

        def closeEvent(self, event) -> None:  # noqa: N802 — Qt API
            # Default behaviour: hide-to-tray. Quitting only happens
            # through the tray's Quit action (which calls
            # signals.quitRequested).
            self._help_page.leave()
            self._save_window_state()
            self._window_state_timer.stop()
            if self._really_quit:
                event.accept()
                return
            if not self._close_to_tray_last_saved:
                if self._stack.currentIndex() == self._PAGE_KEYS.index("settings") and not self._can_leave_settings():
                    event.ignore()
                    return
                event.accept()
                ui._on_quit()
                return
            if not ui._tray_available:
                policy = ui._close_without_tray
                if policy is None:
                    dialog = QtWidgets.QMessageBox(self)
                    dialog.setWindowTitle("Close SC2 Tools")
                    dialog.setText("No tray icon is available. Quit SC2 Tools or minimize the window?")
                    quit_button = dialog.addButton("Quit", QtWidgets.QMessageBox.AcceptRole)
                    minimize = dialog.addButton("Minimize", QtWidgets.QMessageBox.RejectRole)
                    dialog.setDefaultButton(minimize)
                    dialog.exec()
                    policy = "quit" if dialog.clickedButton() is quit_button else "minimize"
                    ui._close_without_tray = policy
                    ui._on_close_policy(policy)
                if policy == "quit":
                    event.accept()
                    ui._on_quit()
                else:
                    event.ignore()
                    self.showMinimized()
                return
            if not ui._tray_hint_shown:
                ui._tray_hint_shown = True
                ui._on_tray_hint()
            event.ignore()
            self.hide()

        # ---- refresh helpers ----

        def _on_phase(self, phase, detail=""):
            if phase == "boot_error":
                self._boot_detail = detail

        def _on_analyzer_probe(self, ok, diag):
            self._analyzer_diag = diag

        def _on_paused(self, paused, until=0):
            self._paused = paused
            self._pause_btn.setText("Resume syncing" if paused else "Pause syncing")
            self._request_stats_refresh()

        def _show_transient_notice(self, message):
            self._transient_notice.setText(message)
            self._transient_notice.setVisible(bool(message))
            self._transient_timer.start(8000)

        def _refresh_controls(self):
            """While unpaired, hide the totals and lock Pause, Re-sync and Add folder; a pending save locks them too."""
            unpaired = not self._paired
            if unpaired and self._resync_status:
                self._clear_resync()
            self._stats_row.setVisible(not unpaired)
            self._game_dashboard.set_details_visible(not unpaired)
            for button in (self._pause_btn, self._choose_btn):
                button.setEnabled(not unpaired and not self._settings_save_pending)
            can_resync = not (unpaired or self._settings_save_pending or self._resync_status.get("phase") in RESYNC_ACTIVE)
            self._resync_btn.setEnabled(can_resync)
            self._replay_archive_button.setEnabled(can_resync)

        # ---- status card: health snapshots ----

        def _paint_health(self):
            """Paint the newest snapshot, however many signals were queued for it."""
            snapshot = ui._take_health()
            if snapshot is not None:
                self._render_health(snapshot)

        def _render_health(self, snapshot):
            self._health_view.apply(snapshot)
            self._status_copy.setVisible(snapshot.level == "error")
            full = f"● {snapshot.headline}"
            problems = [row.sentence for row in snapshot.rows if row.level in ("warn", "error")]
            self._sidebar_status.setToolTip("\n".join([full, *problems]))
            self._sidebar_status_button.setAccessibleName(f"Agent status: {snapshot.headline}. Open dashboard")
            self._sidebar_status_dot.setStyleSheet("color: " + _STATUS_TONES.get(snapshot.level, palette.GREY))
            uploads = next((row.sentence for row in snapshot.rows if row.id == "uploads"), "")
            self._sidebar_status_detail.setVisible(bool(uploads))
            for label, text in ((self._sidebar_status, snapshot.headline), (self._sidebar_status_detail, uploads)):
                width = max(label.width(), theme.SIDEBAR_WIDTH - 110)
                label.setText(label.fontMetrics().elidedText(text, QtCore.Qt.ElideRight, width))

        def _health_actions(self):
            return {
                "link_pc": self._link_pc,
                "finish_setup": self._reopen_first_run,
                "retry_now": ui._on_sync_retry,
                "add_folder": self._click_choose_folder,
                "set_player_name": self._focus_player_name,
                "resume": self._resume_sync,
                "open_obs_settings": lambda: self._open_settings_at(self._obs_card),
                "restart_agent": self._confirm_restart,
                "copy_details": self._copy_status_details,
                "open_log": lambda: self.show_log("errors"),
            }

        def _run_health_action(self, action):
            try:
                self._health_actions()[action]()
            except Exception:  # noqa: BLE001 - a failing action must not break the card
                log.exception("gui_health_action_failed action=%s", action)

        def _open_row_help(self, row):
            """A row's own "?": the connection hold it explains, or why a game didn't arrive."""
            if row.help_slug == SYNC_HELP:
                kind = self._connection_kind
                self._open_help("desktop-app-sync-problems", "" if kind == "online" else kind.replace("_", "-"))
            elif row.help_slug == GAMES_HELP:
                self._open_help("my-game-didnt-show-up")

        def _health_row_tooltip(self, row):
            """The folders row lists the watched paths on hover."""
            return "\n".join(str(path) for path in ui._replay_folders) if row.id == "folders" else ""

        def _link_pc(self):
            """The pairing card knows the next linking step; otherwise start Link again."""
            card = self._pairing_card
            if not card.isHidden() and card.primary.isEnabled():
                card.act()
            else:
                ui._on_link_again()

        def _resume_sync(self):
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            ui._on_pause(False)

        def _focus_player_name(self):
            self._open_settings_at(self._handle_input)
            self._handle_input.setFocus()
            self._handle_input.selectAll()

        def _open_settings_at(self, widget):
            """Settings is one long scroll area: open it with ``widget`` near the top."""
            self._go_to_page("settings")
            scroll = self._settings_scroll
            # Deferred until the page switch is laid out, so the offset is real.
            QtCore.QTimer.singleShot(0, self, lambda: scroll.verticalScrollBar().setValue(
                max(0, widget.mapTo(scroll.widget(), QtCore.QPoint(0, 0)).y() - 12)))

        def _confirm_restart(self):
            if self._settings_save_pending:
                self._show_transient_notice("Wait for the settings save to finish, then try again.")
                return
            answer = QtWidgets.QMessageBox.question(
                self,
                "Restart SC2 Tools?",
                "SC2 Tools will close and start again. This takes a few seconds.",
                QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No,
                QtWidgets.QMessageBox.No,
            )
            if answer == QtWidgets.QMessageBox.Yes:
                ui._on_restart_agent()

        def _copy_status_details(self):
            if ui._support_service is None or ui._support_service.busy:
                self._show_transient_notice("Support tools are unavailable or still finishing a task.")
                return
            self._help_page.start("copy")

        def _support_clipboard(self, text):
            clipboard = QtWidgets.QApplication.clipboard()
            clipboard.setText(text)
            return clipboard.text() == text

        def _support_busy_changed(self, busy):
            self._activity_log.support_copy_button.setEnabled(not busy and ui._support_service is not None)
            self._status_copy.setEnabled(not busy and ui._support_service is not None)

        def _paint_support(self):
            result = ui._take_support()
            service = ui._support_service
            if result is None:
                return
            if result.run_nonce != self._help_page.run_nonce:
                return
            if service is None or not service.is_current(result.run_nonce):
                self._help_page.clear()
                return
            try:
                self._help_page.accept(result)
                if result.kind == "copy" and self._help_page.intent == "copy" and service.is_current(result.run_nonce):
                    self._show_transient_notice(self._help_page.status.text())
            except Exception:
                self._help_page.clear()
                self._help_page.status.setText("Support output could not be shown. Try again.")

        def _compute_filter_label(
            self,
            *,
            preset: Optional[str],
            since_iso: Optional[str],
            until_iso: Optional[str],
        ) -> str:
            """Resolve the user-friendly label for an active filter,
            or an empty string when the filter is fully open. Imported
            lazily so the GUI module stays cheap to import on a
            no-Qt install."""
            from .. import sync_filter as sf
            f = sf.SyncFilter.from_state(
                preset=preset,
                since_iso=since_iso,
                until_iso=until_iso,
            )
            if not f.is_active():
                return ""
            return f.short_label()

        def _refresh_pairing_card(self) -> None:
            # Hide the whole pairing card once we're paired so the
            # dashboard's hero spot is freed up for the live stats.
            if not self._paired:
                self._pairing_card.show()
            elif self._pairing_card.kind != "paired":
                self._pairing_card.hide()

        def _request_stats_refresh(self):
            if not self._stats_refresh_timer.isActive():
                self._stats_refresh_timer.start()

        def _refresh_stats(self) -> None:
            # Re-query on every repaint so a mid-session Re-sync (which
            # wipes the uploaded cursor) is reflected without waiting
            # for the next upload to land.
            if not ui._recent_games_enabled:
                self._uploaded_count = self._query_synced_count(default=self._uploaded_count)
            self._paint_stats()

        def _paint_stats(self):
            from .recent_games import relative_time
            if ui._recent_games_enabled:
                facts = self._history_facts
                self._stat_synced["value"].setText(str(facts.get("synced", 0)) if facts is not None else "…")
                self._stat_synced["label"].setText(f"Synced · +{facts.get('syncedToday', 0)} today" if facts else "Synced")
                self._stat_last["value"].setText(relative_time(facts.get("lastUploadAt")) if facts and facts.get("lastUploadAt") else "—")
                self._stat_failed["value"].setText(str(facts.get("failed24h", 0)) if facts else "0")
                remaining = max(0, int(self._import_progress.get("remaining", 0)))
                waiting = max(self._pending_count, remaining)
                unknown = self._import_progress.get("phase") == "scanning" and not self._import_progress.get("inventoryKnown")
                self._stat_queued["value"].setText("…" if unknown else str(waiting))
                self._game_dashboard.set_progress(self._import_progress, paused=self._paused, connection=self._connection_kind)
                return
            self._stat_synced["value"].setText(str(self._uploaded_count))
            self._stat_queued["value"].setText(str(self._pending_count))
            if self._last_upload:
                _, ts = self._last_upload
                self._stat_last["value"].setText(ts.strftime("%H:%M:%S"))
            else:
                self._stat_last["value"].setText("—")

        def _insert_recent(self, record):
            ts, name, ok, detail = record
            self._recent_widget.append({"path": name, "status": "uploaded" if ok else "problem",
                "errorTitle": (detail if isinstance(detail, str) else detail.title) if not ok else "",
                "errorKind": getattr(detail, "help_anchor", "rejected"),
                "updatedAt": ts.astimezone().isoformat(), "error": getattr(detail, "detail", str(detail)) if not ok else ""})

        def _refresh_recent(self) -> None:
            self._recent_widget.refresh_counts()

        def _populate_settings(self) -> None:
            initial = ui._initial_settings
            self._populate_obs_settings(initial)
            if initial.api_base:
                self._api_input.setText(initial.api_base)
            self._handle_input.setText(initial.player_handle or "")
            self._handle_input.setModified(False)
            if initial.parse_concurrency:
                # Clamp into the slider's [1, cpu_max] range so a state
                # file from a different machine (e.g. user copied their
                # profile from a 16-core box to a 4-core laptop) doesn't
                # leave the slider out of bounds.
                cur = int(initial.parse_concurrency)
                cur = max(
                    self._concurrency_slider.minimum(),
                    min(self._concurrency_slider.maximum(), cur),
                )
                self._concurrency_slider.setValue(cur)
            if initial.upload_concurrency:
                # Map the persisted/effective value (which can be
                # 1..UPLOAD_CONCURRENCY_USEFUL_MAX from the env var
                # path) onto the UI's 1-or-2 button group. Anything
                # >=2 lights the "2" button — we don't expose 3/4
                # in the UI even when the env var pushes higher
                # because the Settings tab is for typical users.
                desired = int(initial.upload_concurrency)
                ui_value = 1 if desired <= 1 else 2
                btn = self._upload_conc_buttons.get(ui_value)
                if btn is not None:
                    btn.setChecked(True)
                # Sync the no-op-click guard to the value we just
                # painted so the user clicking that same button
                # doesn't trigger a redundant save.
                self._upload_conc_last_saved = ui_value
            if initial.upload_batch_size:
                cur = int(initial.upload_batch_size)
                cur = max(
                    self._upload_batch_slider.minimum(),
                    min(self._upload_batch_slider.maximum(), cur),
                )
                self._upload_batch_slider.setValue(cur)
            if initial.log_level:
                idx = self._log_combo.findText(
                    initial.log_level, QtCore.Qt.MatchFixedString,
                )
                if idx >= 0:
                    self._log_combo.setCurrentIndex(idx)
            # Folder list seed order:
            #   1. Settings payload's explicit list (user-saved override)
            #   2. Settings payload's legacy single folder (forward-migrated)
            #   3. Currently watched folders surfaced by the runner
            seeded: List[str] = []
            if initial.replay_folders:
                seeded = [str(p) for p in initial.replay_folders]
            elif initial.replay_folder:
                seeded = [str(initial.replay_folder)]
            elif ui._replay_folders:
                seeded = [str(p) for p in ui._replay_folders]
            self._sync_folder_list_widget(seeded)
            from ..game_activity import background_workers
            self._concurrency_slider.setValue(background_workers(self._speed_combo.currentData(),_PARSE_CONCURRENCY_USEFUL_MAX))
            self._autostart_check.setChecked(
                bool(initial.autostart_enabled),
            )
            self._minimized_check.setChecked(
                bool(initial.start_minimized),
            )
            notification_mode = "off" if initial.notifications_muted else "all" if initial.notify_every_game else "important"
            self._notifications_combo.setCurrentIndex(self._notifications_combo.findData(notification_mode))
            self._milestones_check.setChecked(initial.notify_milestones is True)
            self._weekly_report_check.setChecked(initial.notify_weekly_report is True)
            self._close_to_tray_last_saved = initial.close_to_tray is not False
            self._close_behavior_combo.setCurrentIndex(self._close_behavior_combo.findData(self._close_to_tray_last_saved))
            # Default ON when the runner didn't say otherwise — matches
            # the state field's default so a fresh install reads true.
            self._autoupdate_check.setChecked(
                initial.auto_update_enabled is not False,
            )
            self._replay_capture_check.setChecked(
                initial.replay_capture_enabled is True,
            )
            # Date-range filter — match the saved preset id back to the
            # combo entry. Unknown values silently fall through to "All
            # time" (the same fallback SyncFilter applies on the agent
            # side), so a state file from a newer agent build that has
            # presets we don't know about doesn't crash the form.
            preset = initial.sync_filter_preset or "all"
            for idx in range(self._filter_combo.count()):
                if self._filter_combo.itemData(idx) == preset:
                    self._filter_combo.setCurrentIndex(idx)
                    break
            else:
                self._filter_combo.setCurrentIndex(0)
            if initial.sync_filter_since:
                qd = QtCore.QDate.fromString(
                    initial.sync_filter_since[:10], SYNC_DATE_FORMAT,
                )
                if qd.isValid():
                    self._filter_since.setDate(qd)
            if initial.sync_filter_until:
                qd = QtCore.QDate.fromString(
                    initial.sync_filter_until[:10], SYNC_DATE_FORMAT,
                )
                if qd.isValid():
                    self._filter_until.setDate(qd)

        # ---- log tail ----

        def _tail_log_now(self) -> None:
            self._activity_log.tail()

        def _render_log(self) -> None:
            self._activity_log.rebuild()

    return MainWindow()


# ---------------------------------------------------------------------
# Helpers shared with tray.py — mild duplication, but importing tray.py
# from here would couple two presentation layers we want independent.
# ---------------------------------------------------------------------


def _open_path_in_explorer(path: Path) -> None:
    """Open ``path`` in Explorer/Finder/the desktop file manager."""
    if not path:
        return
    if os.name == "nt":
        try:
            subprocess.Popen(["explorer", str(path)])  # noqa: S603,S607
        except Exception:  # noqa: BLE001
            log.exception("open_in_explorer_failed")
        return
    if sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])  # noqa: S603,S607
        return
    if shutil.which("xdg-open"):
        subprocess.Popen(["xdg-open", str(path)])  # noqa: S603,S607
        return
    if shutil.which("gio"):
        subprocess.Popen(["gio", "open", str(path)])  # noqa: S603,S607


def _matches_level(line: str, filter_label: str) -> bool:
    """Filter a log line by its embedded log level marker."""
    if filter_label == "All":
        return True
    levels = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
    minimums = {
        "INFO+": ["INFO", "WARNING", "ERROR", "CRITICAL"],
        "WARNING+": ["WARNING", "ERROR", "CRITICAL"],
        "ERROR only": ["ERROR", "CRITICAL"],
    }
    keep = minimums.get(filter_label, levels)
    # The agent's logging.Formatter writes "%(levelname)s" as the
    # second field after the timestamp, e.g.
    # "2026-05-04T20:00:00 INFO sc2tools_agent | …"
    parts = line.split(" ", 2)
    if len(parts) < 2:
        return True
    level = parts[1].strip()
    return level in keep


def _replay_archive_filter_block_message(
    active_filter_label: str,
) -> Optional[str]:
    """Explain why an archive backfill cannot run through a date filter."""
    label = str(active_filter_label or "").strip()
    if not label:
        return None
    return (
        f"Your saved replay filter is {label}. A filtered scan cannot archive "
        "your full replay library. In Settings, choose All time and click "
        "Save settings. Then open Maintenance and click Re-sync replay "
        "library again."
    )


__all__ = [
    "GuiUI",
    "SettingsPayload",
    "can_use_gui",
    "_replay_archive_filter_block_message",
]
