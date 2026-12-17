import type { HelpArticle } from "@/lib/help/types";

const article: HelpArticle = {
  slug: "multi-platform-chat",
  title: "Multi-platform chat (Twitch · Kick · YouTube · TikTok)",
  summary:
    "Merge Twitch, Kick, YouTube and TikTok chat into one Browser Source, with alert sounds, chat read-aloud and on-device translation.",
  category: "stream-studio",
  audience: "streamer",
  signedInOnly: true,
  order: 2,
  keywords: [
    "multichat",
    "translate",
    "chat overlay",
    "platform cards",
    "twitch",
    "kick",
    "youtube",
    "tiktok",
    "chatroom id",
    "alert sounds",
    "text to speech",
    "tts",
    "translation",
  ],
  updated: "2026-12-16",
  body: [
    {
      type: "paragraph",
      text: "One Browser Source merges all four chats. Setup per platform, in **Chat & alerts**:",
    },
    {
      type: "list",
      items: [
        "**Twitch** — channel name only (anonymous read-only connection, no OAuth).",
        "**Kick** — channel name plus a one-time chatroom-id detection; if Kick's bot protection blocks it, the guided manual flow walks you through a copy-paste.",
        "**YouTube** — channel handle or URL; the chats from your public live broadcasts, including separate landscape and vertical streams, are combined automatically. Use a live-video URL to follow only that broadcast.",
        "**TikTok** — @username only, **no stream key needed**. Offline, the widget idles and reconnects when you go live.",
      ],
    },
    {
      type: "paragraph",
      text: "From the same page you control the full appearance studio (live preview), alert sounds (50+ bundled real recordings and synth effects, plus your own via link / upload / typed voice line — note that famous copyrighted clips can trigger VOD muting), text-to-speech chat readout, and free on-device translation.",
    },
    { type: "settingsLink", label: "Open Settings → Chat & alerts", href: "/settings?tab=chat" },
    { type: "heading", text: "Show subscriber alerts in OBS", anchor: "subscriber-alerts" },
    { type: "paragraph", text: "In **Connected accounts**, check that Twitch, Kick and YouTube show **Notifications ready** for the channels you stream on. Chat can be connected separately. TikTok events come through the live chat connection while you are live." },
    { type: "paragraph", text: "Enable **Event alerts** under **Overlay → Widgets**. Add that Browser Source above your video in each live and between-games scene. Reuse the same source where possible and keep audio enabled on one copy. Set **Alert sounds** and choose the **Follow** sound and visual for free YouTube subscriptions. Paid YouTube memberships use **Member**." },
    { type: "paragraph", text: "YouTube only shares public subscriber names. While YouTube live chat is active and the public count is below 1,000, SC2 Tools also checks for a net gain. It waits one more check for names before showing an anonymous update such as **+3 subscribers**. A delayed name can still appear later. Unsubscribes can offset gains, and YouTube can delay or round totals. The first count sets a baseline and anonymous updates earn no loyalty points." },
    { type: "heading", text: "Show each message in its own card", anchor: "platform-cards" },
    { type: "paragraph", text: "Under **Settings → Streaming → Chat & alerts → Appearance**, choose **Platform cards**. The live preview shows how each Twitch, Kick, YouTube and TikTok message looks in its own card. Choose **Save chat settings** to apply the style to your existing Multi-platform chat Browser Source in OBS." },
    { type: "settingsLink", label: "Open chat appearance", href: "/settings?tab=chat#appearance" },
    { type: "paragraph", text: "If you’re adding chat to OBS for the first time, copy the **Multi-platform chat** URL from **Overlay → Widgets**. Set the Browser Source size and move it to the corner where you want the cards to appear." },
    { type: "heading", text: "Send replies from the Dock", anchor: "send-replies" },
    { type: "paragraph", text: "Open the Stream Dock's **Chat** section and type below the feed. **All available** selects every platform ready to send; the platform checkboxes let you choose one or several destinations. Choose **Connect chat sending** under Connected accounts to authorize Twitch, Kick or YouTube. A connected Twitch bot for the same channel can send as its bot account. The Dock reports sent, queued or failed separately for each destination. TikTok remains receive-only here; use TikTok LIVE to reply." },
    { type: "heading", text: "Disconnect a connected account", anchor: "disconnect" },
    { type: "paragraph", text: "In **Settings → Chat & alerts → Connected accounts**, choose **Disconnect** beside Twitch, Kick or YouTube. Check the platform named in the confirmation: disconnecting stops its notifications, chat sending and authorized stream controls. Choose **Disconnect Twitch**, **Disconnect Kick** or **Disconnect YouTube** to approve that account, or **Cancel** to keep it connected. Escape and closing the confirmation also cancel. No account is disconnected just by opening this confirmation." },
    { type: "paragraph", text: "Changing your signed-in account or replacing a connection cancels an earlier confirmation. If the result cannot be confirmed, check the account's current status before trying again. A new attempt asks for your approval again. Connecting notification alerts and granting stream-control permission remain separate choices." },
  ],
  related: ["obs-overlay-setup", "viewer-engagement", "troubleshooting-and-support"],
};

export default article;
