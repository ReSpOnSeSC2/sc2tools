"""Sidebar navigation of the agent window: search, pages, their sub-items and the icon rail."""
from __future__ import annotations

from ..window_navigation import NAV_GROUPS, PAGE_TITLES
from . import theme

# Windows ships one of these icon fonts; both use the same code points.
_ICON_FONTS = ("Segoe Fluent Icons", "Segoe MDL2 Assets")
_GLYPHS = {
    "search": 0xE721, "companion": 0xE7FC, "dashboard": 0xE80F, "recent": 0xE81C,
    "streams": 0xE714, "settings": 0xE713, "help": 0xE897, "collapse": 0xE76B, "expand": 0xE76C,
    "down": 0xE70D, "updates": 0xE895, "quit": 0xE7E8,
}
_ICON_SIZE = 18
_family_cache = []


def icon_family(QtGui):
    """Return the installed icon font, or None where neither exists (the rail then shows initials)."""
    if not _family_cache:
        installed = set(QtGui.QFontDatabase.families())
        _family_cache.append(next((name for name in _ICON_FONTS if name in installed), None))
    return _family_cache[0]


def glyph_icon(name, *, QtCore, QtGui, color=theme.TEXT_MUTED, active=theme.TEXT):
    family = icon_family(QtGui)
    if family is None or name not in _GLYPHS:
        return None
    icon = QtGui.QIcon()
    for state, tone in ((QtGui.QIcon.Off, color), (QtGui.QIcon.On, active)):
        pixmap = QtGui.QPixmap(_ICON_SIZE * 2, _ICON_SIZE * 2)
        pixmap.setDevicePixelRatio(2)
        pixmap.fill(QtCore.Qt.transparent)
        painter = QtGui.QPainter(pixmap)
        font = QtGui.QFont(family)
        font.setPixelSize(_ICON_SIZE - 2)
        painter.setFont(font)
        painter.setPen(QtGui.QColor(tone))
        painter.drawText(QtCore.QRect(0, 0, _ICON_SIZE, _ICON_SIZE), QtCore.Qt.AlignCenter, chr(_GLYPHS[name]))
        painter.end()
        icon.addPixmap(pixmap, QtGui.QIcon.Normal, state)
    return icon


