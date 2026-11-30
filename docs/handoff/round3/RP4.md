# RP4 Replay Librarian in Recent games

The **Replay Librarian** tab opens from **Recent games**. It includes four filename presets, an editable template with a live example, optional season and short-game folders, a before-and-after preview, and Undo. The desktop app processes the file scan away from the Qt thread.

Automatic tidying starts off. When enabled it uses the saved options for newly synced replays inside the watched folder after their original files finish backing up. A busy replay stays in the local retry list while the desktop app is running.

The desktop layout test uses temporary files and verifies the preview, apply, undo, automatic toggle, and smallest-width form layout. The native app renders the page with its existing dark skins. The [contact sheet](../screenshots/round3-RP4-contact-sheet.jpg) shows the prior Replay view alongside the librarian at standard and 425 px widths. The [Replay Librarian help article](../../../apps/web/lib/help/articles/desktop-app/desktop-replay-librarian.ts) covers manual and automatic operation.

Owner checks

- Open **Recent games → Replay Librarian** and preview your preferred template.
- Apply it to one small folder, then choose **Undo last run**.
- Optionally enable automatic tidying, play a new 1v1 game, and confirm its file is organized after sync and backup.
