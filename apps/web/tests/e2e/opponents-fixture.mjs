import { openAppChromeFixture } from "./appearance-more-fixture.mjs";

const source = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { AppChrome } from "@/components/chrome/AppChrome";
  import { AnalyzerFilterCard } from "@/components/dashboard/AnalyzerControls";
  import { OpponentsRoute } from "@/components/analyzer/OpponentsRoute";
  import { FiltersContext, defaultAnalyzerFilters } from "@/lib/filterContext";

  function Opponents() {
    const [filters, setFilters] = useState(() => ({ ...defaultAnalyzerFilters(), regions: "NA,EU,PTR", map_pool: "all" }));
    return <AppChrome>
      <FiltersContext.Provider value={{ filters, setFilters, dbRev: 1, bumpRev() {}, seasons: [] }}>
        <div className="space-y-5">
          <AnalyzerFilterCard />
          <OpponentsRoute />
        </div>
      </FiltersContext.Provider>
    </AppChrome>;
  }
  createRoot(document.getElementById("root")).render(<Opponents />);
`;

/** Real signed-in layout, filter controls, highlights and populated history.
 * The shared fixture intercepts all requests, including these read-only POSTs.
 * @param {import('@playwright/test').Page} page
 * @param {'light'|'dark'} theme
 * @param {string} [viewport]
 */
export async function openOpponentsFixture(page, theme, viewport) {
  const items = ["Neon", "IIIIIIIIIIII", "Frost", "Dawn"].map((name, i) => ({
    name, pulseId: "player-" + i, pulseCharacterId: String(101 + i), region: "EU",
    race: ["P", "T", "Z", "P"][i], revealedName: i === 1 ? "NorthernLights" : null,
    wins: [11, 0, 5, 1][i], losses: [3, 6, 0, 1][i], mmr: 4200 + i,
    lastPlayed: new Date(Date.now() - i * 3600000).toISOString(),
  }));
  const impacts = items.slice(0, 2).map((item, i) => ({
    ...item, opponentRace: item.race, pairs: 3, netMmr: i ? -30 : 60, mmrWon: i ? 0 : 60, mmrLost: i ? 30 : 0,
  }));
  const api = new Map([
    ["GET /v1/me", { userId: "more-fixture-owner", games: { total: 27, latest: items[0].lastPlayed } }],
    ["GET /v1/coaching/me", { role: "none" }],
    ["GET /v1/game-accounts", { items: [] }],
    ["GET /v1/random-summary", { perRace: { Protoss: { games: 20 }, Zerg: { games: 7 } } }],
    ["GET /v1/me/preferences/opponentScouting", { groupByPlayer: true }],
    ["GET /v1/me/preferences/rivals", { keys: [] }],
    ["GET /v1/opponents", { items, nextBefore: null }],
    ["GET /v1/opponents/pulse-links", { links: {}, partial: false }],
    ["GET /v1/opponents/account-labels", { labels: {}, partial: false }],
    ["GET /v1/mmr-by-matchup/opponents", { items: impacts, totalOpponents: impacts.length,
      summary: { netMmr: 30, mmrWon: 60, mmrLost: 30, pairs: 6, opponents: 2, mostMmrGainedFrom: impacts[0], mostMmrLostTo: impacts[1] } }],
    ["POST /v1/rivals/summary", { hasAnyGames: true, recentComplete: true, weekGames: { "player-0": 3 }, rivals: [] }],
    ["POST /v1/player-channels/resolve", { players: [{ pulseCharacterId: "102", channels: { twitch: "https://www.twitch.tv/fixture" } }] }],
  ]);
  const evidence = await openAppChromeFixture(page, theme, { source, pathname: "/app/opponents", api, viewport });
  await page.getByRole("note", { name: "Current filters" }).waitFor();
  await page.locator('[aria-label="Opponent history"]').getByText("Neon", { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return evidence;
}
