export const TOOLS_PATH = "/tools";
export const TOOLS_SEARCH_DESCRIPTION = "Find SC2 Daily, Match Rooms, Ladder Balance, Claim Builder, Balance Receipts, Whine Permit, Replay Verdict, Balance Court, Wrapped and Replay Career";

export const STUDY_TOOL_LINKS = [
  { key: "unit-tier-lists", href: "/unit-tier-lists", label: "Unit Tier Lists", description: "Rank units by matchup" },
] as const;

export const STREAMS_NAV_LINK = {
  key: "live", href: "/live", label: "Streams", description: "Find StarCraft II channels on Twitch and Kick",
} as const;

export const CLIP_WALL_LINK = {
  key: "clip-wall", href: "/clip-wall", label: "Clip Wall", description: "Browse shared StarCraft II clips when the wall is available",
} as const;

export const PUBLIC_TOOL_SHORTCUTS = [...STUDY_TOOL_LINKS, CLIP_WALL_LINK] as const;
