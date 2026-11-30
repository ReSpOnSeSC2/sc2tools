export const TOOLS_PATH = "/tools";
export const TOOLS_SEARCH_DESCRIPTION = "Find SC2 Daily, Daily Scout, Match Rooms, Ladder Balance, Claim Builder, Balance Receipts, Whine Permit, Replay Verdict, Balance Court, Wrapped and Replay Career";

export const STUDY_TOOL_LINKS = [
  { key: "fight-calculator", href: "/fight-calculator", label: "Fight Calculator", description: "Compare two StarCraft II armies" },
  { key: "unit-tier-lists", href: "/unit-tier-lists", label: "Unit Tier Lists", description: "Rank units by matchup" },
] as const;

export const STREAM_VIEWER_LINKS = [
  { key: "live", href: "/live", label: "Live streams", description: "Find StarCraft II channels on Twitch and Kick" },
  { key: "clip-wall", href: "/clip-wall", label: "Clip Wall", description: "Browse shared StarCraft II clips when the wall is available" },
] as const;

export const PUBLIC_TOOL_SHORTCUTS = [...STUDY_TOOL_LINKS, ...STREAM_VIEWER_LINKS] as const;
