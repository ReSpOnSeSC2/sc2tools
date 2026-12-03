"""Reference-led console shell without controller or network ownership."""
from __future__ import annotations

from copy import deepcopy

from . import theme
from .brand_mark import create_brand_mark
from .opponent_card import opponent_identity, opponent_record


_UNSET = object()
_GAME_STRIP_HEIGHT = 46
_GAME_STRIP_MIN_HEIGHT = 420
_DESTINATIONS = (
    ("scouting", "Scouting"),
    ("builds", "Build selectors"),
    ("randomizer", "Randomizer"),
    ("ghost", "Build Order Ghost"),
)


def _identifier(value):
    if value is None:
        return None
    if not isinstance(value, str) or not value or len(value) > 200:
        raise ValueError("Console context requires an identifier of at most 200 characters")
    return value


class ConsoleNavigation:
    """Bounded route history containing identifiers, never live widgets or data."""

    def __init__(self, route="home"):
        self._entries = [{"route": route, "opponentId": None, "gameId": None}]

    def current(self):
        return deepcopy(self._entries[-1])

    def history(self):
        return deepcopy(self._entries)

    def navigate(self, route, *, opponent_id=_UNSET, game_id=_UNSET, remember=True):
        if not isinstance(route, str) or not route or len(route) > 80:
            raise ValueError("Invalid console route")
        entry = self.current()
        entry["route"] = route
        if opponent_id is not _UNSET:
            opponent_id = _identifier(opponent_id)
            if entry["opponentId"] != opponent_id and game_id is _UNSET:
                entry["gameId"] = None
            entry["opponentId"] = opponent_id
        if game_id is not _UNSET:
            entry["gameId"] = _identifier(game_id)
        if entry == self._entries[-1]:
            return False
        if remember:
            self._entries.append(entry)
            self._entries = self._entries[-32:]
        else:
            self._entries[-1] = entry
        return True

    def back(self):
        if len(self._entries) < 2:
            return False
        self._entries.pop()
        return True


