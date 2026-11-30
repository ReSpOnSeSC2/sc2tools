"""Save and launch authorized replay copies outside the synchronized library."""
from __future__ import annotations

import os
from pathlib import Path
import re
import tempfile
import threading
import time
from urllib.parse import quote, urlsplit

from .api_client import ApiClient, _ApiError
from .reanalysis import ItemFailure, stream_original
from .replay_finder import is_within, path_key, watch_later_folders, watched_replay_folders

_ID = re.compile(r"[0-9a-f]{24}")
_HANDLE = re.compile(r"[a-z0-9-]{1,64}")
_PUBLIC_REFERENCE = re.compile(r"r-[a-f0-9]{24}")
_PUBLIC_FILE = re.compile(r"/v1/public/replays/[a-z0-9-]{1,64}/r-[a-f0-9]{24}/file\?token=[0-9]{13}\.[A-Za-z0-9_-]{43}")
_UNSAFE_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_COMPLETED = {"saved", "not_found", "invalid_original"}


def replay_name(value: str, fallback: str = "SC2 Tools replay") -> str:
    stem = re.sub(r"\.sc2replay$", "", value, flags=re.IGNORECASE)
    cleaned = _UNSAFE_FILENAME.sub("-", stem).strip(" .")[:125].rstrip(" .")
    if not cleaned or re.fullmatch(r"(?i)con|prn|aux|nul|com[1-9]|lpt[1-9]", cleaned.split(".")[0]):
        return fallback
    return cleaned


def _valid_replay_target(raw) -> bool:
    if not isinstance(raw, dict) or set(raw) != {"id", "gameId", "handle"}:
        return False
    job_id, game_id, handle = raw["id"], raw["gameId"], raw["handle"]
    if not isinstance(job_id, str) or not _ID.fullmatch(job_id):
        return False
    if (not isinstance(game_id, str) or not 0 < len(game_id) <= 200
            or game_id != game_id.strip() or any(ord(char) < 32 or ord(char) == 127 for char in game_id)):
        return False
    return handle is None or (isinstance(handle, str) and _HANDLE.fullmatch(handle) is not None
                              and _PUBLIC_REFERENCE.fullmatch(game_id) is not None)


def filesystem_path(path: Path) -> Path:
    """Preserve long Windows paths for filesystem calls, including var-length replay names."""
    if os.name != "nt" or len(str(path)) < 240 or str(path).startswith("\\\\?\\"):
        return path
    native = str(path.absolute())
    return Path(("\\\\?\\UNC\\" + native[2:]) if native.startswith("\\\\") else "\\\\?\\" + native)


def inspect_replay(path: Path, *, load_level: int = 1):
    """Read StarCraft II's MPQ header and metadata before offering a file."""
    import sc2reader
    try:
        replay = sc2reader.load_replay(str(filesystem_path(path)), load_level=load_level, load_map=False)
        if type(replay.base_build) is not int or replay.base_build <= 0:
            raise ValueError("missing replay version")
        return replay
    except Exception as exc:
        raise ItemFailure("invalid_original") from exc


def _starcraft_installations():
    if os.environ.get("SC2PATH"):
        yield Path(os.environ["SC2PATH"])
    for key in ("ProgramFiles(x86)", "ProgramFiles"):
        if os.environ.get(key):
            yield Path(os.environ[key]) / "StarCraft II"
    # A non-default Battle.net install can be found through the executable
    # path SC2 publishes in its Documents folder.
    try:
        from .replay_finder import find_all_replays_roots
        directories = {p for replay_root in find_all_replays_roots()
                       for p in replay_root.parents if p.name.casefold() == "starcraft ii"}
        directories.add(Path.home() / "Documents" / "StarCraft II")
        for directory in directories:
            information = directory / "ExecuteInfo.txt"
            if information.is_file() and information.stat().st_size <= 8192:
                match = re.search(r"(?im)^\s*executable\s*=\s*([^\r\n]+)", information.read_text(errors="replace"))
                if match:
                    executable = Path(match[1].strip().strip('"'))
                    if executable.is_absolute() and executable.parent.name.lower().startswith("base"):
                        yield executable.parent.parent.parent
    except OSError:
        return


def launch_replay(path: Path, build: int, *, launcher=None, installations=None) -> dict:
    versions = [root / "Versions" for root in (_starcraft_installations() if installations is None else installations)]
    known = [path for path in versions if path.is_dir()]
    if not known:
        return {"code": "install_unknown", "build": build}
    if not any((root / f"Base{build:05}" / executable).is_file()
               for root in known for executable in ("SC2_x64.exe", "SC2.exe")):
        return {"code": "version_missing", "build": build}
    try:
        (launcher or os.startfile)(str(path))
    except (OSError, AttributeError):
        return {"code": "open_failed"}
    return {"code": "opened"}


