/** Shared colors for canvas and Open Graph report renderers. */
export const shareReportPalette = {
  fight: "#ffd15c",
  streamBackground: "linear-gradient(135deg, #101e2c, #10151d)",
  streamText: "#edf6ff",
  streamAccent: "#79e5de",
  zerg: "#c091f0",
  opponent: "#f07483",
  owner: "#42e0db",
  protoss: "#67bcff",
  terran: "#e8a25d",
  weeklyMuted: "#b6c9d5",
  weeklyAccent: "#35d8d0",
  weeklyDetails: "#c3d4e0",
  weeklyTile: "#202d3a",
  weeklyText: "#f4f9fc",
  replayText: "#e7edf0",
  replayWin: "#5edb9c",
  replayLoss: "#ff7b82",
  replayAccent: "#3ce0d6",
  replayMuted: "#9aa3b2",
  replayBorder: "2px solid #157d8c",
  replayBackgroundColor: "#06090e",
  replayBackgroundImage: "radial-gradient(ellipse 900px 520px at 100% 0%, #157d8c55 0%, #06090e 58%)",
} as const;

/** Shared by the unit tier board and its downloadable image. */
export const unitTierBoardPalette = {
  ranks: {
    S: "#f48690",
    A: "#f9ae74",
    B: "#f5cf79",
    C: "#b9d984",
    D: "#78cfb4",
    Unranked: "#8490a4",
  },
  rankInk: "#1a1720",
  image: {
    background: "#101620",
    lane: "#191f2b",
    tile: "#242f3d",
    edge: "#354357",
  },
} as const;
