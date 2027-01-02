// @ts-nocheck
"use strict";

/**
 * PulseMmrService — one player, and two current season numbers.
 *
 * NA, EU and KR share a season number, and China has its own. A character
 * lives in one region, so under the other number it usually has no team, and
 * SC2Pulse says that with HTTP 404 and an empty body (live 2027-01-01).
 *
 * Invariants:
 *   - that 404 is an answer, also for a caller that wants to hear of failures
 *   - a request that failed is never taken for one, nor is a 404 with a page in it
 *   - such a caller asks about the one region it knows, and nothing else
 */

const { PulseMmrService } = require("../src/services/pulseMmr");

const SEASONS = [["US", 69], ["EU", 69], ["KR", 69], ["CN", 60]].map(([region, battlenetId]) => ({ region, battlenetId }));
const json = (body) => new Response(JSON.stringify(body));
const team = (region = "EU") => () => json([
  { id: 1, region, league: { type: 5 }, rating: 4321, lastPlayed: "2026-12-30T10:00:00Z", members: [{ terranGamesPlayed: 40 }] },
]);
const none = () => new Response("", { status: 404 });
const isDown = () => new Response("", { status: 503 });
const isElsewhere = () => new Response("<html>Not Found</html>", { status: 404 });

/** SC2Pulse with its answer for each season number, and the numbers it was asked about. */
function pulse(answers) {
  const asked = [];
  const fetchImpl = async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/season/list/all")) return json(SEASONS);
    asked.push(searchParams.get("season"));
    return answers[searchParams.get("season")]();
  };
  return { service: new PulseMmrService({ fetchImpl }), asked };
}

describe("the ratings by race, for a caller that wants to hear of failures", () => {
  const races = (answers) => pulse(answers).service.getRaceBreakdown(["9001"], { throwOnError: true });

  test.each([
    ["in Europe", { 69: team(), 60: none }, "EU"],
    ["in China", { 69: none, 60: team("CN") }, "CN"],
  ])("are had for a player %s, who has no team under the other number", async (_where, answers, region) => {
    expect(await races(answers)).toEqual([expect.objectContaining({ mmr: 4321, games: 40, region })]);
  });

  test("are none for a player without any team, which is no failure", async () => {
    expect(await races({ 69: none, 60: none })).toEqual([]);
  });

  test.each([
    ["the player's own number", { 69: isDown, 60: none }],
    ["the other number", { 69: team(), 60: isDown }],
    ["either, once the address has changed", { 69: isElsewhere, 60: isElsewhere }],
  ])("fail with the request for %s", async (_which, answers) => {
    await expect(races(answers)).rejects.toThrow();
  });
});

describe("the rating of a player whose region is known", () => {
  const ratingOf = async (answers, opts) => {
    const { service, asked } = pulse(answers);
    const rating = await service.getCurrentMmrForAny(["9001"], { preferredRegion: "EU", ...opts });
    return { mmr: rating?.mmr ?? null, asked: asked.sort() };
  };

  test("does not get lost with the request for another region, which a strict caller leaves out", async () => {
    expect(await ratingOf({ 69: team(), 60: isDown }, { throwOnError: true })).toEqual({ mmr: 4321, asked: ["69"] });
    expect(await ratingOf({ 69: isDown, 60: team("CN") }, { throwOnError: true, preferredRegion: "CN" })).toEqual({ mmr: 4321, asked: ["60"] });
  });

  test("is asked for everywhere by any other caller, who may have characters in several regions", async () => {
    expect(await ratingOf({ 69: none, 60: team("CN") })).toEqual({ mmr: 4321, asked: ["60", "69"] });
  });
});
