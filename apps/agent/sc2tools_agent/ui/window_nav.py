"""Connect the sidebar, quick jump, remembered tabs and Dashboard shortcuts to the built pages."""
from __future__ import annotations

from ..window_navigation import PAGE_TITLES, TOP_LEVEL_PAGES, children, destinations
from . import theme
from .qt_helpers import build_flow_layout
from .quick_jump import build_quick_jump

# Dashboard shortcuts to the places that sit one level down; each is hidden when its page lacks it.
DASHBOARD_SHORTCUTS = (
    "companion:route:scouting", "companion:route:ghost", "recent:tab:Replay Librarian",
    "recent:tab:Pro replays", "streams:page:", "log:page:",
)


def breadcrumb(page):
    """Text of the page toolbar's breadcrumb."""
    if page == "log":
        return "Agent  /  Help  /  " + PAGE_TITLES["log"]
    return "Agent  /  " + ("Help and troubleshooting" if page == "help" else PAGE_TITLES.get(page, "Dashboard"))


def build_dashboard_shortcuts(window, *, QtCore, QtWidgets):
    """A wrapping row of quiet buttons; ``install_window_navigation`` binds them to destinations."""
    row = QtWidgets.QWidget()
    row.setObjectName("dashboardShortcuts")
    row.setAccessibleName("Shortcuts to other pages")
    flow = build_flow_layout(row, QtCore=QtCore, QtWidgets=QtWidgets, spacing=theme.SPACE_XS)
    caption = QtWidgets.QLabel("Jump to")
    caption.setObjectName("dashboardShortcutsCaption")
    flow.addWidget(caption)
    row.buttons = {}
    for key in DASHBOARD_SHORTCUTS:
        button = QtWidgets.QPushButton()
        button.setObjectName("quietButton")
        button.setCursor(QtCore.Qt.PointingHandCursor)
        button.hide()
        flow.addWidget(button)
        row.buttons[key] = button
    search = QtWidgets.QPushButton("Search  ·  Ctrl+K")
    search.setObjectName("quietButton")
    search.setCursor(QtCore.Qt.PointingHandCursor)
    search.setAccessibleName("Search pages, tabs and settings")
    search.clicked.connect(lambda: window._open_quick_jump())
    flow.addWidget(search)
    row.search = search
    # The caption sits on the buttons' centre line.
    caption.setFixedHeight(search.sizeHint().height())
    caption.setAlignment(QtCore.Qt.AlignVCenter | QtCore.Qt.AlignLeft)
    return row


def install_window_navigation(window, *, QtCore, QtWidgets, on_changed):
    """Call once, after every page exists."""
    nav = window._sidebar_nav
    navigation = window._window_navigation
    console = window._companion_page.console
    recent = window._page_tabs.get("recent")

    def replay_tabs():
        return [recent.tabText(index) for index in range(recent.count())] if recent is not None else []

    def all_items():
        return destinations(replay_tabs=replay_tabs(), settings_sections=window._settings_sections)

    def open_destination(item):
        window._go_to_page(item.page)
        if window._PAGE_KEYS[window._stack.currentIndex()] != item.page:
            return False  # the player chose to stay on unsaved Settings
        if item.kind == "tab" and recent is not None:
            index = next((row for row in range(recent.count()) if recent.tabText(row) == item.target), -1)
            if index < 0:
                return False
            recent.setCurrentIndex(index)
        elif item.kind == "route":
            return bool(console.navigate(item.target)) or console.current_route() == item.target
        elif item.kind == "section":
            window._settings_open_section(item.target)
        return True

    window._nav_items = all_items
    window._open_destination = open_destination
    window._quick_jump = build_quick_jump(window, QtCore=QtCore, QtWidgets=QtWidgets,
                                          items=all_items, open_destination=open_destination)
    nav.populate({page: [item for item in children(page, replay_tabs=replay_tabs(),
                                                   settings_sections=window._settings_sections) if item.listed]
                  for page in TOP_LEVEL_PAGES})
    for page, button in nav.page_buttons.items():
        if window._nav_group.id(button) == -1:
            window._nav_group.addButton(button, window._PAGE_KEYS.index(page))

    if recent is not None:
        saved = navigation["tabs"].get("recent")
        index = next((row for row in range(recent.count()) if recent.tabText(row) == saved), -1)
        if index >= 0:
            recent.setCurrentIndex(index)

        def tab_changed(index):
            name = recent.tabText(index)
            nav.set_active_child("recent", name)
            if navigation["tabs"].get("recent") != name:
                navigation["tabs"]["recent"] = name
                on_changed()

        recent.currentChanged.connect(tab_changed)
        nav.set_active_child("recent", recent.tabText(recent.currentIndex()))
    console.routeChanged.connect(lambda route: nav.set_active_child("companion", route))
    nav.set_active_child("companion", console.current_route())

    shortcuts = getattr(window, "_dashboard_shortcuts", None)
    if shortcuts is not None:
        by_key = {item.key: item for item in all_items()}
        for key, button in shortcuts.buttons.items():
            item = by_key.get(key)
            button.setVisible(item is not None)
            if item is not None:
                button.setText(item.title)
                button.setAccessibleName("Open " + item.path.replace("  ›  ", ", "))
                button.clicked.connect(lambda _checked=False, target=item: open_destination(target))