def watch_later_folder(config, state) -> Path:
    """Resolve both sides before comparing, including redirected Windows folders."""
    watched = watched_replay_folders(
        added=getattr(state, "replay_folders_override", ()) or (),
        excluded=getattr(state, "replay_folders_excluded", ()) or (),
        env_folder=config.replay_folder,
    )
    roots = [path_key(folder) for folder in watched]
    for candidate in watch_later_folders(config):
        candidate = candidate.resolve()
        if not any(is_within(path_key(candidate), root) or is_within(root, path_key(candidate)) for root in roots):
            candidate.mkdir(parents=True, exist_ok=True)
            return candidate
    raise ItemFailure("folder_unavailable")


class ReplayWatchApi(ApiClient):
    """Replay-specific routes using the existing device credential transport."""

    def get_public_replay_download(self, handle: str, reference: str):
        path = f"/v1/public/replays/{quote(handle, safe='')}/{quote(reference, safe='')}/download"
        return self._maybe_get(path, auth=False)

    def next_replay_watch(self):
        payload = self._maybe_get("/v1/me/replay-watch/next", auth=True)
        return payload.get("replay") if payload else None

    def _maybe_get(self, path, *, auth):
        try:
            return self._request("GET", path, auth=auth, attempts=1, read_timeout=8.0)
        except _ApiError as exc:
            if exc.status == 404:
                return None
            raise

    def complete_replay_watch(self, job_id: str, *, retry: bool) -> None:
        self._request("POST", "/v1/me/replay-watch/complete", auth=True,
                      body={"id": job_id, "retry": retry}, attempts=1, read_timeout=8.0)


class ReplayWatch:
    def __init__(self, config, state, *, launcher=None, inspector=inspect_replay, transfer=stream_original):
        self.config, self.state = config, state
        self.launcher, self.inspect, self.transfer = launcher, inspector, transfer
        self.lock = threading.Lock()

    def _api(self, token, current):
        return ReplayWatchApi(base_url=self.config.api_base, device_token=token, _auth_guard=current)

    def _current(self, token):
        from .state import _STATE_SAVE_LOCK
        with _STATE_SAVE_LOCK:
            epoch = getattr(self.state, "_owner_epoch", None)

        def current():
            with _STATE_SAVE_LOCK:
                return bool(token and self.state.device_token == token
                            and getattr(self.state, "_owner_epoch", None) is epoch)
        return current

    def open(self, raw, token, may_open=lambda: True):
        current = self._current(token)
        if not self.lock.acquire(blocking=False):
            return {"code": "busy"}
        try:
            return self._fetch(raw, self._api(token, current), current, open_now=may_open)
        finally:
            self.lock.release()

    def poll(self, token):
        current = self._current(token)
        if not current() or not self.lock.acquire(blocking=False):
            return
        try:
            api = self._api(token, current)
            # One original at a time; an unreachable store never causes a retry burst.
            replay = api.next_replay_watch()
            if replay:
                result = self._fetch(replay, api, current)
                if current():
                    api.complete_replay_watch(replay["id"], retry=result["code"] not in _COMPLETED)
        finally:
            self.lock.release()

    def _fetch(self, raw, api, current, *, open_now=None):
        from .state import _STATE_SAVE_LOCK
        open_until = time.monotonic() + 30
        if not _valid_replay_target(raw):
            return {"code": "invalid_original"}
        if not current():
            return {"code": "owner_changed"}
        try:
            directory = watch_later_folder(self.config, self.state)
            if not open_now and any(directory.glob(f"*- {raw['id']}.SC2Replay")):
                return {"code": "saved"}
            info, url = self._download_info(api, raw)
            name = replay_name(str(info.get("filename") or ""))
            target = directory / f"{name} - {raw['id']}.SC2Replay"
            with tempfile.TemporaryDirectory(prefix=".download-", dir=directory) as staging:
                original = filesystem_path(Path(staging) / "original.SC2Replay")
                with original.open("xb") as stream:
                    self.transfer(url, stream, None)
                build = self.inspect(original).base_build
                if watch_later_folder(self.config, self.state) != directory:
                    return {"code": "folder_unavailable"}
                with _STATE_SAVE_LOCK:
                    if not current():
                        return {"code": "owner_changed"}
                    # The operation ID survives a lost completion receipt.
                    native_target = filesystem_path(target)
                    if not native_target.is_file():
                        original.replace(native_target)
                    if open_now and open_now() and time.monotonic() < open_until:
                        return launch_replay(target, build, launcher=self.launcher)
            return {"code": "saved"}
        except ItemFailure as error:
            return {"code": error.outcome}
        except OSError:
            return {"code": "folder_unavailable"}
        except Exception:
            return {"code": "download_failed"}

    def _download_info(self, api, raw):
        handle, game_id = raw["handle"], raw["gameId"]
        info = api.get_public_replay_download(handle, game_id) if handle else api.get_replay_download(game_id)
        if not info:
            raise ItemFailure("not_found")
        url = info.get("url")
        if not isinstance(url, str) or len(url) > 8192:
            raise ItemFailure("download_failed")
        if handle:
            if not _PUBLIC_FILE.fullmatch(url) or not url.startswith(f"/v1/public/replays/{handle}/{game_id}/file?"):
                raise ItemFailure("download_failed")
            return info, self.config.api_base.rstrip("/") + url
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ItemFailure("download_failed")
        return info, url