def build_sidebar_nav(parent, *, QtCore, QtGui, QtWidgets, navigation, go_to_page,
                      open_destination, open_search, on_changed):
    """Build the navigation block. ``navigation`` is the window's saved-preferences dict;
    this widget edits its ``rail`` and ``open`` entries and reports each edit to ``on_changed``."""

    class SidebarNav(QtWidgets.QWidget):
        railChanged = QtCore.Signal(bool)

        def __init__(self):
            super().__init__(parent)
            self.page_buttons = {}
            self.focus_order = []
            self._captions = []
            self._chevrons = {}
            self._child_boxes = {}
            self._child_buttons = {}
            self._children = {}
            self._active_child = {}
            self._dismissed = set()
            self._current = "dashboard"
            self._chevron_icons = {opened: glyph_icon("down" if opened else "expand", QtCore=QtCore, QtGui=QtGui,
                                                      color=theme.TEXT_DIM, active=theme.TEXT_DIM)
                                   for opened in (True, False)}
            layout = QtWidgets.QVBoxLayout(self)
            layout.setContentsMargins(0, 0, 0, 0)
            layout.setSpacing(theme.SPACE_XS)
            self._header = QtWidgets.QBoxLayout(QtWidgets.QBoxLayout.LeftToRight)
            self._header.setSpacing(theme.SPACE_XS)
            self.search_button = self._build_search()
            self._header.addWidget(self.search_button, 1)
            self.rail_button = QtWidgets.QToolButton()
            self.rail_button.setObjectName("navRailToggle")
            self.rail_button.setCursor(QtCore.Qt.PointingHandCursor)
            self.rail_button.setIconSize(QtCore.QSize(_ICON_SIZE, _ICON_SIZE))
            self.rail_button.clicked.connect(lambda: self.set_rail(not navigation["rail"], save=True))
            self._header.addWidget(self.rail_button)
            layout.addLayout(self._header)
            self.scroll = QtWidgets.QScrollArea()
            self.scroll.setObjectName("navScroll")
            self.scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.scroll.setWidgetResizable(True)
            self.scroll.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.scroll.setFocusPolicy(QtCore.Qt.NoFocus)
            body = QtWidgets.QWidget()
            self._rows = QtWidgets.QVBoxLayout(body)
            self._rows.setContentsMargins(0, 0, 0, 0)
            self._rows.setSpacing(theme.SPACE_XS)
            for caption, pages in NAV_GROUPS:
                heading = QtWidgets.QLabel(caption.upper())
                heading.setObjectName("navCaption")
                heading.setAccessibleName(caption)
                self._rows.addWidget(heading)
                self._captions.append(heading)
                for page in pages:
                    self._add_page(page)
            self._rows.addStretch(1)
            self.scroll.setWidget(body)
            layout.addWidget(self.scroll, 1)
            self.set_rail(navigation["rail"])

        def _build_search(self):
            button = QtWidgets.QPushButton()
            button.setObjectName("navSearch")
            button.setCursor(QtCore.Qt.PointingHandCursor)
            button.setAccessibleName("Search pages, tabs and settings")
            button.setToolTip("Jump to any page, tab or setting (Ctrl+K)")
            button.clicked.connect(open_search)
            row = QtWidgets.QHBoxLayout(button)
            row.setContentsMargins(theme.SPACE_M, 0, theme.SPACE_S, 0)
            row.setSpacing(theme.SPACE_S)
            self._search_icon = QtWidgets.QLabel()
            icon = glyph_icon("search", QtCore=QtCore, QtGui=QtGui)
            if icon is not None:
                self._search_icon.setPixmap(icon.pixmap(_ICON_SIZE, _ICON_SIZE))
            else:
                self._search_icon.setText("⌕")
            self._search_text = QtWidgets.QLabel("Search")
            self._search_text.setObjectName("navSearchText")
            self._search_hint = QtWidgets.QLabel("Ctrl+K")
            self._search_hint.setObjectName("navSearchHint")
            for label in (self._search_icon, self._search_text, self._search_hint):
                label.setAttribute(QtCore.Qt.WA_TransparentForMouseEvents)
            row.addWidget(self._search_icon)
            row.addWidget(self._search_text, 1)
            row.addWidget(self._search_hint)
            return button

        def _add_page(self, page):
            row = QtWidgets.QHBoxLayout()
            row.setContentsMargins(0, 0, 0, 0)
            row.setSpacing(0)
            button = QtWidgets.QPushButton(PAGE_TITLES[page])
            button.setObjectName("navItem")
            button.setCheckable(True)
            button.setProperty("holdsCurrent", False)
            button.setCursor(QtCore.Qt.PointingHandCursor)
            button.setIconSize(QtCore.QSize(_ICON_SIZE, _ICON_SIZE))
            icon = glyph_icon(page, QtCore=QtCore, QtGui=QtGui)
            if icon is not None:
                button.setIcon(icon)
            button.clicked.connect(lambda _checked=False, key=page: go_to_page(key))
            row.addWidget(button, 1)
            chevron = QtWidgets.QToolButton()
            chevron.setObjectName("navChevron")
            chevron.setCursor(QtCore.Qt.PointingHandCursor)
            chevron.setIconSize(QtCore.QSize(12, 12))
            chevron.clicked.connect(lambda _checked=False, key=page: self._toggle(key))
            chevron.hide()
            row.addWidget(chevron)
            self._rows.addLayout(row)
            box = QtWidgets.QWidget()
            box_layout = QtWidgets.QVBoxLayout(box)
            box_layout.setContentsMargins(theme.SPACE_L + theme.SPACE_M, 0, 0, theme.SPACE_XS)
            box_layout.setSpacing(0)
            box.hide()
            self._rows.addWidget(box)
            self.page_buttons[page] = button
            self.focus_order.append(button)
            self._chevrons[page] = chevron
            self._child_boxes[page] = box
            self._child_buttons[page] = {}
            self._children[page] = []

        def populate(self, children_by_page):
            """Fill in the sub-items once the pages that own them exist."""
            for page, items in children_by_page.items():
                box = self._child_boxes[page]
                position = self.focus_order.index(self.page_buttons[page]) + 1
                for item in items:
                    button = QtWidgets.QPushButton(item.title)
                    button.setObjectName("navChild")
                    button.setCursor(QtCore.Qt.PointingHandCursor)
                    button.setCheckable(item.kind != "section")
                    button.setAccessibleName(item.path.replace("  ›  ", ", "))
                    if item.kind == "page":
                        button.clicked.connect(lambda _checked=False, key=item.page: go_to_page(key))
                        self.page_buttons[item.page] = button
                    else:
                        button.clicked.connect(lambda _checked=False, target=item: self._open_child(target))
                        self._child_buttons[page][item.target] = button
                    box.layout().addWidget(button)
                    self.focus_order.insert(position, button)
                    position += 1
                self._children[page] = list(items)
            self._sync()

        def _open_child(self, item):
            open_destination(item)
            self._sync()  # the click toggled the button; mark what is really open

        def set_current(self, page):
            self._current = page
            self._sync()
            button = self.page_buttons.get(page)
            if button is not None:  # after the sub-items have been laid out
                QtCore.QTimer.singleShot(0, self, lambda: self.scroll.ensureWidgetVisible(button, 0, theme.SPACE_S))

        def set_active_child(self, page, target):
            self._active_child[page] = target
            self._sync()

        def set_rail(self, rail, save=False):
            navigation["rail"] = bool(rail)
            self._header.setDirection(QtWidgets.QBoxLayout.TopToBottom if rail else QtWidgets.QBoxLayout.LeftToRight)
            self._header.setAlignment(self.rail_button, QtCore.Qt.AlignHCenter if rail else QtCore.Qt.Alignment())
            self._search_text.setVisible(not rail)
            self._search_hint.setVisible(not rail)
            self.search_button.layout().setContentsMargins(*((0, 0, 0, 0) if rail else (theme.SPACE_M, 0, theme.SPACE_S, 0)))
            self.search_button.layout().setAlignment(self._search_icon, QtCore.Qt.AlignCenter if rail else QtCore.Qt.AlignVCenter)
            icon = glyph_icon("expand" if rail else "collapse", QtCore=QtCore, QtGui=QtGui)
            if icon is not None:
                self.rail_button.setIcon(icon)
            else:
                self.rail_button.setText("»" if rail else "«")
            label = "Expand the sidebar" if rail else "Collapse the sidebar to icons"
            self.rail_button.setAccessibleName(label)
            self.rail_button.setToolTip(label)
            for heading in self._captions:
                heading.setVisible(not rail)
            for page in self._child_boxes:
                button = self.page_buttons[page]
                has_icon = not button.icon().isNull()
                button.setText("" if rail and has_icon else PAGE_TITLES[page][:1] if rail else PAGE_TITLES[page])
                button.setToolTip(PAGE_TITLES[page] if rail else "")
                button.setAccessibleName(PAGE_TITLES[page])
                button.setProperty("rail", bool(rail))
                button.style().unpolish(button)
                button.style().polish(button)
            self._sync()
            self.railChanged.emit(bool(rail))
            if save:
                on_changed()

        def _expanded(self, page):
            owns_current = self._current == page or any(
                item.kind == "page" and item.page == self._current for item in self._children[page])
            return page in navigation["open"] or (owns_current and page not in self._dismissed)

        def _toggle(self, page):
            if self._expanded(page):
                navigation["open"] = [key for key in navigation["open"] if key != page]
                self._dismissed.add(page)
            else:
                navigation["open"] = [*navigation["open"], page]
                self._dismissed.discard(page)
            self._sync()
            on_changed()

        def _sync(self):
            rail = navigation["rail"]
            for page, box in self._child_boxes.items():
                items = self._children[page]
                expanded = bool(items) and not rail and self._expanded(page)
                box.setVisible(expanded)
                chevron = self._chevrons[page]
                chevron.setVisible(bool(items) and not rail)
                if self._chevron_icons[expanded] is not None:
                    chevron.setIcon(self._chevron_icons[expanded])
                else:
                    chevron.setText("-" if expanded else "+")
                title = PAGE_TITLES[page]
                chevron.setAccessibleName(("Hide " if expanded else "Show ") + title + " shortcuts")
                chevron.setToolTip(chevron.accessibleName())
                # A page whose open sub-page is out of sight (group closed, or the rail) carries its highlight.
                holds = not expanded and any(item.kind == "page" and item.page == self._current for item in items)
                parent_button = self.page_buttons[page]
                if bool(parent_button.property("holdsCurrent")) != holds:
                    parent_button.setProperty("holdsCurrent", holds)
                    parent_button.style().unpolish(parent_button)
                    parent_button.style().polish(parent_button)
                active = self._active_child.get(page) if self._current == page else None
                for target, button in self._child_buttons[page].items():
                    if button.isCheckable():
                        button.setChecked(target == active)

    return SidebarNav()
