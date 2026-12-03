"""Quick jump: type a few letters to open any page, tab or settings section."""
from __future__ import annotations

from ..window_navigation import search
from . import theme

RESULT_LIMIT = 8
_WIDTH = 440


def build_quick_jump(window, *, QtCore, QtWidgets, items, open_destination):
    """``items()`` lists the current destinations; ``open_destination(item)`` opens the chosen one."""

    class QuickJump(QtWidgets.QFrame):
        def __init__(self):
            super().__init__(window, QtCore.Qt.Popup | QtCore.Qt.FramelessWindowHint)
            self.setAttribute(QtCore.Qt.WA_TranslucentBackground)  # the panel inside draws the rounded card
            self.setAccessibleName("Quick jump")
            outer = QtWidgets.QVBoxLayout(self)
            outer.setContentsMargins(0, 0, 0, 0)
            panel = QtWidgets.QFrame()
            panel.setObjectName("quickJump")
            outer.addWidget(panel)
            layout = QtWidgets.QVBoxLayout(panel)
            layout.setContentsMargins(*(theme.SPACE_S,) * 4)
            layout.setSpacing(theme.SPACE_XS)
            self.field = QtWidgets.QLineEdit()
            self.field.setObjectName("quickJumpField")
            self.field.setPlaceholderText("Jump to a page, tab or setting")
            self.field.setAccessibleName("Search pages, tabs and settings")
            self.field.setClearButtonEnabled(True)
            self.field.textChanged.connect(self._render)
            self.field.installEventFilter(self)
            layout.addWidget(self.field)
            self.results = QtWidgets.QListWidget()
            self.results.setObjectName("quickJumpResults")
            self.results.setAccessibleName("Matching destinations")
            self.results.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.results.setFocusPolicy(QtCore.Qt.NoFocus)
            self.results.itemClicked.connect(self._open)
            layout.addWidget(self.results)
            self.empty = QtWidgets.QLabel("Nothing matches. Try a page name, a tab or a setting.")
            self.empty.setObjectName("muted")
            self.empty.setWordWrap(True)
            self.empty.hide()
            layout.addWidget(self.empty)
            hint = QtWidgets.QLabel("↑ ↓ to choose  ·  Enter to open  ·  Esc to close")
            hint.setObjectName("quickJumpHint")
            layout.addWidget(hint)

        def open(self):
            self.field.clear()
            self._render()
            width = min(_WIDTH, max(260, window.width() - 2 * theme.SPACE_L))
            self.setFixedWidth(width)
            self.adjustSize()
            origin = window.mapToGlobal(QtCore.QPoint((window.width() - width) // 2, min(96, window.height() // 6)))
            self.move(origin)
            self.show()
            self.raise_()
            self.field.setFocus(QtCore.Qt.ShortcutFocusReason)

        def matches(self):
            return [self.results.item(row).data(QtCore.Qt.UserRole) for row in range(self.results.count())]

        def _render(self, _text=None):
            found = search(self.field.text(), items(), RESULT_LIMIT)
            self.results.clear()
            for item in found:
                row = QtWidgets.QListWidgetItem(item.path)
                row.setData(QtCore.Qt.UserRole, item)
                self.results.addItem(row)
            self.results.setVisible(bool(found))
            self.empty.setVisible(not found)
            if found:
                self.results.setCurrentRow(0)
                height = self.results.sizeHintForRow(0) * len(found) + 2 * self.results.frameWidth()
                self.results.setFixedHeight(height)
            if self.isVisible():
                self.adjustSize()

        def _move(self, step):
            count = self.results.count()
            if count:
                self.results.setCurrentRow((self.results.currentRow() + step) % count)

        def _open(self, row=None):
            row = row or self.results.currentItem()
            if row is None:
                return
            destination = row.data(QtCore.Qt.UserRole)
            self.hide()
            open_destination(destination)

        def eventFilter(self, watched, event):
            if watched is self.field and event.type() == QtCore.QEvent.KeyPress:
                key = event.key()
                if key in (QtCore.Qt.Key_Down, QtCore.Qt.Key_Up):
                    self._move(1 if key == QtCore.Qt.Key_Down else -1)
                    return True
                if key in (QtCore.Qt.Key_Return, QtCore.Qt.Key_Enter):
                    self._open()
                    return True
                if key == QtCore.Qt.Key_Escape:
                    self.hide()
                    return True
            return super().eventFilter(watched, event)

    return QuickJump()
