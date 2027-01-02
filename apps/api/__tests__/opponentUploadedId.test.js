// @ts-nocheck
"use strict";

/**
 * What an upload's SC2Pulse id changes on an opponent's row, by what
 * SC2Pulse itself said of the handle before. The same with the whole service
 * around it is in opponentCharacterCheck.test.js.
 */

const { takeUploadedId, CONFIRMED_FOR_MS, NOBODY_FOR_MS } = require("../src/services/opponentCharacterCheck");

const DAY_MS = 24 * 60 * 60 * 1000;

describe("what an uploaded id changes", () => {
  const now = new Date();
  // Nobody has confirmed it, and it is due for the check at once.
  const taken = { id: "9002", isOverruled: false, set: { pulseCharacterId: "9002", pulseIdConfirmedAt: null, revealedNameCheckedAt: null } };
  const kept = { id: null, isOverruled: false, set: {} };
  const replaced = { ...taken, set: { ...taken.set, revealedName: "" } };
  const confirmed = (at) => ({ pulseCharacterId: "9001", confirmedPulseIds: ["9003", "9001"], pulseIdConfirmedAt: at });

  test.each([
    ["for a new opponent", "9002", null, taken],
    ["for a row without an id", "9002", { mmrFetchedAt: now }, taken],
    ["when the check is a month old", "9002", confirmed(new Date(Date.now() - CONFIRMED_FOR_MS)), replaced],
    ["just before that", "9002", confirmed(new Date(Date.now() - CONFIRMED_FOR_MS + DAY_MS)), { ...kept, isOverruled: true }],
    ["when an older server put another id beside the date", "9002", { ...confirmed(now), pulseCharacterId: "9003" }, replaced],
    ["a day after SC2Pulse had nobody", "9002", { pulseCharacterId: "", pulseIdConfirmedAt: new Date(Date.now() - NOBODY_FOR_MS) }, replaced],
    ["that the row has already", "9001", { pulseCharacterId: "9001" }, kept],
    ["that agrees with the confirmed one", "9001", confirmed(now), kept],
    ["that is empty", "", confirmed(now), kept],
    ["that is no text", 9002, null, kept],
  ])("%s", (_label, sent, row, expected) => {
    expect(takeUploadedId(sent, row)).toEqual(expected);
  });
});
