from tests._gui_offscreen import run_gui_check
from tests.test_companion_resize_shell import THEMED_SETUP


def test_librarian_preview_apply_and_undo_at_smallest_layout(tmp_path, monkeypatch):
    monkeypatch.setenv("QT_SCALE_FACTOR", "1.5")
    run_gui_check(tmp_path, THEMED_SETUP.replace("FONT_SIZE", "9") + '''
from types import SimpleNamespace
from sc2tools_agent.replay_librarian import ReplayLibrarian
from sc2tools_agent.replay_librarian_names import ReplayDetails

root = base / "Replay fixtures"
root.mkdir()
source = root / "New replay.SC2Replay"
source.write_bytes(b"fixture")
engine = ReplayLibrarian(base / "state", metadata=lambda _: ReplayDetails(map="Goldenaura LE"))
service = SimpleNamespace(engine=engine, save_options=engine.save_options)
ui, win = make_window(replay_librarian=service, replay_folders=[root])
win.show()
win._go_to_page("recent")
tabs = win._stack.currentWidget()
assert tabs.tabText(0) == "Recent games" and tabs.tabText(1) == "Replay Librarian"
page = tabs.widget(1)
tabs.setCurrentWidget(page)

def wait():
    deadline = QtCore.QDeadlineTimer(4000)
    while page.busy and not deadline.hasExpired():
        QtTest.QTest.qWait(10)
    assert not page.busy

wait()
for width in (425, 1024, 425):
    page.resize(width, 300)
    QtTest.QTest.qWait(10)
    assert page.horizontalScrollBar().maximum() == 0
    assert page.widget().width() <= page.viewport().width()
    page.ensureWidgetVisible(page.preview_button)
    assert page.viewport().rect().contains(page.preview_button.mapTo(page.viewport(), page.preview_button.rect().bottomRight()))

page.template.setText("{map}")
assert page.example.text().endswith("Goldenaura LE.SC2Replay")
assert not page.apply_button.isEnabled() and not page.auto.isChecked()
page.preview_button.click()
wait()
assert "1 to move" in page.status.text()
assert source.exists()
page.apply_button.click()
wait()
assert not source.exists() and page.undo_button.isEnabled()
page.undo_button.click()
wait()
assert source.exists() and "1 restored" in page.status.text()
page.auto.setChecked(True)
wait()
assert engine.options().automatic
page.template.setText("{invalid}")
page.auto.setChecked(False)
wait()
assert not engine.options().automatic
win.close()
''')
