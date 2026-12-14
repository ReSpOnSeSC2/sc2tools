from tests._gui_offscreen import run_gui_check
from sc2tools_agent.ui.resync_status import describe


def test_replay_sync_summary_keeps_scan_completion_separate_from_backups():
    title, body = describe({
        "phase": "completed", "mode": "force", "total": 4, "checked": 4, "current": 1,
        "uploaded": 1, "archived": 1, "skipped": 1, "failed": 1, "nextAllowedAt": "2999-01-01T12:00:00Z",
    })
    assert "finished with errors" in title and "full reprocessing" in title
    assert "Next regular re-sync available" in body and "Queued backups can finish" in body
    assert "Checked 4 of 4" in body and "Uploaded 1" in body and "Failed 1" in body
    assert "Resume syncing" in describe({"phase": "paused"})[1]
    assert "Resume syncing" not in describe({"phase": "paused", "message": "Will retry automatically."})[1]
    assert "Re-sync complete" not in describe({"phase": "completed", "message": "Re-sync complete."})[1]
    assert "Next regular" not in describe({"phase": "failed", "nextAllowedAt": "not a date"})[1]


def test_confirm_then_report_worker_results_and_cancel_without_launching_twice(tmp_path):
    run_gui_check(tmp_path, r"""
from unittest.mock import patch
from threading import Thread
starts, stops = [], []
ui,win=make_window(on_resync=lambda:starts.append(True), on_resync_cancel=lambda:stops.append(True))
win.show()
ui._flush_ui_events()
win._active_filter_label=""
win._on_replay_archive_status(2,10)
assert len(win._resync_panels)==2
buttons=[b for b in win.findChildren(QtWidgets.QPushButton) if b.text()=="Cancel re-sync"]
bars=[b for b in win.findChildren(QtWidgets.QProgressBar) if b.accessibleName()=="Replay files checked"]
assert len(buttons)==len(bars)==2
def visible_copy():
    return " ".join(label.text() for label in win.findChildren(QtWidgets.QLabel) if label.isVisible())
with patch.object(QtWidgets.QMessageBox,"question",return_value=QtWidgets.QMessageBox.No):
    win._click_resync()
assert not starts and win._resync_btn.isEnabled()
with patch.object(QtWidgets.QMessageBox,"question",return_value=QtWidgets.QMessageBox.Yes) as ask:
    win._replay_archive_button.click()
    assert starts==[True] and "24-hour" in ask.call_args.args[2] and "skips current" in ask.call_args.args[2]
    assert "Checking re-sync eligibility" in visible_copy()
    assert not win._resync_btn.isEnabled() and not win._replay_archive_button.isEnabled()
    ui.request_resync()
    assert ask.call_count==1 and starts==[True]
    state=dict(phase="uploading",owner="u1",mode="incremental",total=8,checked=4,current=2,uploaded=1,archived=1)
    thread=Thread(target=ui.on_resync_status,args=(state,))
    thread.start()
    thread.join()
    state["checked"]=8
    app.processEvents()
    assert all(bar.value()==4 and bar.maximum()==8 for bar in bars)
    assert "Already current 2" in visible_copy() and "Backups queued 1" in visible_copy()
    buttons[0].click()
    assert stops==[True] and not any(b.isEnabled() for b in buttons)
    ui.on_resync_status(dict(phase="cancelled",owner="u1",message="Cancelled by user"))
    assert win._resync_btn.isEnabled() and win._replay_archive_button.isEnabled()
    assert "Cancelled by user" in visible_copy() and all(b.isHidden() for b in buttons)
win.hide()
""")


def test_cooldown_errors_and_owner_switch_do_not_show_false_success(tmp_path):
    run_gui_check(tmp_path, r"""
from unittest.mock import patch
ui,win=make_window()
ui._flush_ui_events()
win.show()
win._active_filter_label=""
def blocked():
    ui.on_resync_status(dict(phase="blocked",owner="u1",message="Active on another PC",nextAllowedAt="2999-01-01T12:00:00Z"))
ui._on_resync=blocked
with patch.object(QtWidgets.QMessageBox,"question",return_value=QtWidgets.QMessageBox.Yes):
    win._click_resync()
    assert win._resync_status["phase"]=="blocked"
    assert win._resync_btn.isEnabled()
    copy=" ".join(label.text() for label in win.findChildren(QtWidgets.QLabel))
    assert "Active on another PC" in copy and "Next regular re-sync available" in copy
    assert "Full Re-sync started" not in copy
    def failed():
        raise RuntimeError("callback failure")
    ui._on_resync=failed
    win._click_resync()
    assert win._resync_status["phase"]=="failed" and win._resync_btn.isEnabled()
    ui.on_resync_status(dict(phase="scanning",owner="u1",message="Old owner"))
    win._on_paired("u2")
    ui.on_resync_status(dict(phase="failed",owner="u1",message="Old owner"))
    assert win._resync_btn.isEnabled() and not win._resync_status
    assert not any("Old owner" in label.text() for label in win.findChildren(QtWidgets.QLabel))
win.hide()
""")
