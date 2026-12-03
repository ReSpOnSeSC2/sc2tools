"""Sidebar sub-items, quick jump, icon rail, remembered tab and Dashboard shortcuts."""
from tests._gui_offscreen import run_gui_check
from tests.test_companion_resize_shell import THEMED_SETUP

SETUP = '''
from types import SimpleNamespace
navigation_saves = []
def nav_window(**overrides):
    overrides.setdefault("window_animations", False)
    overrides.setdefault("on_window_navigation", lambda value: navigation_saves.append(
        {"rail": value["rail"], "open": list(value["open"]), "tabs": dict(value["tabs"])}))
    ui, win = make_window(**overrides)
    win.resize(1220, 800)
    win.show()
    app.processEvents()
    return ui, win
def page_of(win):
    return win._PAGE_KEYS[win._stack.currentIndex()]
'''


def test_sidebar_groups_pages_and_puts_activity_log_under_help(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="dashboard")
nav = win._sidebar_nav
top = [button.text() for button in nav.focus_order if button.objectName() == "navItem"]
assert top == ["Companion", "Dashboard", "Replays", "Streams", "Settings", "Help"]
log_button = win._nav_group.button(win._PAGE_KEYS.index("log"))
assert (log_button.text(), log_button.objectName()) == ("Activity log", "navChild")
assert not log_button.isVisible()                      # Help is closed until asked for
assert [b.text() for b in nav.focus_order if b.objectName() == "navChild" and b.isVisible()] == [
    "Scouting", "Build selectors", "Randomizer", "Build Order Ghost"]
win._go_to_page("log")
app.processEvents()
assert log_button.isVisible() and log_button.isChecked()
assert not win._nav_group.button(win._PAGE_KEYS.index("help")).isChecked()
assert win._agent_section_label.text() == "Agent  /  Help  /  Activity log"
win._go_to_page("dashboard")
app.processEvents()
assert not log_button.isVisible()
log_button.click()                                      # still a working page button while hidden
assert page_of(win) == "log"
''')


def test_chevrons_pin_groups_open_and_save_the_choice(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="dashboard")
nav = win._sidebar_nav
help_chevron, companion_chevron = nav._chevrons["help"], nav._chevrons["companion"]
assert help_chevron.isVisible() and companion_chevron.isVisible()
assert not nav._chevrons["dashboard"].isVisible() and not nav._chevrons["settings"].isVisible()
help_chevron.click()
app.processEvents()
assert nav.page_buttons["log"].isVisible()
assert navigation_saves[-1]["open"] == ["companion", "recent", "help"]
assert help_chevron.accessibleName() == "Hide Help shortcuts"
companion_chevron.click()
app.processEvents()
assert not nav._child_buttons["companion"]["ghost"].isVisible()
assert navigation_saves[-1]["open"] == ["recent", "help"]
# The open page shows its sub-items unless the player closes them; that choice lasts while the window is open.
win._go_to_page("help")
help_chevron.click()
app.processEvents()
assert not nav.page_buttons["log"].isVisible() and navigation_saves[-1]["open"] == ["recent"]
# A closed group still shows where the player is: Help carries the Activity log's highlight.
assert nav.page_buttons["help"].property("holdsCurrent") is False
win._go_to_page("log")
assert not nav.page_buttons["log"].isVisible() and nav.page_buttons["help"].property("holdsCurrent") is True
help_chevron.click()
app.processEvents()
assert nav.page_buttons["log"].isVisible() and nav.page_buttons["help"].property("holdsCurrent") is False
help_chevron.click()
app.processEvents()
restored_ui, restored = nav_window(window_page="dashboard", window_navigation=navigation_saves[-1])
assert not restored._sidebar_nav._child_buttons["companion"]["ghost"].isVisible()
''')


