"""Desktop preview and controls for the Replay Librarian."""
from __future__ import annotations

import logging
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from ..replay_librarian import LibrarianOptions
from ..replay_librarian_names import DEFAULT_TEMPLATE, PRESETS, TOKENS, ReplayDetails, file_stem, filename
from .qt_helpers import build_flow_layout

log = logging.getLogger(__name__)
_EXAMPLE = ReplayDetails(datetime(2026, 11, 28, tzinfo=timezone.utc), "ZvT", "Win", "Opponent",
                         "Goldenaura LE", "example-game", 580)


def build_replay_librarian_page(parent, *, QtCore, QtWidgets, service, folders, open_help):
    class PreviewRows(QtCore.QAbstractTableModel):
        def __init__(self, parent):
            super().__init__(parent)
            self.rows = ()

        def show_rows(self, rows):
            self.beginResetModel()
            self.rows = tuple(rows)
            self.endResetModel()

        def rowCount(self, parent=QtCore.QModelIndex()):
            return 0 if parent.isValid() else len(self.rows)

        def columnCount(self, parent=QtCore.QModelIndex()):
            return 0 if parent.isValid() else 2

        def headerData(self, section, orientation, role=QtCore.Qt.DisplayRole):
            if orientation == QtCore.Qt.Horizontal and role == QtCore.Qt.DisplayRole:
                return ("Before", "After or status")[section]
            return None

        def data(self, index, role=QtCore.Qt.DisplayRole):
            if index.isValid() and role in (QtCore.Qt.DisplayRole, QtCore.Qt.ToolTipRole):
                return self.rows[index.row()][index.column()]
            return None

    class LibrarianPage(QtWidgets.QScrollArea):
        done = QtCore.Signal(str, object, str)

        def __init__(self, parent):
            super().__init__(parent)
            self.setObjectName("replayLibrarianPage")
            self.setWidgetResizable(True)
            self.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.plan = None
            self.root = None
            self.undo_available = False
            self.loaded = False
            self.busy = False
            self._checks = ()
            self.content = QtWidgets.QWidget(self)
            self.setWidget(self.content)
            layout = QtWidgets.QVBoxLayout(self.content)
            layout.setContentsMargins(16, 12, 16, 16)
            layout.setSpacing(10)

            self._label(layout, "Replay Librarian", "h1")
            self._label(layout, "Preview new names and folders for your local StarCraft II replays.", "pageDescription")

            folder_row = QtWidgets.QHBoxLayout()
            self.folder = QtWidgets.QLineEdit()
            self.folder.setReadOnly(True)
            self.folder.setPlaceholderText("Choose a replay folder")
            self.folder.setAccessibleName("Replay folder")
            self.browse = QtWidgets.QPushButton("Browse…")
            self.browse.clicked.connect(self._choose_folder)
            folder_row.addWidget(self.folder, 1)
            folder_row.addWidget(self.browse)
            layout.addLayout(folder_row)

            templates = QtWidgets.QBoxLayout(QtWidgets.QBoxLayout.LeftToRight)
            self.templates = templates
            self.preset = QtWidgets.QComboBox()
            self.preset.addItems([*PRESETS, "Custom"])
            self.preset.setAccessibleName("Filename preset")
            self.preset.currentTextChanged.connect(self._set_preset)
            self.template = QtWidgets.QLineEdit(DEFAULT_TEMPLATE)
            self.template.setMaxLength(400)
            self.template.setAccessibleName("Filename template")
            self.template.textChanged.connect(self._update_example)
            templates.addWidget(self.preset)
            templates.addWidget(self.template, 1)
            layout.addLayout(templates)

            self._label(layout, "   ".join("{" + token + "}" for token in TOKENS), "muted")
            self.example = self._label(layout, "", "muted")
            self.season = QtWidgets.QCheckBox()
            self.shorts = QtWidgets.QCheckBox()
            self.auto = QtWidgets.QCheckBox()
            self.auto.setToolTip("Uses the selected template and folder options after newly synced replays finish backing up.")
            self._checks = (
                (self.season, "Put replays in", "season folders"),
                (self.shorts, "Put games under one minute", "in Short games"),
                (self.auto, "Tidy new replays", "as they arrive"),
            )
            for control, first, second in self._checks:
                control.setAccessibleName(f"{first} {second}")
                layout.addWidget(control)
            self.season.toggled.connect(self._invalidate)
            self.shorts.toggled.connect(self._invalidate)
            self.auto.toggled.connect(self._save_auto)

            self.status = self._label(layout, "Choose a replay folder to get started.", "muted")
            self.status.setAccessibleName("Replay Librarian status")
            self.model = PreviewRows(self)
            table = QtWidgets.QTableView()
            table.setModel(self.model)
            table.setAccessibleName("Replay file changes")
            table.setAlternatingRowColors(True)
            table.setWordWrap(False)
            table.setEditTriggers(QtWidgets.QAbstractItemView.NoEditTriggers)
            table.horizontalHeader().setSectionResizeMode(QtWidgets.QHeaderView.Stretch)
            table.verticalHeader().hide()
            table.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            table.setMinimumHeight(140)
            layout.addWidget(table, 1)

            action_row = QtWidgets.QWidget()
            actions = build_flow_layout(action_row, QtCore=QtCore, QtWidgets=QtWidgets)
            actions.setContentsMargins(0, 0, 0, 0)
            self.preview_button = QtWidgets.QPushButton("Preview changes")
            self.preview_button.setObjectName("primary")
            self.preview_button.clicked.connect(self._preview)
            self.apply_button = QtWidgets.QPushButton("Apply preview")
            self.apply_button.clicked.connect(self._apply)
            self.undo_button = QtWidgets.QPushButton("Undo last run")
            self.undo_button.clicked.connect(self._undo)
            help_button = QtWidgets.QPushButton("Help")
            help_button.clicked.connect(lambda: open_help("desktop-replay-librarian"))
            for button in (self.preview_button, self.apply_button, self.undo_button, help_button):
                actions.addWidget(button)
            layout.addWidget(action_row)
            self.done.connect(self._finished)
            self._update_example()
            self._fit_controls()

        @staticmethod
        def _label(layout, text, style):
            label = QtWidgets.QLabel(text)
            label.setObjectName(style)
            label.setTextFormat(QtCore.Qt.PlainText)
            label.setWordWrap(True)
            label.setMinimumWidth(0)
            layout.addWidget(label)
            return label

        def showEvent(self, event):
            super().showEvent(event)
            if self.root is None and (initial := next(iter(folders()), None)) is not None:
                self._set_folder(initial)
            if not self.loaded and not self.busy:
                self._start("load", lambda: (service.engine.options(), service.engine.can_undo()))
            elif not self.busy:
                self._start("undo-status", service.engine.can_undo)

        def resizeEvent(self, event):
            super().resizeEvent(event)
            self._fit_controls()

        def _fit_controls(self):
            if not self._checks:
                return
            available = self.viewport().width() - 32
            self.templates.setDirection(
                QtWidgets.QBoxLayout.TopToBottom if available < 455 else QtWidgets.QBoxLayout.LeftToRight,
            )
            for control, first, second in self._checks:
                full_text = f"{first} {second}"
                text = full_text if control.fontMetrics().horizontalAdvance(full_text) + 44 <= available else f"{first}\n{second}"
                if text != control.text():
                    control.setText(text)

        def _choices(self):
            return LibrarianOptions(self.template.text(), self.season.isChecked(), self.shorts.isChecked(),
                                    self.auto.isChecked())

        def _set_folder(self, folder):
            self.root = Path(folder)
            self.folder.setText(str(self.root))
            self.folder.setToolTip(str(self.root))
            self._invalidate()
            self.status.setText("Preview changes to see which files would move.")

        def _choose_folder(self):
            choice = QtWidgets.QFileDialog.getExistingDirectory(self, "Choose a replay folder", str(self.root or ""))
            if choice:
                self._set_folder(choice)

        def _set_preset(self, preset):
            if preset in PRESETS:
                self.template.setText(PRESETS[preset])

        def _update_example(self, *_):
            template = self.template.text()
            preset = next((title for title, value in PRESETS.items() if template == value), "Custom")
            blocker = QtCore.QSignalBlocker(self.preset)
            self.preset.setCurrentText(preset)
            del blocker
            try:
                self.example.setText("Example  " + filename(file_stem(template, _EXAMPLE)))
                self.valid = True
            except ValueError as exc:
                self.example.setText(str(exc))
                self.valid = False
            self._invalidate()

        def _invalidate(self, *_):
            if self.plan is not None:
                self.plan = None
                self.model.show_rows(())
                self.status.setText("Preview again to apply the current settings.")
            self._controls()

        def _controls(self):
            editing = not self.busy
            can_apply = self.plan is not None and bool(self.plan.moves)
            for widget in (self.browse, self.preset, self.template, self.season, self.shorts):
                widget.setEnabled(editing)
            self.auto.setEnabled(editing and (self.valid or self.auto.isChecked()))
            self.preview_button.setEnabled(editing and self.root is not None and self.valid)
            self.apply_button.setEnabled(editing and can_apply)
            self.undo_button.setEnabled(editing and self.undo_available)
            for button, primary in ((self.preview_button, not can_apply), (self.apply_button, can_apply)):
                name = "primary" if primary else ""
                if button.objectName() != name:
                    button.setObjectName(name)
                    button.style().unpolish(button)
                    button.style().polish(button)

        def _preview(self):
            root, options = self.root, self._choices()
            self._start("preview", lambda: self._make_preview(root, options))
            self.status.setText("Reading replay metadata…")

        def _make_preview(self, root, options):
            plan = service.engine.preview(root, options)
            reasons = Counter(reason for _, reason in plan.skipped)
            log.info("replay_librarian_preview root=%s planned=%d unchanged=%d skipped=%d reasons=%s",
                     root, len(plan.moves), plan.unchanged, len(plan.skipped), reasons.most_common(5))
            service.save_options(options)
            return plan

        def _apply(self):
            if self.plan is None:
                return
            plan = self.plan
            self._start("apply", lambda: self._apply_preview(plan))
            self.status.setText("Applying the preview…")

        def _apply_preview(self, plan):
            outcome = service.engine.apply(plan)
            skipped = outcome.skipped[len(plan.skipped):]
            reasons = Counter(reason for _, reason in skipped)
            log.info("replay_librarian_apply root=%s planned=%d moved=%d skipped=%d reasons=%s",
                     plan.root, len(plan.moves), outcome.changed, len(skipped), reasons.most_common(5))
            return outcome, service.engine.can_undo()

        def _undo(self):
            self._start("undo", lambda: (service.engine.undo(), service.engine.can_undo()))
            self.status.setText("Restoring the original paths…")

        def _save_auto(self, *_):
            if self.loaded and not self.busy:
                options = self._choices()
                valid = self.valid
                self._start("auto", lambda: self._write_auto(options, valid))

        @staticmethod
        def _write_auto(options, valid):
            if not valid:
                saved = service.engine.options()
                options = LibrarianOptions(saved.template, saved.by_season, saved.short_games)
            service.save_options(options)

        def _start(self, operation, callback):
            self.busy = True
            self._controls()
            completed = self.done

            class Task(QtCore.QRunnable):
                def run(self):
                    try:
                        result, error = callback(), ""
                    except (OSError, ValueError) as exc:
                        result, error = None, str(exc)
                    except Exception:
                        log.exception("replay_librarian_page_operation_failed")
                        result, error = None, "Replay Librarian could not finish. Try again or check the Activity log."
                    try:
                        completed.emit(operation, result, error)
                    except RuntimeError:
                        pass  # The desktop window closed during the operation.

            QtCore.QThreadPool.globalInstance().start(Task())

        def _finished(self, operation, result, error):
            self.busy = False
            if error:
                self.status.setText(error)
                if operation == "auto":
                    blocker = QtCore.QSignalBlocker(self.auto)
                    self.auto.setChecked(not self.auto.isChecked())
                    del blocker
            elif operation == "load":
                options, self.undo_available = result
                self.template.setText(options.template)
                self.season.setChecked(options.by_season)
                self.shorts.setChecked(options.short_games)
                self.auto.setChecked(options.automatic)
                self.loaded = True
            elif operation == "preview":
                self.plan = result
                self.model.show_rows([
                    *((str(move.source.relative_to(result.root)), str(move.target.relative_to(result.root))) for move in result.moves),
                    *((str(path.relative_to(result.root)), reason) for path, reason in result.skipped),
                ])
                self.status.setText(f"{len(result.moves):,} to move · {result.unchanged:,} unchanged · {len(result.skipped):,} skipped")
            elif operation in ("apply", "undo"):
                outcome, self.undo_available = result
                self.plan = None
                self.model.show_rows((str(path), reason) for path, reason in outcome.skipped)
                completion = "moved" if operation == "apply" else "restored"
                self.status.setText(f"{outcome.changed:,} {completion} · {len(outcome.skipped):,} skipped")
            elif operation == "auto":
                self.status.setText("Automatic tidying is on." if self.auto.isChecked() else "Automatic tidying is off.")
            elif operation == "undo-status":
                self.undo_available = result
            self._controls()

    return LibrarianPage(parent)
