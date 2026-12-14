"""Replay library scan progress, independent of normal game uploads."""
from __future__ import annotations

from datetime import datetime


PHASES = {
    "authorizing": "Checking re-sync eligibility…",
    "scanning": "Finding replay files…",
    "checking": "Checking saved analysis…",
    "uploading": "Updating replay analysis…",
    "paused": "Re-sync paused",
    "cancelling": "Stopping re-sync…",
    "completed": "Re-sync complete",
    "cancelled": "Re-sync cancelled",
    "failed": "Re-sync failed",
    "blocked": "Re-sync unavailable",
}
ACTIVE = {"authorizing", "scanning", "checking", "uploading", "paused", "cancelling"}


def count(status: dict, key: str) -> int:
    value = status.get(key)
    return value if type(value) is int and value > 0 else 0


def describe(status: dict) -> tuple[str, str]:
    phase = status.get("phase")
    title = PHASES.get(phase, "Re-sync status")
    if phase == "completed" and count(status, "failed"):
        title = "Re-sync finished with errors"
    if status.get("mode") == "force":
        title += " · Admin-approved full reprocessing"
    elif status.get("mode") == "incremental":
        title += " · Incremental"
    lines = []
    total = count(status, "total")
    if total or phase == "completed":
        lines.append(f"Checked {count(status, 'checked'):,} of {total:,} files")
        lines.append("  ·  ".join(f"{label} {count(status, key):,}" for key, label in (
            ("current", "Already current"), ("uploaded", "Uploaded"),
            ("archived", "Backups queued"), ("skipped", "Skipped"), ("failed", "Failed"))))
    raw_message = status.get("message")
    message = raw_message.strip() if isinstance(raw_message, str) else ""
    message = message.removeprefix(PHASES.get(phase, "") + ".").strip()
    if message:
        lines.append(message)
    elif phase == "paused":
        lines.append("Resume syncing to continue this run.")
    if phase == "completed" and count(status, "archived"):
        lines.append("Queued backups can finish after the analysis check.")
    when = status.get("nextAllowedAt")
    if phase not in ACTIVE and isinstance(when, str):
        try:
            date = datetime.fromisoformat(when.replace("Z", "+00:00")).astimezone()
            if date > datetime.now().astimezone() and date.strftime("%H:%M %Z") not in message:
                lines.append(f"Next regular re-sync available {date:%d %b %Y at %H:%M %Z}.")
        except (ValueError, OverflowError, OSError):
            pass
    return title, "\n".join(lines)


def build_resync_panel(window, *, QtCore, QtWidgets):
    """Render the same worker snapshot on Dashboard and in Maintenance."""
    panel = QtWidgets.QFrame()
    panel.setObjectName("card")
    layout = QtWidgets.QVBoxLayout(panel)
    title = QtWidgets.QLabel()
    title.setObjectName("h2")
    title.setWordWrap(True)
    layout.addWidget(title)
    scan = QtWidgets.QProgressBar()
    scan.setAccessibleName("Replay files checked")
    layout.addWidget(scan)
    details = QtWidgets.QLabel()
    details.setWordWrap(True)
    details.setTextFormat(QtCore.Qt.PlainText)
    details.setTextInteractionFlags(QtCore.Qt.TextSelectableByMouse)
    layout.addWidget(details)
    cancel = QtWidgets.QPushButton("Cancel re-sync")
    cancel.clicked.connect(window._cancel_resync)
    layout.addWidget(cancel)
    panel.hide()

    def paint(status):
        if not status:
            panel.hide()
            title.clear()
            details.clear()
            return
        phase = status["phase"]
        heading, copy = describe(status)
        title.setText(heading)
        details.setText(copy)
        details.setVisible(bool(copy))
        total = count(status, "total")
        scan.setVisible(phase in ACTIVE)
        scan.setRange(0, total)
        if total:
            scan.setValue(min(total, count(status, "checked")))
        cancel.setVisible(phase in ACTIVE and window._can_cancel_resync)
        cancel.setEnabled(phase != "cancelling")
        panel.show()

    window._resync_panels.append(paint)
    return panel