def test_sub_items_open_the_companion_route_and_follow_it(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="dashboard")
nav = win._sidebar_nav
ghost = nav._child_buttons["companion"]["ghost"]
ghost.click()
app.processEvents()
console = win._companion_page.console
assert page_of(win) == "companion" and console.current_route() == "ghost"
console.navigate("builds")
win._go_to_page("dashboard")
app.processEvents()
assert not ghost.isChecked() and not nav._child_buttons["companion"]["builds"].isChecked()  # another page is open
win._go_to_page("companion")
assert nav._child_buttons["companion"]["builds"].isChecked() and not ghost.isChecked()
''')


def test_quick_jump_finds_and_opens_pages_tabs_and_settings_sections(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="dashboard", pro_replays=SimpleNamespace(catalog=()))
jump = win._quick_jump
QtTest.QTest.keyClick(win, QtCore.Qt.Key_K, QtCore.Qt.ControlModifier)
app.processEvents()
assert jump.isVisible() and jump.field.hasFocus()
assert [item.path for item in jump.matches()][:2] == ["Companion", "Companion  ›  Scouting"]
QtTest.QTest.keyClicks(jump.field, "pro")
assert jump.matches()[0].path == "Replays  ›  Pro replays"
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Return)
app.processEvents()
assert not jump.isVisible() and page_of(win) == "recent"
tabs = win._page_tabs["recent"]
assert tabs.tabText(tabs.currentIndex()) == "Pro replays"
assert win._sidebar_nav._child_buttons["recent"]["Pro replays"].isChecked()
assert navigation_saves[-1]["tabs"] == {"recent": "Pro replays"}

win._sidebar_nav.search_button.click()
assert jump.isVisible() and jump.field.text() == ""
QtTest.QTest.keyClicks(jump.field, "updates")
assert [item.path for item in jump.matches()] == ["Settings  ›  Updates"]
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Down)   # one result: stays on it
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Return)
app.processEvents()
assert page_of(win) == "settings"
current = win._stack.currentWidget()
scroller = next(area for area in [current, *current.findChildren(QtWidgets.QScrollArea)]
                if isinstance(area, QtWidgets.QScrollArea) and area.verticalScrollBar().maximum() > 0)
assert scroller.verticalScrollBar().value() > 0

jump.open()
QtTest.QTest.keyClicks(jump.field, "zzzz")
assert jump.matches() == [] and jump.empty.isVisible() and not jump.results.isVisible()
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Return)
assert jump.isVisible() and page_of(win) == "settings"  # nothing to open
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Escape)
assert not jump.isVisible()

jump.open()
QtTest.QTest.keyClicks(jump.field, "s")
first = jump.results.currentRow()
QtTest.QTest.keyClick(jump.field, QtCore.Qt.Key_Up)
assert jump.results.currentRow() == jump.results.count() - 1 and first == 0
jump.hide()
menu = {action.text(): action for action in win._agent_menu.actions()}
menu["Search…\\tCtrl+K"].trigger()
assert jump.isVisible()
''')


