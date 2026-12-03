from pathlib import Path
import stat
from types import SimpleNamespace
import zipfile

import pytest

from sc2tools_agent import pro_replays, replay_watch
from sc2tools_agent.pro_replay_catalog import ReplayPack


FIXTURE = Path(__file__).resolve().parents[2] / "replay-engine" / "tests" / "fixtures" / "replays" / "ladder_tvt_tourmaline.SC2Replay"


def test_pack_catalogs_only_replays_and_launches_selected_game(tmp_path, monkeypatch):
    archive = tmp_path / "pack.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zip_fixture:
        zip_fixture.writestr("README.txt", b"metadata")
        zip_fixture.writestr("Group A/01.SC2Replay", FIXTURE.read_bytes())
        zip_fixture.writestr("Group A/fake.SC2Replay", b"not a replay")
    destination = tmp_path / "Watch later"
    destination.mkdir()
    monkeypatch.setattr(pro_replays, "watch_later_folder", lambda *_: destination)
    build = pro_replays.inspect_replay(FIXTURE).base_build
    version_folder = tmp_path / "Versions" / f"Base{build:05}"
    version_folder.mkdir(parents=True)
    (version_folder / "SC2_x64.exe").touch()
    monkeypatch.setattr(replay_watch, "_starcraft_installations", lambda: [tmp_path])
    opened = []
    pack = ReplayPack("some-event", "Some event", "Main event", "https://example.com", "https://example.com/pack.zip", "Public.")
    calls = []

    def download(url, output):
        calls.append(url)
        output.write(archive.read_bytes())

    library = pro_replays.ProReplayLibrary(None, SimpleNamespace(), catalog=[pack], download=download, launcher=opened.append)
    rows = library.fetch(pack.id)
    assert len(rows) == 1
    assert rows[0].event == "Main event" and rows[0].map and rows[0].races == "Terran vs Terran"
    assert rows[0].players.split(" vs ")[0] in rows[0].filename
    assert library.local(pack.id) == rows == library.fetch(pack.id)
    assert calls == [pack.download_url]
    assert library.open(pack.id, rows[0]) == {"code": "opened"}
    assert opened == [str(destination / "Tournament replays" / pack.id / rows[0].filename)]


def test_browser_pack_import_validates_zip_and_keeps_local_copy(tmp_path, monkeypatch):
    destination = tmp_path / "Watch later"
    monkeypatch.setattr(pro_replays, "watch_later_folder", lambda *_: destination)
    pack = ReplayPack("browser-event", "Browser event", "Main event", "https://example.com", None, "Public.")
    library = pro_replays.ProReplayLibrary(None, SimpleNamespace(), catalog=[pack])

    with pytest.raises(pro_replays.PackError, match="Download this pack in your browser"):
        library.fetch(pack.id)
    archive = tmp_path / "Downloads.zip"
    archive.write_bytes(b"not a ZIP")
    with pytest.raises(pro_replays.PackError, match="not a readable replay ZIP"):
        library.import_zip(pack.id, archive)
    assert library.local(pack.id) == []

    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zip_fixture:
        zip_fixture.writestr("Tournament/Playoffs/01.SC2Replay", FIXTURE.read_bytes())
    rows = library.import_zip(pack.id, archive)
    assert len(rows) == 1
    assert library.local(pack.id) == rows
    assert archive.is_file()
    saved = destination / "Tournament replays" / pack.id / rows[0].filename
    assert saved.read_bytes() == FIXTURE.read_bytes()


@pytest.mark.parametrize("member", ["../escape.SC2Replay", "/root.SC2Replay", "C:/escape.SC2Replay", "folder\\..\\escape.SC2Replay"])
def test_pack_rejects_unsafe_archive_paths(tmp_path, member):
    archive, destination = tmp_path / "pack.zip", tmp_path / "games"
    destination.mkdir()
    with zipfile.ZipFile(archive, "w") as zip_fixture:
        zip_fixture.writestr(member, b"MPQ\x1b")
    with pytest.raises(pro_replays.PackError, match="unsafe file path"):
        pro_replays.unpack_replay_pack(archive, destination, "Some event")
    assert not list(destination.iterdir())


def test_pack_rejects_links_and_uncompressed_size(tmp_path, monkeypatch):
    archive, destination = tmp_path / "pack.zip", tmp_path / "games"
    destination.mkdir()
    link = zipfile.ZipInfo("game.SC2Replay")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    with zipfile.ZipFile(archive, "w") as zip_fixture:
        zip_fixture.writestr(link, b"another.SC2Replay")
    with pytest.raises(pro_replays.PackError, match="unsafe file path"):
        pro_replays.unpack_replay_pack(archive, destination, "Some event")
    monkeypatch.setattr(pro_replays, "MAX_EXPANDED_BYTES", 10)
    with zipfile.ZipFile(archive, "w") as zip_fixture:
        zip_fixture.writestr("game.SC2Replay", b"MPQ\x1b replay data")
    with pytest.raises(pro_replays.PackError, match="storage limit"):
        pro_replays.unpack_replay_pack(archive, destination, "Some event")
