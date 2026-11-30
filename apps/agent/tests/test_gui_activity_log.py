from tests._gui_offscreen import run_gui_check


def test_live_log_preserves_selection_filters_tracebacks_and_carries_partial_lines(tmp_path):
    run_gui_check(tmp_path, '''
        log_file = base / "agent.log"
        log_file.write_text("2026-10-23T12:00:00 ERROR broken upload\\nTraceback:\\n  frame one\\n", encoding="utf-8")
        ui, win = make_window()
        win._go_to_page("log"); win.show(); app.processEvents()
        log = win._activity_log
        cursor = log.view.textCursor()
        cursor.setPosition(0); cursor.setPosition(10, QtGui.QTextCursor.KeepAnchor)
        log.view.setTextCursor(cursor)
        selected = log.view.textCursor().selectedText()
        assert not log.follow.isChecked()
        with log_file.open("a", encoding="utf-8") as target:
            target.write("  second frame\\n2026-10-23T12:01:00 INFO healthy\\npartial")
        # Any accidental document replacement destroys the selection and fails.
        log.view.setPlainText = lambda _text: (_ for _ in ()).throw(AssertionError("whole document replaced"))
        win._tail_log_now()
        assert log.view.textCursor().selectedText() == selected
        assert log.records[0].lines[-1] == "  second frame"
        assert "partial" not in log.view.toPlainText()
        with log_file.open("a", encoding="utf-8") as target:
            target.write(" line\\n")
        win._tail_log_now()
        assert "partial line" in log.view.toPlainText()
        win.show_log(filter="errors", jump_to_last=False)
        assert "second frame" in log.view.toPlainText()
        assert "healthy" not in log.view.toPlainText()
        assert log.filter_combo.currentText() == "Errors only"
    ''')


def test_log_search_copy_follow_and_help_navigation(tmp_path):
    run_gui_check(tmp_path, '''
        from types import SimpleNamespace
        from sc2tools_agent.replay_librarian import LibrarianOptions

        (base / "agent.log").write_text("".join(f"2026-10-23T12:00:00 INFO error detail {i}\\n" for i in range(250)), encoding="utf-8")
        librarian = SimpleNamespace(engine=SimpleNamespace(options=LibrarianOptions, can_undo=lambda: False))
        ui, win = make_window(replay_librarian=librarian, pro_replays=SimpleNamespace(catalog=()))
        win._go_to_page("log"); win.show(); app.processEvents()
        log = win._activity_log
        log.search.setText("ERROR")
        assert log.match_count.text() == "1 of 250"
        assert len(log.view.extraSelections()) == 250
        win.activateWindow(); log.search.setFocus(); app.processEvents()
        QtTest.QTest.keyClick(log.search, QtCore.Qt.Key_Return)
        assert log.match_count.text() == "2 of 250"
        QtTest.QTest.keyClick(log.search, QtCore.Qt.Key_F3, QtCore.Qt.ShiftModifier)
        assert log.match_count.text() == "1 of 250"
        log.copy_selection()
        assert app.clipboard().text() == "error"
        log.copy_tail()
        assert len(app.clipboard().text().splitlines()) == 200
        assert log.copy_button.text() == "Copied ✓"
        log.search.setText("nothing-matches")
        assert log.match_count.text() == "0 matches"
        QtTest.QTest.keyClick(log.search, QtCore.Qt.Key_Escape)
        assert log.search.text() == ""
        log.jump_to_latest()
        assert log.follow.isChecked()
        log.view.verticalScrollBar().setValue(0)
        assert not log.follow.isChecked()
        with (base / "agent.log").open("a", encoding="utf-8") as target:
            target.write("2026-10-23T12:00:00 ERROR newest\\n")
        win._tail_log_now()
        assert log.jump_button.text() == "1 new line - Jump to latest"
        log.jump_button.click()
        assert log.follow.isChecked() and not log.jump_button.isVisible()
        win._go_to_page("dashboard")
        QtTest.QTest.keyClick(win, QtCore.Qt.Key_F, QtCore.Qt.ControlModifier)
        assert win._stack.currentIndex() == 2 and log.search.hasFocus()
        opened = []
        gui.webbrowser.open = lambda url, **kwargs: opened.append(url)
        for button in win.findChildren(QtWidgets.QToolButton):
            if button.objectName() == "helpLink": button.click()
        sidebar = next(button for button in win.findChildren(QtWidgets.QPushButton) if button.text() == "Help and support")
        before_native_help = list(opened)
        sidebar.click()
        assert win._PAGE_KEYS[win._stack.currentIndex()] == "help"
        assert win._stack.currentWidget() is win._help_page and opened == before_native_help
        quicklinks = {button.text(): button for button in win._help_page.findChildren(QtWidgets.QPushButton)}
        for label, slug in (("Desktop overview", "desktop-app-overview"), ("Support guide", "desktop-app-support"),
                            ("Missing games", "my-game-didnt-show-up"), ("Replay folders", "replay-folders"),
                            ("Updates", "desktop-app-updates")):
            quicklinks[label].click()
            assert opened[-1] == f"https://example.test/help/{slug}?src=agent"
        next(button for button in win.findChildren(QtWidgets.QPushButton) if button.text() == "Import help").click()
        from sc2tools_agent.ui.help_links import AGENT_HELP_SLUGS
        import time
        from sc2tools_agent.health import HealthFacts, evaluate
        # Pairing help is on its card; sync-problem and missing-game help on their status rows.
        win._pairing_card.help.click()
        ui.on_connection_state("offline", 1, 1, 1)
        ui.on_health(evaluate(HealthFacts(paired=True, connection="offline", unresolved_times=(time.time(),) * 3),
                              time.time()))
        app.processEvents()
        for line in win._health_view.lines:
            if line.help_button: line.help_button.click()
        ghost_help = next(button for button in win._companion_page.ghost_page.findChildren(QtWidgets.QPushButton)
                          if button.accessibleName() == "Help: Practice HUD")
        ghost_help.click()
        from sc2tools_agent.first_run import FirstRunSetup
        win._show_first_run(FirstRunSetup(folders=[], start_with_windows=None, save=lambda _: None))
        win._first_run_wizard.button(QtWidgets.QWizard.HelpButton).click()
        win._first_run_wizard.reject()

        win._go_to_page("recent")
        replay_tabs = win._stack.currentWidget()
        for tab, label, slug in (("Replay Librarian", "Help", "desktop-replay-librarian"),
                                 ("Pro replays", "Replay help", "desktop-tournament-replays")):
            index = next(index for index in range(replay_tabs.count()) if replay_tabs.tabText(index) == tab)
            replay_tabs.setCurrentIndex(index)
            button = next(button for button in replay_tabs.currentWidget().findChildren(QtWidgets.QPushButton)
                          if button.text() == label)
            button.click()
            assert opened[-1] == f"https://example.test/help/{slug}?src=agent"

        assert {url.split("/help/")[1].split("?")[0] for url in opened} == set(AGENT_HELP_SLUGS)
        assert all(url.startswith("https://example.test/help/") and url.split("#")[0].endswith("?src=agent") for url in opened)
    ''')


