"""Download or import tournament ZIPs and catalog locally verified replays."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import stat
import tempfile
import threading
import time
from urllib.parse import urlsplit
import zipfile

from .pro_replay_catalog import CATALOG
from .reanalysis import ItemFailure, MAX_ORIGINAL_BYTES
from .replay_watch import filesystem_path, inspect_replay, launch_replay, replay_name, watch_later_folder

MAX_ZIP_BYTES = 80 * 1024 * 1024
MAX_EXPANDED_BYTES = 160 * 1024 * 1024
MAX_MEMBERS = 750
_CHUNK = 64 * 1024
_ALLOWED_ZIP_COMPRESSION = {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
_PACK_ID = re.compile(r"[a-z0-9-]{1,64}")


class PackError(Exception):
    """Expected, user-friendly replay-pack error."""


@dataclass(frozen=True)
class ProReplay:
    filename: str
    players: str
    races: str
    map: str
    event: str


def _download(url: str, output, *, get=None):
    import requests
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise PackError("The organizer’s download link is invalid.")
    deadline = time.monotonic() + 120
    try:
        with (get or requests.get)(url, stream=True, allow_redirects=False, timeout=(5, 15),
                                    headers={"User-Agent": "sc2tools-agent"}) as response:
            if response.status_code != 200:
                raise PackError("The organizer’s replay pack is unavailable.")
            length = response.headers.get("Content-Length")
            if length and (not length.isdecimal() or int(length) > MAX_ZIP_BYTES):
                raise PackError("This replay pack exceeds the download limit.")
            received = 0
            for chunk in response.iter_content(chunk_size=_CHUNK):
                received += len(chunk)
                if received > MAX_ZIP_BYTES:
                    raise PackError("This replay pack exceeds the download limit.")
                if time.monotonic() > deadline:
                    raise PackError("The replay pack download timed out.")
                output.write(chunk)
    except requests.RequestException:
        raise PackError("The replay pack download failed. Try again.") from None


def _replay_members(archive):
    members = archive.infolist()
    if len(members) > MAX_MEMBERS:
        raise PackError("This pack contains too many files.")
    selected = []
    total = 0
    for member in members:
        name = member.filename.replace("\\", "/")
        path = PurePosixPath(name)
        mode = stat.S_IFMT(member.external_attr >> 16)
        if (path.is_absolute() or PureWindowsPath(name).drive or ".." in path.parts
                or ":" in name or "\x00" in member.orig_filename or mode not in {0, stat.S_IFDIR, stat.S_IFREG}):
            raise PackError("This replay pack contains an unsafe file path.")
        if member.is_dir() or mode == stat.S_IFDIR or path.suffix.lower() != ".sc2replay":
            continue
        if (member.flag_bits & 1 or member.compress_type not in _ALLOWED_ZIP_COMPRESSION
                or member.file_size > MAX_ORIGINAL_BYTES):
            raise PackError("A replay uses an unsupported format or exceeds the size limit.")
        total += member.file_size
        if total > MAX_EXPANDED_BYTES:
            raise PackError("The unpacked replay files exceed the storage limit.")
        selected.append(member)
    return selected


def _copy_member(archive, member, target):
    with archive.open(member) as source, target.open("xb") as output:
        first = source.read(4)
        if first not in {b"MPQ\x1a", b"MPQ\x1b"}:
            return False
        output.write(first)
        size = len(first)
        while chunk := source.read(_CHUNK):
            size += len(chunk)
            if size > MAX_ORIGINAL_BYTES or size > member.file_size:
                raise PackError("The unpacked replay exceeds the declared size.")
            output.write(chunk)
        return size == member.file_size


def _replay_row(header, event: str, index: int):
    players = tuple(getattr(header, "players", ())[:16])
    if len(players) < 2:
        return None
    names = " vs ".join(str(player.name or "Unknown")[:60] for player in players)
    races = " vs ".join(str(player.play_race or "Unknown")[:20] for player in players)
    map_name = str(header.map_name or "Unknown map")[:120]
    title = replay_name(f"{names} - {map_name} - {event}", "Tournament replay")
    return ProReplay(f"{title} - {index:03}.SC2Replay", names, races, map_name, event)


def unpack_replay_pack(zip_path: Path, destination: Path, event: str, *, inspector=inspect_replay) -> list[ProReplay]:
    """Stream only validated replay members to generated file names."""
    size = zip_path.stat().st_size
    if size > MAX_ZIP_BYTES:
        raise PackError("This replay pack exceeds the download limit.")
    try:
        with zipfile.ZipFile(zip_path) as archive:
            members = _replay_members(archive)
            rows = []
            for index, member in enumerate(members, 1):
                scratch = destination / f"replay-{index}.tmp"
                try:
                    if not _copy_member(archive, member, scratch):
                        continue
                    replay = inspector(scratch, load_level=2)
                    row = _replay_row(replay, event, index)
                    if row:
                        scratch.replace(filesystem_path(destination / row.filename))
                        rows.append(row)
                except ItemFailure:
                    continue
                finally:
                    scratch.unlink(missing_ok=True)
            if not rows:
                raise PackError("This pack contained no readable StarCraft II replays.")
            return rows
    except (zipfile.BadZipFile, NotImplementedError):
        raise PackError("This download was not a readable replay ZIP.") from None


class ProReplayLibrary:
    def __init__(self, config, state, *, catalog=CATALOG, download=_download, inspector=inspect_replay, launcher=None):
        self.config, self.state = config, state
        self.catalog = tuple(catalog)
        self.download, self.inspect, self.launcher = download, inspector, launcher
        self._lock = threading.Lock()

    def _pack_root(self, pack_id):
        for pack in self.catalog:
            if pack.id == pack_id and _PACK_ID.fullmatch(pack_id):
                watch = watch_later_folder(self.config, self.state)
                root = watch / "Tournament replays" / pack.id
                if root.resolve() != root:
                    raise PackError("The tournament replay folder points outside Watch later.")
                return pack, root
        raise PackError("This replay pack is no longer listed.")

    def local(self, pack_id):
        _, root = self._pack_root(pack_id)
        index = root / "replays.json"
        if not index.is_file():
            return []
        try:
            if index.stat().st_size > 2 * 1024 * 1024:
                raise ValueError
            records = json.loads(index.read_text(encoding="utf-8"))
            if not isinstance(records, list) or len(records) > MAX_MEMBERS:
                raise ValueError
            return [ProReplay(**row) for row in records]
        except (ValueError, OSError, TypeError):
            raise PackError("The saved replay pack’s index could not be read.") from None

    def fetch(self, pack_id):
        with self._lock:
            return self._install_pack(pack_id)

    def import_zip(self, pack_id: str, archive: Path):
        with self._lock:
            return self._install_pack(pack_id, archive)

    def _install_pack(self, pack_id, archive=None):
        pack, root = self._pack_root(pack_id)
        cached = self.local(pack_id)
        if cached:
            return cached
        if archive is None and pack.download_url is None:
            raise PackError("Download this pack in your browser, then import its ZIP.")
        root.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".pack-", dir=root.parent) as temporary:
            staging = Path(temporary)
            if archive is None:
                archive = staging / "pack.zip"
                with archive.open("xb") as output:
                    self.download(pack.download_url, output)
            games = staging / "games"
            games.mkdir()
            rows = unpack_replay_pack(archive, games, pack.event, inspector=self.inspect)
            (games / "replays.json").write_text(json.dumps([asdict(row) for row in rows], ensure_ascii=False), encoding="utf-8")
            if self._pack_root(pack_id)[1] != root:
                raise PackError("The Watch later location changed while the pack was being saved.")
            try:
                games.rename(root)
            except FileExistsError:
                cached = self.local(pack_id)
                if not cached:
                    raise PackError("A folder already uses this pack’s name.") from None
                return cached
            return rows

    def open(self, pack_id, replay: ProReplay):
        _, root = self._pack_root(pack_id)
        if Path(replay.filename).name != replay.filename or PureWindowsPath(replay.filename).name != replay.filename:
            raise PackError("This replay filename is invalid.")
        path = root / replay.filename
        native = filesystem_path(path)
        if native.resolve() != native or path.suffix.lower() != ".sc2replay":
            raise PackError("This replay filename is invalid.")
        if not native.is_file():
            raise PackError("This replay could not be found on your PC.")
        header = self.inspect(path)
        return launch_replay(path, header.base_build, launcher=self.launcher)
