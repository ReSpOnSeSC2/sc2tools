import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "twitch-game-clips",
  title: "Create Twitch clips and share them on the Clip Wall",
  summary: "Add an existing Twitch clip to the Clip Wall, remove a clip you shared, or set up automatic clips for live games.",
  category: "stream-studio",
  audience: "streamer",
  order: 18,
  keywords: ["twitch clips", "game clips", "stream dock", "clip wall", "portrait clip", "vertical clip"],
  updated: "2026-12-13",
  body: [
    { type: "heading", text: "Add a clip to the Clip Wall", anchor: "clip-wall" },
    { type: "steps", items: [
      "Choose [Add a clip](/clip-wall#add-clip) on the Clip Wall and sign in if prompted.",
      "If your channel needs permission, choose **Connect clips**, approve access on Twitch, then return and choose **Refresh clip permission**.",
      "Pick a StarCraft II clip from your connected Twitch channel. The picker checks up to 20 clips from the past 30 days. If yours is older or missing, paste its Twitch clip link.",
      "Use **Preview on Twitch** to check the clip, then choose **Share publicly**. Anyone can see the Twitch title and your channel on the wall.",
    ] },
    { type: "paragraph", text: "The wall shows the 40 latest shares for up to seven days from the day you share them. You can leave automatic sharing off. The wall accepts Twitch clips only and doesn’t support file uploads." },
    { type: "paragraph", text: "To take down a share, open **Add a clip** and choose **Remove** under **Clips you shared**. The clip stays on Twitch. Removing a share leaves automatic sharing unchanged." },
    { type: "heading", text: "Turn on automatic game clips", anchor: "automatic-clips" },
    { type: "steps", items: [
      "Open Settings → Chat & alerts → Twitch automation → Twitch game clips. If needed, choose **Connect clips**, approve access on Twitch and choose **Refresh clip permission**.",
      "Turn on **Create clips after live games**, choose a length from 5 to 60 seconds, and choose the moments to clip. Available moments include a unit killing at least five enemy units, a decisive fight, and a win.",
      "Save your changes. The desktop app sends game timing from newly synced 1v1 replays. Clip creation also needs a matching Twitch broadcast with VODs available.",
    ] },
    { type: "paragraph", text: "To share automatically, turn on **List my clips on the public clip wall** and save. The wall ranks the top 40 confirmed SC2 Tools clips from the past seven days where one unit got at least five kills. Visitors can filter by race or unit." },
    { type: "callout", tone: "warning", text: "Turning off automatic sharing and saving also removes all clips you shared individually from the wall. Your original Twitch clips stay on Twitch." },
    { type: "settingsLink", label: "Open Twitch clip settings", href: "/settings?tab=chat#twitch-clips" },
    { type: "heading", text: "Find clips in Stream Dock", anchor: "stream-dock" },
    { type: "paragraph", text: "In Stream Dock, open **Clips** and expand **Twitch clips**. Choose **Add to Clip Wall** on a confirmed clip to open the sharing form with its link filled in. You can also open a clip on Twitch, copy its link, or request a landscape or vertical download." },
  ],
  related: ["obs-replay-clips", "stream-dock", "viewer-engagement"],
};

export default article;
