"""Replays tab for tournament replay packs."""
from __future__ import annotations

from html import escape
from pathlib import Path
import threading

from ..pro_replays import PackError
from ..reanalysis import ItemFailure
from . import theme
from .qt_helpers import page_description, scrolling_page


def build_pro_replays_page(parent, *, QtCore, QtWidgets, library, open_help):
    scroll = QtWidgets.QScrollArea(parent)
    grid = scrolling_page(scroll, QtWidgets=QtWidgets)
    grid.setContentsMargins(16, 14, 16, 14)
    grid.setSpacing(9)

    title = QtWidgets.QLabel("Pro replays")
    title.setObjectName("h1")
    grid.addWidget(title)
    grid.addWidget(page_description("Get a tournament replay pack, then choose a match to watch in StarCraft II.", QtWidgets))

    pack_label = QtWidgets.QLabel("Tournament pack")
    pack_selector = QtWidgets.QComboBox()
    pack_selector.setMinimumHeight(36)
    pack_selector.setAccessibleName(pack_label.text())
    pack_selector.setSizeAdjustPolicy(QtWidgets.QComboBox.AdjustToMinimumContentsLengthWithIcon)
    pack_selector.setMinimumContentsLength(12)
    pack_label.setBuddy(pack_selector)
    for pack in library.catalog:
        pack_selector.addItem(pack.name, pack.id)
    grid.addWidget(pack_label)
    grid.addWidget(pack_selector)

    terms = page_description("", QtWidgets)
    terms.setTextFormat(QtCore.Qt.RichText)
    terms.setOpenExternalLinks(True)
    terms.setTextInteractionFlags(QtCore.Qt.TextBrowserInteraction)
    grid.addWidget(terms)

    controls = QtWidgets.QHBoxLayout()
    download = QtWidgets.QPushButton("Download pack")
    download.setObjectName("primary")
    download.setMinimumHeight(36)
    help_button = QtWidgets.QPushButton("Replay help")
    help_button.setMinimumHeight(36)
    help_button.clicked.connect(lambda: open_help("desktop-tournament-replays"))
    controls.addWidget(download)
    controls.addWidget(help_button)
    controls.addStretch()
    grid.addLayout(controls)

    game_label = QtWidgets.QLabel("Games in this pack")
    search = QtWidgets.QLineEdit()
    search.setPlaceholderText("Filter by player, race, or map")
    search.setAccessibleName("Filter tournament replays")
    search.setMinimumHeight(36)
    games = QtWidgets.QListWidget()
    games.setMinimumHeight(190)
    games.setWordWrap(True)
    games.setTextElideMode(QtCore.Qt.ElideNone)
    games.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
    games.setAccessibleName(game_label.text())
    game_label.setBuddy(games)
    grid.addWidget(game_label)
    grid.addWidget(search)
    grid.addWidget(games)
    play = QtWidgets.QPushButton("Open in StarCraft")
    play.setObjectName("primary")
    play.setMinimumHeight(36)
    grid.addWidget(play, alignment=QtCore.Qt.AlignLeft)
    status = page_description("", QtWidgets)
    status.setAccessibleName("Replay pack status")
    grid.addWidget(status)
    grid.addStretch()

    class Results(QtCore.QObject):
        received = QtCore.Signal(str, object, str)

    results = Results(scroll)
    rows, pending = [], False

    def update_buttons():
        pack_selector.setEnabled(not pending and bool(library.catalog))
        download.setEnabled(not pending and pack_selector.currentIndex() >= 0 and not rows)
        play.setEnabled(not pending and 0 <= games.currentRow() < len(rows))

    def set_games(value):
        rows[:] = value
        refresh_games()

    def refresh_games():
        query = search.text().strip().casefold()
        games.clear()
        for index, row in enumerate(rows):
            text = f"{row.players}\n{row.races}  ·  {row.map}  ·  {row.event}"
            if query and query not in text.casefold():
                continue
            item = QtWidgets.QListWidgetItem(text)
            item.setToolTip("<qt>" + escape(text).replace("\n", "<br>") + "</qt>")
            item.setData(QtCore.Qt.UserRole, index)
            games.addItem(item)
        if games.count():
            games.setCurrentRow(0)
        search.setEnabled(bool(rows))
        update_buttons()

    def finish(operation, value, error):
        nonlocal pending
        pending = False
        if error:
            status.setText(error)
        elif operation == "open":
            code, build = value.get("code"), value.get("build")
            message = {
                "opened": "Sent to StarCraft II.",
                "version_missing": f"StarCraft II build {build} is missing on this PC. The replay is saved in Watch later.",
                "install_unknown": "The agent couldn’t locate StarCraft II. The replay is saved in Watch later.",
                "open_failed": "Windows couldn’t open the replay. Check which app opens .SC2Replay files.",
            }
            status.setText(message.get(code, "The replay could not be opened."))
        else:
            set_games(value)
            status.setText(f"{len(value)} games available." if value else "No games saved for this tournament yet.")
        update_buttons()

    results.received.connect(finish, QtCore.Qt.QueuedConnection)

    def run(operation, work):
        nonlocal pending
        if pending:
            return
        pending = True
        update_buttons()

        def perform():
            value, error = None, ""
            try:
                value = work()
            except PackError as exc:
                error = str(exc)
            except (ItemFailure, OSError):
                error = "The agent couldn’t read or save this replay in Watch later."
            except Exception:
                error = "The replay request could not finish. Try again."
            try:
                results.received.emit(operation, value, error)
            except RuntimeError:
                pass  # The window closed while the worker was active.

        threading.Thread(target=perform, name="sc2tools-pro-replays", daemon=True).start()

    def select_pack():
        index = pack_selector.currentIndex()
        set_games([])
        if index < 0:
            terms.clear()
            status.setText("No tournament replay packs are available.")
            return
        pack = library.catalog[index]
        source_url = escape(pack.organizer_url, quote=True)
        browser_download = pack.download_url is None
        source_label = "Organizer page"
        instructions = ""
        if browser_download:
            source_label = "Download pack in browser"
            instructions = "<br>After the download finishes, select Import ZIP."
        download.setText("Import ZIP" if browser_download else "Download pack")
        terms.setText(
            f'{escape(pack.terms)} <a style="color: {theme.INFO}" href="{source_url}">{source_label}</a>{instructions}'
        )
        status.setText("Checking for downloaded games…")
        run("local", lambda: library.local(pack.id))

    def download_pack():
        index = pack_selector.currentIndex()
        if index < 0:
            return
        pack = library.catalog[index]
        if pack.download_url is None:
            filename, _ = QtWidgets.QFileDialog.getOpenFileName(
                scroll, "Import tournament replay ZIP", "", "ZIP files (*.zip)",
            )
            if filename:
                status.setText("Importing and checking the replay pack…")
                run("import", lambda: library.import_zip(pack.id, Path(filename)))
            return
        status.setText("Downloading and checking the replay pack…")
        run("download", lambda: library.fetch(pack.id))

    def open_game():
        pack_id, current = pack_selector.currentData(), games.currentItem()
        if pack_id and current is not None:
            replay = rows[current.data(QtCore.Qt.UserRole)]
            status.setText("Checking the replay and installed game version…")
            run("open", lambda: library.open(pack_id, replay))

    pack_selector.currentIndexChanged.connect(select_pack)
    search.textChanged.connect(refresh_games)
    games.currentRowChanged.connect(update_buttons)
    games.itemDoubleClicked.connect(open_game)
    download.clicked.connect(download_pack)
    play.clicked.connect(open_game)
    select_pack()
    return scroll
