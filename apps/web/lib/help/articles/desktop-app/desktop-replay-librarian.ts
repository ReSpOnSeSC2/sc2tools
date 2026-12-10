import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "desktop-replay-librarian",
  title: "Replay Librarian",
  summary: "Preview new names and folders for your local replays, apply the changes, and undo the last run.",
  category: "desktop-app",
  audience: "all",
  order: 16,
  keywords: ["replay organizer", "rename replays", "replay folders", "season folders", "undo", "short games"],
  updated: "2026-12-03",
  body: [
    { type: "paragraph", text: "Open **Replays** in the desktop app and choose **Replay Librarian**. Pick the replay folder you want to organize. Start with a small folder to see how the names work for you." },
    { type: "heading", text: "Preview and apply changes", anchor: "preview-and-apply" },
    { type: "steps", items: [
      "Choose a filename preset or write your own template. The example updates as you type. Templates use the same fields as replay packs: date, matchup, result, opponent, map, and game ID.",
      "Turn on season folders to list the newest season first in StarCraft II’s default Date view and when sorting by name. Turn on **Put games under one minute in Short games** to put those replays in the **ZZZ - Short Games** folder below the season folders.",
      "Press **Preview changes** and review the before and after paths and the skipped files. **Apply preview** moves the files you reviewed. Editing the template or changing folders requires a new preview.",
      "Choose **Undo last run** to restore the prior names and folders. If a file is unavailable or the original name has been taken, the app leaves the replay where it is and reports the conflict.",
    ] },
    { type: "paragraph", text: "Replay Librarian keeps every replay. It adds a numbered suffix when two files would get the same name. Open files, online-only placeholders, and files still syncing or backing up appear under Skipped. Once they are available, preview the folder again." },
    { type: "heading", text: "Tidy new replays automatically", anchor: "automatic-tidying" },
    { type: "paragraph", text: "Turn on **Tidy new replays as they arrive** to organize new games after they sync and finish backing up. The app uses your saved template and folder options inside each watched replay folder. If another program has a new replay open, such as StarCraft II showing it, the app tries again for up to an hour. The switch starts off, and you can turn it off any time. Preview changes to save an updated template or folder options." },
  ],
  related: ["replay-folders", "desktop-app-recent-games", "replay-packs"],
};

export default article;
