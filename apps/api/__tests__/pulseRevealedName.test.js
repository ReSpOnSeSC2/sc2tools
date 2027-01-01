// @ts-nocheck
"use strict";

/**
 * Which pro nickname one rating lookup reports when it covers several
 * characters. SC2Pulse can hide one of them, which reads as "" so that a
 * nickname stored earlier goes. Every name and id here is made up.
 */

const { PulseMmrService } = require("../src/services/pulseMmr");

const OPEN = "7301001";
const HIDDEN = "7301002";
const PLAIN = "7301003";

/** One 1v1 team, shaped like SC2Pulse's. */
const team = (id, lastPlayed, member) => ({
  id: Number(id), rating: 4000, region: "US", lastPlayed: `2026-12-${lastPlayed}T10:00:00Z`,
  members: [{ zergGamesPlayed: 20, character: { id: Number(id) }, ...member }],
});
const TEAMS = {
  [OPEN]: team(OPEN, "01", { proNickname: "Emberfall", account: { hidden: null } }),
  [HIDDEN]: team(HIDDEN, "20", { proNickname: "Talonveil", account: { hidden: true } }),
  [PLAIN]: team(PLAIN, "25", { account: {} }),
};

/** @param {string[]} ids @param {object} [opts] */
async function revealed(ids, opts) {
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => (String(url).includes("/season/list/all")
      ? [{ battlenetId: 60, region: "US" }]
      : new URL(url).searchParams.getAll("characterId").map((id) => TEAMS[id])),
  });
  return (await new PulseMmrService({ fetchImpl }).getCurrentMmrForAny(ids, opts)).revealedName;
}

test.each([
  ["a name an open account gives", [OPEN], "Emberfall"],
  ["nothing, and not a missing answer, for a hidden account", [HIDDEN], ""],
  ["no answer for a character without a pro profile", [PLAIN], null],
  ["the open account's name, although the hidden one played later", [HIDDEN, OPEN], "Emberfall"],
  ["the hidden account over the one without a profile", [PLAIN, HIDDEN], ""],
])("reports %s", async (_what, ids, name) => {
  expect(await revealed(ids)).toBe(name);
  expect(await revealed(ids, { preferredRegion: "NA" })).toBe(name);
});