def test_last_replays_tab_is_restored_and_unknown_tabs_are_ignored(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
library = SimpleNamespace(catalog=())
ui, win = nav_window(window_page="recent", pro_replays=library,
                     window_navigation={"tabs": {"recent": "Pro replays"}})
tabs = win._page_tabs["recent"]
assert tabs.tabText(tabs.currentIndex()) == "Pro replays"
tabs.setCurrentIndex(0)
assert navigation_saves[-1]["tabs"] == {"recent": "Recent games"}
other_ui, other = nav_window(window_page="recent", pro_replays=library,
                             window_navigation={"tabs": {"recent": "Replay Librarian"}})
assert other._page_tabs["recent"].currentIndex() == 0
plain_ui, plain = nav_window(window_page="recent", window_navigation={"tabs": {"recent": "Pro replays"}})
assert plain._page_tabs["recent"] is None
assert not plain._sidebar_nav._chevrons["recent"].isVisible()
''')


def test_icon_rail_narrows_the_sidebar_and_is_remembered(tmp_path):
    run_gui_check(tmp_path, THEMED_SETUP.replace("FONT_SIZE", "10") + SETUP + '''
from sc2tools_agent.ui import theme
ui, win = nav_window(window_page="dashboard")
nav = win._sidebar_nav
assert win._sidebar.width() == theme.SIDEBAR_WIDTH == 240
nav.rail_button.click()
app.processEvents()
assert win._sidebar.width() == theme.SIDEBAR_RAIL_WIDTH and navigation_saves[-1]["rail"] is True
assert not any(caption.isVisible() for caption in nav._captions)
assert not any(button.isVisible() for button in nav.focus_order if button.objectName() == "navChild")
assert not win._sidebar_status_text.isVisible() and not win._updates_btn.isVisible()
# Updates and Quit stay within reach as icon buttons.
assert win._rail_footer.isVisible()
assert {name: button.accessibleName() for name, button in win._rail_actions.items()} == {
    "updates": "Check for updates", "quit": "Quit SC2 Tools"}
assert all(button.toolTip() and (not button.icon().isNull() or button.text()) for button in win._rail_actions.values())
# The Activity log has no icon of its own on the rail: Help carries its highlight.
win._go_to_page("log")
assert page_of(win) == "log" and nav.page_buttons["help"].property("holdsCurrent") is True
win._go_to_page("dashboard")
assert nav.page_buttons["help"].property("holdsCurrent") is False
replays = nav.page_buttons["recent"]
assert replays.toolTip() == "Replays" and replays.accessibleName() == "Replays"
assert replays.text() in ("", "R")                      # an icon, or the initial where no icon font exists
assert replays.width() <= theme.SIDEBAR_RAIL_WIDTH
replays.click()
assert page_of(win) == "recent"
assert nav.rail_button.accessibleName() == "Expand the sidebar"
nav.rail_button.click()
app.processEvents()
assert win._sidebar.width() == 240 and replays.text() == "Replays" and navigation_saves[-1]["rail"] is False
assert win._updates_btn.isVisible() and nav._captions[0].isVisible() and not win._rail_footer.isVisible()
railed_ui, railed = nav_window(window_page="dashboard", window_navigation={"rail": True})
assert railed._sidebar.width() == theme.SIDEBAR_RAIL_WIDTH
''')


def test_dashboard_shortcuts_and_toolbar_search_cover_narrow_windows(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="dashboard")
row = win._dashboard_shortcuts
shown = [button.text() for button in row.buttons.values() if button.isVisible()]
assert shown == ["Scouting", "Build Order Ghost", "Streams", "Activity log"]   # no Librarian or Pro replays here
row.buttons["log:page:"].click()
assert page_of(win) == "log"
win.resize(760, 700)
app.processEvents()
assert not win._sidebar.isVisible() and win._agent_toolbar.isVisible()
search = next(button for button in win._agent_toolbar.findChildren(QtWidgets.QPushButton) if button.text() == "Search")
search.click()
assert win._quick_jump.isVisible() and win._quick_jump.width() <= win.width()
win._quick_jump.hide()
win._go_to_page("dashboard")
row.search.click()
assert win._quick_jump.isVisible()
''')


def test_unsaved_settings_keep_the_player_on_settings_when_a_jump_is_cancelled(tmp_path):
    run_gui_check(tmp_path, SETUP + '''
ui, win = nav_window(window_page="settings")
win._handle_input.setText("Changed#123")
app.processEvents()
assert win._settings_draft.count() > 0
target = next(item for item in win._nav_items() if item.path == "Companion  ›  Build Order Ghost")
outcome = []
answer_draft_prompt("Discard unsaved settings?", "Cancel", lambda: outcome.append(win._open_destination(target)))
assert outcome == [False] and page_of(win) == "settings"
assert win._companion_page.console.current_route() != "ghost"
# The same refusal from a sidebar sub-item leaves nothing highlighted that is not on screen.
child = win._sidebar_nav._child_buttons["companion"]["ghost"]
answer_draft_prompt("Discard unsaved settings?", "Cancel", child.click)
assert page_of(win) == "settings" and not child.isChecked()
assert win._sidebar_nav.page_buttons["settings"].isChecked()
''')
