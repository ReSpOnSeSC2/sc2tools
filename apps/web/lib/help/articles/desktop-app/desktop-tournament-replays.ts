import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "desktop-tournament-replays",
  title: "Watch replays in StarCraft II",
  summary: "Open a replay from SC2 Tools, send it to your gaming PC, or browse a tournament replay pack.",
  category: "desktop-app",
  audience: "all",
  related: ["desktop-app-import", "desktop-replay-librarian"],
  keywords: ["open in StarCraft", "watch later", "tournament", "pro replays", "replay pack"],
  updated: "2026-12-03",
  body: [
    { type: "heading", text: "Open a replay from the website", anchor: "open-a-replay" },
    { type: "paragraph", text: "Select **Open in StarCraft** next to a downloadable replay, choose your paired PC, then choose **Open now**. The PC needs the latest desktop agent, access to that replay and the matching StarCraft II build." },
    { type: "paragraph", text: "**Send to my PC** queues a copy in the PC’s **Watch later** folder. The agent checks for queued replays when it connects and while it’s online. Use **Download replay** to save the original in your browser." },
    { type: "paragraph", text: "On your PC, choose **Replays → Recent games → Open Watch later** in the desktop app to find the saved files." },
    { type: "paragraph", text: "On Windows, Watch later is usually at `%LOCALAPPDATA%\\sc2tools\\Watch later`. If that folder overlaps with your sync library, the agent uses `Downloads\\SC2 Tools\\Watch later` when available." },
    { type: "heading", text: "Browse tournament replays", anchor: "tournament-replays" },
    { type: "paragraph", text: "In the desktop app, open **Replays → Pro replays** and pick a tournament. Select **Download pack** if available. For browser downloads, follow **Download pack in browser**, save the ZIP, then choose **Import ZIP** in the agent. Some packs require a membership with the publisher." },
    { type: "paragraph", text: "Filter games by player, race or map, then select **Open in StarCraft**. The replays stay in **Watch later**, outside the folders the agent syncs." },
  ],
};

export default article;