def test_recent_games_opens_watch_later_outside_the_sync_folders(tmp_path):
    run_gui_check(tmp_path, '''
        from types import SimpleNamespace
        from sc2tools_agent import replay_watch

        synced = base / "Synced replays"
        synced.mkdir()
        state_dir = base / "Agent data"
        primary = state_dir / "Watch later"
        fallback = base / "Test downloads" / "Watch later"
        replay_watch.watch_later_folders = lambda _config: (primary, fallback)
        config = SimpleNamespace(state_dir=state_dir, replay_folder=synced)
        state = SimpleNamespace(replay_folders_override=[])
        library = SimpleNamespace(catalog=(), config=config, state=state)
        opened = []

        def open_folder(url):
            assert url.isLocalFile()
            opened.append(Path(url.toLocalFile()))
            return True

        QtGui.QDesktopServices.openUrl = open_folder
        ui, win = make_window(pro_replays=library, replay_folders=[synced])
        win.show()
        win._go_to_page("recent")
        recent = win._stack.currentWidget().currentWidget()
        button = next(item for item in recent.findChildren(QtWidgets.QPushButton)
                      if item.text() == "Open Watch later")
        assert button.isVisible()
        button.click()
        assert opened == [primary.resolve()] and primary.is_dir()

        state.replay_folders_override = [primary]
        button.click()
        assert opened == [primary.resolve(), fallback.resolve()] and fallback.is_dir()

        state.replay_folders_override = [primary, fallback]
        button.click()
        assert len(opened) == 2
        assert recent._watch_later_status.isVisible()
        assert "outside your replay sync folders" in recent._watch_later_status.text()

        state.replay_folders_override = []
        QtGui.QDesktopServices.openUrl = lambda _url: False
        button.click()
        assert "file manager" in recent._watch_later_status.text()
        win.close()
    ''')


def test_missing_log_rotation_and_a_temporary_read_failure(tmp_path):
    run_gui_check(tmp_path, '''
        ui, win = make_window()
        log = win._activity_log
        assert log.empty.text() == "Nothing logged yet"
        path = base / "agent.log"
        path.write_text("2026-10-23T12:00:00 ERROR old entry with a longer line\\npartial", encoding="utf-8")
        win._tail_log_now()
        import sc2tools_agent.ui.activity_log as activity_log
        original = activity_log.read_tail
        activity_log.read_tail = lambda *args: (_ for _ in ()).throw(PermissionError("rotation locked"))
        win._tail_log_now()
        assert "old entry" in log.view.toPlainText()
        activity_log.read_tail = original
        path.write_text("2026-10-23T12:00:01 INFO new\\n", encoding="utf-8")
        win._tail_log_now()
        assert "INFO new" in log.view.toPlainText()
        assert "partial" not in log.view.toPlainText()
        assert log.carry == ""
    ''')


def test_recent_upload_burst_is_incremental_and_coalesces_counts(tmp_path):
    run_gui_check(tmp_path, '''
        counts = []
        def synced_count(): counts.append(True); return 500
        ui, win = make_window(synced_count_provider=synced_count)
        counts.clear()
        rebuilds = []
        win._refresh_recent = lambda: rebuilds.append(True)
        for index in range(500): win._on_upload_success(f"replay-{index}.SC2Replay")
        assert len(counts) <= 2
        assert not rebuilds
        model = win._recent_table.model()
        assert model.rowCount() == 200
        assert model.visible[0]["path"] == "replay-499.SC2Replay"
        assert model.visible[199]["path"] == "replay-300.SC2Replay"
        QtTest.QTest.qWait(300)
        assert len(counts) == 1
        assert win._stat_synced["value"].text() == "500"
        win._on_upload_failed("failure.SC2Replay", "network unavailable")
        assert model.rowCount() == 200
        assert model.visible[0]["path"] == "failure.SC2Replay"
    ''')
