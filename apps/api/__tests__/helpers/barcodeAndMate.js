// @ts-nocheck
"use strict";

/**
 * SC2Pulse with two players who share one barcode spelling and play in a
 * team together: ``OWN``, rated 3400, and its team mate ``MATE``, a known
 * pro rated 5600. Every name and number is made up.
 */

const BARCODE = "IIIIIIIIIIII";
const HANDLE = "2-S2-1-5550001";
const MATES_HANDLE = "2-S2-1-5550002";
const OWN = { id: 9001, battlenetId: 5550001, rating: 3400 };
const MATE = { id: 9002, battlenetId: 5550002, rating: 5600, proNickname: "Talonveil" };
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const memberOf = ({ id, battlenetId, proNickname, hidden, restrictions }) => ({
  character: { id, realm: 1, region: "EU", battlenetId, name: `${BARCODE}#7` },
  account: { id: 70000 + id, battleTag: "Owner#1234", hidden: hidden ?? null },
  raceGames: { TERRAN: 200 },
  ...(proNickname ? { proId: 5, proNickname } : {}),
  ...(restrictions === undefined ? {} : { restrictions }),
});

/** SC2Pulse's answers about the two. ``exact`` replaces the one for handles, ``teams`` the one for
 * ratings. A player who is not ``ranked`` has no team this season. */
function sc2pulse({ own = OWN, exact, teams } = {}) {
  const players = [own, MATE];
  return jest.fn(async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/season/list/all")) return json([{ battlenetId: 60, region: "EU" }]);
    if (pathname.endsWith("/group/character/full")) {
      if (exact) return exact();
      const handles = searchParams.get("toonHandle").split(",");
      const found = players.filter((player) => handles.includes(`2-S2-1-${player.battlenetId}`));
      return json(found.map((player) => ({ members: memberOf(player), totalGamesPlayed: 200 })));
    }
    if (pathname.endsWith("/group/team")) {
      if (teams) return teams();
      const ids = searchParams.getAll("characterId");
      return json(players.filter((player) => ids.includes(String(player.id)) && player.ranked !== false).map((player) => ({
        id: player.id, rating: player.rating, region: "EU", lastPlayed: "2026-12-30T10:00:00Z", members: [memberOf(player)],
      })));
    }
    throw new Error(`unexpected url: ${url}`);
  });
}
/** SC2Pulse without the first player. */
const withNobody = () => sc2pulse({ own: { ...OWN, battlenetId: 1 } });
/** SC2Pulse, with something else happening just before its first answer to a request with ``part``. */
function interrupted(part, happens, world) {
  const answers = sc2pulse(world);
  let isDone = false;
  return jest.fn(async (url) => {
    if (url.includes(part) && !isDone) {
      isDone = true;
      await happens();
    }
    return answers(url);
  });
}
const exactRequests = (fetchImpl) => fetchImpl.mock.calls.filter(([url]) => url.includes("toonHandle=")).length;
const isDown = () => new Response("", { status: 503 });

module.exports = {
  BARCODE, HANDLE, MATES_HANDLE, OWN, MATE, HOUR_MS, DAY_MS,
  sc2pulse, withNobody, interrupted, exactRequests, isDown,
};
