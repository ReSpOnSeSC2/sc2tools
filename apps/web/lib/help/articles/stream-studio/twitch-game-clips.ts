import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "twitch-game-clips",
  title: "Make Twitch clips from StarCraft II games",
  summary: "Choose the moments to clip, find the results in Stream Dock, and share selected clips publicly.",
  category: "stream-studio",
  audience: "streamer",
  order: 18,
  keywords: ["twitch clips", "game clips", "stream dock", "clip wall", "portrait clip", "vertical clip"],
  updated: "2026-11-30",
  body: [
    { type: "heading", text: "Turn on automatic game clips", anchor: "automatic-clips" },
    { type: "steps", items: [
      "Open Settings → Chat & alerts → Twitch game clips, then choose **Connect clips** and allow the Twitch clip permission.",
      "Turn on **Create clips after live games**, choose a length from 5 to 60 seconds, and choose the moments to clip. Available moments include a unit killing at least five enemy units, a decisive fight, and a win.",
      "Save your changes. The desktop app sends game timing from newly synced 1v1 replays. Clip creation also needs a matching Twitch broadcast with VODs available.",
    ] },
    { type: "settingsLink", label: "Open Twitch clip settings", href: "/settings?tab=chat#twitch-clips" },
    { type: "heading", text: "Find clips in Stream Dock", anchor: "stream-dock" },
    { type: "paragraph", text: "In Stream Dock, open **Clips** and expand **Twitch clips**. Open a confirmed clip on Twitch, copy its link, or request a landscape or vertical download. The Dock shows pending and unconfirmed results so you can check Twitch for the clip." },
    { type: "heading", text: "Share clips on the Clip Wall", anchor: "clip-wall" },
    { type: "paragraph", text: "Turn on **List my clips on the public clip wall** to share confirmed clips on the [Clip Wall](/clip-wall). Visitors can filter by race or unit. The switch starts off. Turning it off removes your channel and clips from the wall." },
  ],
  related: ["obs-replay-clips", "stream-dock", "viewer-engagement"],
};

export default article;
