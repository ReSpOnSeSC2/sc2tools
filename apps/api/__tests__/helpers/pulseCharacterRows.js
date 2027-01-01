// @ts-nocheck
"use strict";

/**
 * A stand-in for SC2Pulse's ``group/character/full`` endpoint, for the
 * suites around the account-record cache. Rows have the live shape; every
 * name and number in them is made up.
 */

const REGION_NAME = { 1: "US", 2: "EU", 3: "KR", 5: "CN" };
const REGION_CODE = { US: 1, EU: 2, KR: 3, CN: 5 };

/** One character row for a Battle.net handle (``<region>-S2-<realm>-<id>``). */
function entry({ id, handle, accountId, name = "IIIIIIIIIIII#733", battleTag = "Owner#4444", games = 300, pro, hidden = null, restrictions, ratingNow = null }) {
  const [region, , realm, battlenetId] = handle.split("-");
  return {
    leagueMax: 5,
    ratingMax: 4800,
    totalGamesPlayed: games,
    currentStats: { rating: ratingNow, gamesPlayed: ratingNow ? 12 : null, rank: ratingNow ? 40 : null },
    previousStats: { rating: null, gamesPlayed: null, rank: null },
    members: {
      character: { realm: Number(realm), name, id, accountId, region: REGION_NAME[region], battlenetId: Number(battlenetId) },
      account: { battleTag, id: accountId, partition: "GLOBAL", hidden },
      raceGames: { ZERG: games },
      ...(pro ? { proId: pro.id, proNickname: pro.nickname } : {}),
      ...(restrictions === undefined ? {} : { restrictions }),
    },
  };
}

/** One account's rows: a barcode first, then readable smurfs with more games each. */
function account(id, handles, extra = {}) {
  return handles.map((handle, i) => entry({
    id: id * 10 + i, handle, accountId: id, name: i === 0 ? "IIIIIIIIIIII#1" : `Smurf${i}#2`, games: 100 * (i + 1), ...extra,
  }));
}

const ok = (body) => ({ ok: true, status: 200, text: async () => (body === "" ? "" : JSON.stringify(body)) });
/** A failed answer; ``retryAfter`` is the header SC2Pulse may send with it. */
const fail = (status, retryAfter) => ({
  ok: false, status, text: async () => "",
  headers: { get: (name) => (name.toLowerCase() === "retry-after" && retryAfter !== undefined ? String(retryAfter) : null) },
});
/** How SC2Pulse says it knows none of the values asked for. */
const none = () => ({
  ok: false,
  status: 404,
  text: async () => JSON.stringify({
    type: "about:blank", title: "Not Found", status: 404,
    detail: "Flattened character group is empty", instance: "/sc2/api/group/character/full",
  }),
});
/** The comma-separated values a request URL asked for. */
const valuesOf = (url) => decodeURIComponent(url.split("=")[1]).split(",");
/** The calls a fetch mock received for one query parameter. */
const asks = (fetchImpl, parameter) => fetchImpl.mock.calls.filter(([url]) => url.includes(`?${parameter}=`));
const handleOf = (row) => {
  const character = row.members.character;
  return `${REGION_CODE[character.region]}-S2-${character.realm}-${character.battlenetId}`;
};

/** A fetch mock answering handle and account requests from ``characters``. */
function pulse(characters) {
  return jest.fn(async (url) => {
    const asked = new Set(valuesOf(url));
    const rows = characters.filter((row) => (url.includes("?toonHandle=")
      ? asked.has(handleOf(row)) : asked.has(String(row.members.account.id))));
    return rows.length ? ok(rows) : none();
  });
}

/**
 * A stored account record, as the identity cache writes it. ``others`` are
 * the handles of the account's other characters; without it they are not
 * listed. ``accountTag: null`` is a record whose answer SC2Pulse took back,
 * and ``"hidden"`` one it withholds, since ``at``: both keep the account and
 * the handles.
 */
function storedRecord(handle, { accountId = "7001", accountTag = "readable", others, at = new Date() } = {}) {
  const whose = { toonHandle: handle, at, accountId, ...(others ? { kin: [handle, ...others] } : {}) };
  const listed = (others || []).map((toonHandle, i) => ({
    pulseCharacterId: toonHandle.split("-").at(-1), toonHandle, name: `Smurf${i + 1}`, games: 40,
  }));
  const answer = accountTag === null || accountTag === "hidden" ? { ...(accountTag ? { accountTag, withheldAt: at } : {}) }
    : { name: "IIIIIIIIIIII", accountTag, accountName: "Owner", ...(others ? { roster: listed, rosterAt: at } : {}) };
  return { pulseCharacterId: handle.split("-").at(-1), identity: { ...whose, ...answer } };
}

module.exports = { entry, account, ok, fail, none, valuesOf, asks, pulse, storedRecord };