def build_companion_console(parent, *, profile_widget, scouting_widget=None, tools=None,
                            QtCore, QtGui, QtWidgets, home_widget=None, opponents_widget=None,
                            workspace_tabs=None):
    """Mount supplied pages once; consumers retain their existing data callbacks.

    Route changes emit the selected identifiers through ``navigationChanged``.
    ``set_context`` updates identifiers without emitting a request, so data render
    callbacks can acknowledge a selection without creating navigation loops.
    """

    class WrappingActions(QtWidgets.QLayout):
        def __init__(self, parent):
            super().__init__(parent)
            self.items = []
            self.setContentsMargins(0, 0, 0, 0)
            self.setSpacing(theme.SPACE_XS)

        def addItem(self, item):
            self.items.append(item)
            self.invalidate()

        def count(self):
            return len(self.items)

        def itemAt(self, index):
            return self.items[index] if 0 <= index < len(self.items) else None

        def takeAt(self, index):
            return self.items.pop(index) if 0 <= index < len(self.items) else None

        def expandingDirections(self):
            return QtCore.Qt.Orientations()

        def hasHeightForWidth(self):
            return True

        def heightForWidth(self, width):
            return self._arrange(QtCore.QRect(0, 0, width, 0), False)

        def setGeometry(self, rectangle):
            super().setGeometry(rectangle)
            self._arrange(rectangle, True)

        def sizeHint(self):
            return self.minimumSize()

        def minimumSize(self):
            result = QtCore.QSize()
            for item in self.items:
                if not item.isEmpty():
                    result = result.expandedTo(item.minimumSize())
            return result

        def _arrange(self, rectangle, place):
            left, top, row_height = rectangle.x(), rectangle.y(), 0
            for item in self.items:
                if item.isEmpty():
                    continue
                hint = item.sizeHint()
                width = min(hint.width(), max(1, rectangle.width()))
                if left > rectangle.x() and left + width > rectangle.x() + rectangle.width():
                    left = rectangle.x()
                    top += row_height + self.spacing()
                    row_height = 0
                if place:
                    item.setGeometry(QtCore.QRect(left, top, width, hint.height()))
                left += width + self.spacing()
                row_height = max(row_height, hint.height())
            return top - rectangle.y() + row_height

    class SummaryLine(QtWidgets.QLabel):
        def __init__(self, name):
            super().__init__()
            self.setObjectName(name)
            self.setTextFormat(QtCore.Qt.PlainText)
            self.setAlignment(QtCore.Qt.AlignRight | QtCore.Qt.AlignVCenter)
            self.setMinimumWidth(0)
            self.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Preferred)
            self.full_text = ""

        def set_full_text(self, text):
            self.full_text = text
            self._elide()

        def _elide(self):
            self.setText(self.fontMetrics().elidedText(self.full_text, QtCore.Qt.ElideRight, max(1, self.width())))

        def resizeEvent(self, event):
            super().resizeEvent(event)
            self._elide()

    class CompanionConsole(QtWidgets.QFrame):
        routeChanged = QtCore.Signal(str)
        navigationChanged = QtCore.Signal(dict)
        gameStepRequested = QtCore.Signal(int)
        playerStepRequested = QtCore.Signal(int)
        gameSelectRequested = QtCore.Signal(object)

        def __init__(self):
            super().__init__(parent)
            self.setObjectName("companionConsole")
            self.setStyleSheet(theme.COMPANION_CONSOLE_STYLE)
            self._navigation = ConsoleNavigation()
            self._pages = {}
            self._titles = {}
            self._density = "standard"
            self._opponent_name = ""
            self._game_title = ""
            self._rendering_workspace = False
            self._narrow = None
            self._window_controls = None
            self._workspace_routes = [route for route, _title in _DESTINATIONS]
            self._build_ui()
            self.register_page("profile", self.profile_host, "Opponent profile")
            if workspace_tabs is not None:
                if workspace_tabs.count() != len(self._workspace_routes):
                    raise ValueError("Console workspace requires its four existing live pages")
                workspace_tabs.tabBar().hide()
                self.content_stack.addWidget(workspace_tabs)
                for route, title in _DESTINATIONS:
                    self._pages[route] = workspace_tabs
                    self._titles[route] = "Scouting dossier" if route == "scouting" else title
                workspace_tabs.currentChanged.connect(self._workspace_changed)
            else:
                self.register_page("scouting", scouting_widget, "Scouting dossier")
                for route, title in _DESTINATIONS:
                    if route in (tools or {}):
                        self.register_page(route, tools[route], title)
            if opponents_widget is not None:
                self.register_page("opponents", opponents_widget, "Opponent library")
            self.register_page("home", home_widget or self._build_home(), "Home")
            self._render_navigation()
            self._update_responsive()

        def _button(self, text, accessible_name=None):
            button = QtWidgets.QPushButton(text)
            button.setAccessibleName(accessible_name or text)
            button.setCursor(QtCore.Qt.PointingHandCursor)
            return button

        def _build_ui(self):
            layout = QtWidgets.QVBoxLayout(self)
            layout.setSizeConstraint(QtWidgets.QLayout.SetNoConstraint)
            layout.setContentsMargins(*(theme.SPACE_M,) * 4)
            layout.setSpacing(theme.SPACE_S)
            self.brand_widget = QtWidgets.QWidget()
            self.brand_grid = QtWidgets.QGridLayout(self.brand_widget)
            self.brand_grid.setContentsMargins(0, 0, 0, 0)
            self.brand_grid.setSpacing(theme.SPACE_XS)
            self.brand_identity = QtWidgets.QWidget()
            brand_row = QtWidgets.QHBoxLayout(self.brand_identity)
            brand_row.setContentsMargins(0, 0, 0, 0)
            brand_row.addWidget(create_brand_mark(QtCore=QtCore, QtGui=QtGui, QtWidgets=QtWidgets))
            brand = QtWidgets.QLabel("SC2 TOOLS")
            brand.setObjectName("consoleBrand")
            brand_row.addWidget(brand)
            edition = QtWidgets.QLabel("COMPANION")
            edition.setObjectName("consoleEdition")
            self.brand_edition = edition
            brand_row.addWidget(edition)
            self.opponent_summary = QtWidgets.QWidget()
            self.opponent_summary.setAccessibleName("Selected opponent profile")
            self.opponent_summary.setMinimumWidth(0)
            self.opponent_summary.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Preferred)
            summary_layout = QtWidgets.QVBoxLayout(self.opponent_summary)
            summary_layout.setContentsMargins(0, 0, 0, 0)
            summary_layout.setSpacing(0)
            self.opponent_summary_identity = SummaryLine("consoleOpponentIdentity")
            self.opponent_summary_record = SummaryLine("consoleOpponentRecord")
            summary_layout.addWidget(self.opponent_summary_identity)
            summary_layout.addWidget(self.opponent_summary_record)
            brand_row.addWidget(self.opponent_summary, 1)
            self.set_opponent_summary()
            self.brand_actions_widget = QtWidgets.QWidget()
            self.brand_actions = WrappingActions(self.brand_actions_widget)
            self.brand_actions_widget.setSizePolicy(QtWidgets.QSizePolicy.Expanding, QtWidgets.QSizePolicy.Preferred)
            self.brand_grid.addWidget(self.brand_identity, 0, 0)
            self.brand_grid.addWidget(self.brand_actions_widget, 0, 1)
            self.brand_grid.setColumnStretch(1, 1)
            layout.addWidget(self.brand_widget)
            self.body_layout = QtWidgets.QHBoxLayout()
            self.body_layout.setSpacing(theme.SPACE_M)
            self.profile_panel = QtWidgets.QFrame()
            self.profile_panel.setObjectName("consoleProfile")
            self.profile_panel.setFixedWidth(240)
            self.profile_panel.setSizePolicy(QtWidgets.QSizePolicy.Preferred, QtWidgets.QSizePolicy.Expanding)
            profile_layout = QtWidgets.QVBoxLayout(self.profile_panel)
            profile_layout.setContentsMargins(*(theme.SPACE_S,) * 4)
            profile_layout.setSpacing(theme.SPACE_S)
            self.profile_scroll = QtWidgets.QScrollArea()
            self.profile_scroll.setObjectName("consoleProfileScroll")
            self.profile_scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.profile_scroll.setWidgetResizable(True)
            self.profile_scroll.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.profile_scroll.setWidget(profile_widget)
            profile_layout.addWidget(self.profile_scroll, 1)
            player_row = QtWidgets.QHBoxLayout()
            self.previous_player = self._button("‹", "Previous opponent")
            self.next_player = self._button("›", "Next opponent")
            self.player_position = QtWidgets.QLabel("Opponent")
            self.player_position.setAlignment(QtCore.Qt.AlignCenter)
            for button, direction in [(self.previous_player, -1), (self.next_player, 1)]:
                button.setFixedWidth(32)
                button.clicked.connect(lambda _checked=False, step=direction: self.playerStepRequested.emit(step))
                button.setEnabled(False)
            player_row.addWidget(self.previous_player)
            player_row.addWidget(self.player_position, 1)
            player_row.addWidget(self.next_player)
            profile_layout.addLayout(player_row)
            divider = QtWidgets.QFrame()
            divider.setObjectName("consoleDivider")
            divider.setFixedHeight(1)
            profile_layout.addWidget(divider)
            self.destination_buttons = {}
            self.destination_layout = QtWidgets.QGridLayout()
            self.destination_layout.setSpacing(theme.SPACE_S)
            for index, (route, title) in enumerate(_DESTINATIONS):
                button = self._button(title)
                button.setCheckable(True)
                button.clicked.connect(lambda _checked=False, destination=route: self.navigate(destination))
                self.destination_layout.addWidget(button, index, 0)
                self.destination_buttons[route] = button
            profile_layout.addLayout(self.destination_layout)
            self.body_layout.addWidget(self.profile_panel)
            self.profile_host = QtWidgets.QWidget()
            self.profile_host_layout = QtWidgets.QVBoxLayout(self.profile_host)
            self.profile_host_layout.setContentsMargins(0, 0, 0, 0)
            self.profile_hint = QtWidgets.QLabel("The selected opponent profile and tools are shown in the left rail.")
            self.profile_hint.setWordWrap(True)
            self.profile_host_layout.addWidget(self.profile_hint)
            self.profile_route_scroll = QtWidgets.QScrollArea()
            self.profile_route_scroll.setObjectName("consoleProfileScroll")
            self.profile_route_scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.profile_route_scroll.setWidgetResizable(True)
            self.profile_route_scroll.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.profile_route_scroll.setAccessibleName("Opponent profile and tools")
            self.profile_host_layout.addWidget(self.profile_route_scroll, 1)
            self.profile_route_scroll.hide()
            self.display_panel = QtWidgets.QFrame()
            self.display_panel.setObjectName("consoleDisplay")
            display_layout = QtWidgets.QVBoxLayout(self.display_panel)
            display_layout.setContentsMargins(*(theme.SPACE_S,) * 4)
            display_layout.setSpacing(theme.SPACE_S)
            navigation_row = QtWidgets.QHBoxLayout()
            self.browse_button = QtWidgets.QToolButton()
            self.browse_button.setText("Browse")
            self.browse_button.setAccessibleName("Browse Companion pages and opponent profile")
            self.browse_button.setPopupMode(QtWidgets.QToolButton.InstantPopup)
            self.browse_menu = QtWidgets.QMenu(self.browse_button)
            self.browse_button.setMenu(self.browse_menu)
            self.browse_actions = {}
            navigation_row.addWidget(self.browse_button)
            self.back_button = self._button("‹ Back")
            self.back_button.clicked.connect(self.back)
            self.home_button = self._button("Home")
            self.home_button.setIcon(self.style().standardIcon(QtWidgets.QStyle.SP_DirHomeIcon))
            self.home_button.clicked.connect(lambda: self.navigate("home"))
            navigation_row.addWidget(self.back_button)
            navigation_row.addWidget(self.home_button)
            self.breadcrumb = SummaryLine("consoleBreadcrumb")
            self.breadcrumb.setAlignment(QtCore.Qt.AlignLeft | QtCore.Qt.AlignVCenter)
            navigation_row.addWidget(self.breadcrumb, 1)
            display_layout.addLayout(navigation_row)
            self.game_controls = QtWidgets.QWidget()
            game_row = QtWidgets.QHBoxLayout(self.game_controls)
            game_row.setContentsMargins(0, 0, 0, 0)
            self.previous_game = self._button("‹", "Previous game")
            self.next_game = self._button("›", "Next game")
            self.game_title = QtWidgets.QLabel("No replay selected")
            self.game_title.setObjectName("consoleGameTitle")
            self.game_title.setWordWrap(True)
            for button, direction in [(self.previous_game, -1), (self.next_game, 1)]:
                button.setFixedWidth(32)
                button.clicked.connect(lambda _checked=False, step=direction: self.gameStepRequested.emit(step))
                button.setEnabled(False)
            game_row.addWidget(self.previous_game)
            game_row.addWidget(self.game_title, 1)
            game_row.addWidget(self.next_game)
            display_layout.addWidget(self.game_controls)
            # One chip per previous game: result, date and the opponent's opening, one click each.
            class GameStrip(QtWidgets.QScrollArea):
                def wheelEvent(self, event):  # no scroll bar: the mouse wheel moves the row sideways
                    delta = event.angleDelta()
                    bar = self.horizontalScrollBar()
                    step = delta.x() or delta.y()
                    if step and bar.maximum() > bar.minimum():
                        bar.setValue(bar.value() - step)
                        event.accept()
                    else:
                        super().wheelEvent(event)

            self.game_strip = GameStrip()
            self.game_strip.setObjectName("consoleGameStrip")
            self.game_strip.setAccessibleName("Previous games against this opponent")
            self.game_strip.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.game_strip.setWidgetResizable(True)
            self.game_strip.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.game_strip.setVerticalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.game_strip.setFixedHeight(_GAME_STRIP_HEIGHT)
            strip_body = QtWidgets.QWidget()
            strip_body.setObjectName("consoleGameStripBody")
            self._strip_row = QtWidgets.QHBoxLayout(strip_body)
            self._strip_row.setContentsMargins(0, 0, 0, 0)
            self._strip_row.setSpacing(theme.SPACE_XS)
            self._strip_row.addStretch(1)
            self.game_strip.setWidget(strip_body)
            self.game_chips = []
            self._strip_signature = None
            self._strip_index = -1
            self.game_strip.hide()
            display_layout.addWidget(self.game_strip)
            # Alt+Up and Alt+Down stay free: Windows uses Alt+Down to open a dropdown.
            for sequence, button, needs_games in (("Alt+Left", self.previous_game, True), ("Alt+Right", self.next_game, True),
                                                  ("Alt+PgUp", self.previous_player, False), ("Alt+PgDown", self.next_player, False)):
                shortcut = QtGui.QShortcut(QtGui.QKeySequence(sequence), self)
                shortcut.setContext(QtCore.Qt.WidgetWithChildrenShortcut)
                shortcut.activated.connect(lambda target=button, games=needs_games: self._step_by_key(target, games))
                button.setToolTip(f"{button.accessibleName()} ({sequence})")
            self.content_stack = QtWidgets.QStackedWidget()
            self.content_stack.setObjectName("consolePages")
            self.content_stack.setSizePolicy(QtWidgets.QSizePolicy.Ignored, QtWidgets.QSizePolicy.Ignored)
            display_layout.addWidget(self.content_stack, 1)
            self.body_layout.addWidget(self.display_panel, 1)
            layout.addLayout(self.body_layout, 1)

        def _build_home(self):
            scroll = QtWidgets.QScrollArea()
            scroll.setObjectName("consoleHomeScroll")
            scroll.setAccessibleName("Companion home and tools")
            scroll.setFrameShape(QtWidgets.QFrame.NoFrame)
            scroll.setWidgetResizable(True)
            scroll.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            page = QtWidgets.QWidget()
            page.setObjectName("consoleHome")
            layout = QtWidgets.QVBoxLayout(page)
            layout.setSizeConstraint(QtWidgets.QLayout.SetMinimumSize)
            layout.setContentsMargins(*(theme.SPACE_L,) * 4)
            layout.setSpacing(theme.SPACE_M)
            heading = QtWidgets.QLabel("MATCH DOSSIER")
            heading.setObjectName("consolePageHeading")
            layout.addWidget(heading)
            description = QtWidgets.QLabel("Browse your opponents and previous encounters, or prepare the build you want to practice.")
            description.setObjectName("consolePageDescription")
            description.setWordWrap(True)
            layout.addWidget(description)
            layout.addSpacing(8)
            choices = [("opponents" if opponents_widget is not None else "scouting", "Opponent library  ›"),
                       ("scouting", "Selected game dossier  ›"),
                       ("builds", "Build selectors  ›"), ("ghost", "Build Order Ghost  ›")]
            self.home_actions = {}
            for route, title in choices:
                if route not in self._pages:
                    continue
                button = self._button(title)
                button.setObjectName("consoleHomeAction")
                button.clicked.connect(lambda _checked=False, destination=route: self.navigate(destination))
                layout.addWidget(button)
                self.home_actions[title] = button
            layout.addStretch()
            scroll.setWidget(page)
            return scroll

        def register_page(self, route, widget, title):
            if route in self._pages:
                raise ValueError("Console route is already registered")
            if not isinstance(route, str) or not route or len(route) > 80:
                raise ValueError("Invalid console route")
            if widget is None or widget in self._pages.values():
                raise ValueError("Each console page must have its own widget")
            self._pages[route] = widget
            self._titles[route] = str(title)
            self.content_stack.addWidget(widget)

        def navigate(self, route, *, opponent_id=_UNSET, game_id=_UNSET, remember=True):
            if route not in self._pages:
                return False
            changed = self._navigation.navigate(route, opponent_id=opponent_id, game_id=game_id, remember=remember)
            self._render_navigation()
            if changed:
                self.routeChanged.emit(route)
                self.navigationChanged.emit(self._navigation.current())
            return changed

        def back(self):
            if not self._navigation.back():
                return False
            self._render_navigation()
            self.routeChanged.emit(self.current_route())
            self.navigationChanged.emit(self._navigation.current())
            return True

        def set_context(self, *, opponent_id=_UNSET, game_id=_UNSET):
            self._navigation.navigate(self.current_route(), opponent_id=opponent_id, game_id=game_id, remember=False)

        def context(self):
            return self._navigation.current()

        def route_history(self):
            return self._navigation.history()

        def current_route(self):
            return self._navigation.current()["route"]

        def set_breadcrumb(self, *, opponent_name="", game_title=""):
            self._opponent_name = str(opponent_name or "")
            self._game_title = str(game_title or "")
            self._render_navigation()

        def set_opponent_summary(self, name=None, race=None, mmr=None, wins=None, losses=None):
            identity = opponent_identity(name, race, mmr)
            record = opponent_record(wins, losses)
            first_line = f"{identity['name']} · {identity['race']} · MMR {identity['mmr']}"
            second_line = f"Your record {record['text']} · {record['winRate']}"
            description = "Selected opponent profile. " + first_line + ". " + second_line
            self.opponent_summary_identity.set_full_text(first_line)
            self.opponent_summary_record.set_full_text(second_line)
            for widget in (self.opponent_summary, self.opponent_summary_identity, self.opponent_summary_record):
                widget.setToolTip(description)
                widget.setAccessibleDescription(description)

        def attach_window_controls(self, widget):
            for index in range(self.brand_actions.count() - 1, -1, -1):
                if self.brand_actions.itemAt(index).widget() is widget:
                    self.brand_actions.takeAt(index)
            if self._window_controls is not None and self._window_controls is not widget:
                self.brand_grid.removeWidget(self._window_controls)
                self._window_controls.hide()
            self._window_controls = widget
            self.brand_grid.addWidget(widget, 0, 2, QtCore.Qt.AlignTop | QtCore.Qt.AlignRight)
            widget.show()

        def set_game_navigation(self, index, total, title=""):
            valid = isinstance(index, int) and not isinstance(index, bool) and isinstance(total, int) and not isinstance(total, bool) and 0 <= index < total
            self.previous_game.setEnabled(valid and index > 0)
            self.next_game.setEnabled(valid and index + 1 < total)
            self.game_title.setText(f"GAME {index + 1} / {total}" + ("  ·  " + str(title) if title else "") if valid else "No replay selected")
            self.game_title.setToolTip(str(title or ""))

        def _step_by_key(self, button, needs_games):
            if not needs_games or self.game_controls.isVisible():
                button.click()

        def set_game_strip(self, chips, index):
            """Show ``chips`` (see companion_game_strip.game_chips) and mark the one at ``index``."""
            chips = list(chips or [])
            signature = tuple((chip["id"], chip["title"], chip["detail"], chip["tooltip"]) for chip in chips)
            if signature != self._strip_signature:
                self._strip_signature = signature
                for button in self.game_chips:
                    self._strip_row.removeWidget(button)
                    button.deleteLater()
                self.game_chips = []
                for position, chip in enumerate(chips):
                    button = QtWidgets.QPushButton(chip["title"] + "\n" + chip["detail"])
                    button.setObjectName("consoleGameChip")
                    button.setProperty("tone", chip["tone"])
                    button.setCheckable(True)
                    button.setCursor(QtCore.Qt.PointingHandCursor)
                    button.setToolTip(chip["tooltip"])
                    button.setAccessibleName(chip["tooltip"].replace("\n", ". "))
                    button.clicked.connect(lambda _checked=False, game_id=chip["id"]: self._chip_clicked(game_id))
                    self._strip_row.insertWidget(position, button)
                    self.game_chips.append(button)
            self._strip_index = index
            self._mark_game_chip()
            self._update_game_strip()
            QtCore.QTimer.singleShot(0, self, self._reveal_game_chip)

        def _chip_clicked(self, game_id):
            self.gameSelectRequested.emit(game_id)
            self._mark_game_chip()  # the click toggled the chip; mark the game that is really open

        def _reveal_game_chip(self):
            if 0 <= self._strip_index < len(self.game_chips):
                # New chips have no place until the row is laid out; scrolling before that goes nowhere.
                QtCore.QCoreApplication.sendPostedEvents(None, QtCore.QEvent.LayoutRequest)
                self.game_strip.ensureWidgetVisible(self.game_chips[self._strip_index])

        def _mark_game_chip(self):
            for position, button in enumerate(self.game_chips):
                button.setChecked(position == self._strip_index)

        def _update_game_strip(self):
            # Two or more games make a pattern worth showing; a short window keeps the room for the build orders.
            self.game_strip.setVisible(self.game_controls.isVisibleTo(self) and len(self.game_chips) >= 2
                                       and self.height() >= _GAME_STRIP_MIN_HEIGHT)

        def set_player_navigation(self, index, total):
            valid = isinstance(index, int) and not isinstance(index, bool) and isinstance(total, int) and not isinstance(total, bool) and 0 <= index < total
            self.previous_player.setEnabled(valid and index > 0)
            self.next_player.setEnabled(valid and index + 1 < total)
            self.player_position.setText(f"{index + 1} / {total}" if valid else "Opponent")

        def set_density(self, level):
            if level not in {"compact", "standard", "detailed", "full"}:
                raise ValueError("Unknown Companion information layout")
            self._density = level
            if not self._narrow:
                self.profile_panel.setFixedWidth(252 if level in {"compact", "standard"} else 280)
            self.layout().setSpacing(theme.SPACE_S if level == "standard" else theme.SPACE_M)

        def resizeEvent(self, event):
            super().resizeEvent(event)
            self._update_responsive()
            self._update_game_strip()

        def _update_responsive(self):
            narrow = self.width() < 800
            if narrow == self._narrow:
                return
            self._narrow = narrow
            self.brand_grid.removeWidget(self.brand_identity)
            self.brand_grid.removeWidget(self.brand_actions_widget)
            self.brand_grid.addWidget(self.brand_identity, 0, 0, 1, 2 if narrow else 1)
            self.brand_grid.addWidget(self.brand_actions_widget, 1 if narrow else 0, 0 if narrow else 1, 1, 3 if narrow else 1)
            self.brand_edition.setVisible(not narrow)
            self.opponent_summary.setVisible(narrow)
            self.browse_button.setVisible(narrow)
            self.profile_hint.setVisible(not narrow)
            for index, button in enumerate(self.destination_buttons.values()):
                self.destination_layout.addWidget(button, index // 2 if narrow else index, index % 2 if narrow else 0)
            if narrow:
                self.body_layout.removeWidget(self.profile_panel)
                self.profile_panel.setMinimumWidth(0)
                self.profile_panel.setMaximumWidth(16777215)
                profile = self.profile_scroll.widget()
                height = max(profile.minimumHeight(), profile.minimumSizeHint().height(), profile.sizeHint().height())
                self.profile_scroll.setMinimumHeight(max(1, height))
                self.profile_scroll.setVerticalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
                self.profile_route_scroll.setWidget(self.profile_panel)
                self.profile_route_scroll.show()
            else:
                self.profile_route_scroll.takeWidget()
                self.profile_route_scroll.hide()
                self.profile_scroll.setMinimumHeight(0)
                self.profile_scroll.setVerticalScrollBarPolicy(QtCore.Qt.ScrollBarAsNeeded)
                self.body_layout.insertWidget(0, self.profile_panel)
                self.profile_panel.setFixedWidth(252 if self._density in {"compact", "standard"} else 280)
            self.profile_panel.show()
            self.updateGeometry()

        def current_density(self):
            return self._density

        def minimumSizeHint(self):
            return QtCore.QSize(280, 160)

        def _render_navigation(self):
            route = self.current_route()
            self.content_stack.setCurrentWidget(self._pages[route])
            if workspace_tabs is not None and route in self._workspace_routes:
                self._rendering_workspace = True
                try:
                    workspace_tabs.setCurrentIndex(self._workspace_routes.index(route))
                finally:
                    self._rendering_workspace = False
            self.back_button.setEnabled(len(self._navigation.history()) > 1)
            self.home_button.setEnabled(route != "home")
            self.game_controls.setVisible(route in {"scouting", "history", "game"})
            self._update_game_strip()
            for destination in self._pages:
                if destination not in self.browse_actions:
                    action = self.browse_menu.addAction(self._titles[destination])
                    action.triggered.connect(lambda _checked=False, target=destination: self.navigate(target))
                    self.browse_actions[destination] = action
            for destination, button in self.destination_buttons.items():
                button.setEnabled(destination in self._pages)
                button.setChecked(destination == route)
            parts = [self._titles[route]]
            if route != "home" and self._opponent_name:
                parts.append(self._opponent_name)
            if route in {"scouting", "game"} and self._game_title:
                parts.append(self._game_title)
            text = "  /  ".join(parts)
            self.breadcrumb.set_full_text(text)
            self.breadcrumb.setAccessibleName(text)
            self.breadcrumb.setToolTip(text)

        def _workspace_changed(self, index):
            if not self._rendering_workspace and 0 <= index < len(self._workspace_routes):
                self.navigate(self._workspace_routes[index])

    return CompanionConsole()
