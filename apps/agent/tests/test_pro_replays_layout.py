"""Check the replay picker at compact and standard desktop sizes."""

from tests._gui_offscreen import run_gui_check
from tests.test_companion_resize_shell import THEMED_SETUP


def test_pro_replays_picker_wraps_to_compact_display(tmp_path, monkeypatch):
    monkeypatch.setenv("QT_SCALE_FACTOR", "1.5")
    run_gui_check(tmp_path, THEMED_SETUP.replace("FONT_SIZE", "9") + '''
from types import SimpleNamespace
from sc2tools_agent.pro_replays import ProReplay
from sc2tools_agent.pro_replay_catalog import CATALOG
from sc2tools_agent.ui.pro_replays_page import build_pro_replays_page

rows = [
    ProReplay("one.SC2Replay", "Long example player name vs Another example player name", "Terran vs Zerg", "Long tournament fixture map", "Tournament fixture"),
    ProReplay("two.SC2Replay", "Third player vs Fourth player", "Protoss vs Terran", "Other map", "Tournament fixture"),
]
opened = []
library = SimpleNamespace(catalog=CATALOG, local=lambda _: rows,
                          open=lambda _pack, replay: opened.append(replay) or {"code": "opened"})
page = build_pro_replays_page(None, QtCore=QtCore, QtWidgets=QtWidgets, library=library, open_help=lambda _: None)
page.show()
QtTest.QTest.qWait(50)
games = page.findChild(QtWidgets.QListWidget)
search = page.findChild(QtWidgets.QLineEdit)
for width in (360, 425, 768, 1024, 360):
    page.resize(width, 480)
    QtTest.QTest.qWait(10)
    assert page.horizontalScrollBar().maximum() == 0, width
    assert games.horizontalScrollBar().maximum() == 0, width
    for widget in (games, search):
        assert widget.width() <= page.viewport().width()
search.setText("protoss")
assert games.count() == 1
play = next(button for button in page.findChildren(QtWidgets.QPushButton) if button.text() == "Open in StarCraft")
play.click()
QtTest.QTest.qWait(50)
assert opened == [rows[1]]
page.close()
''')
