"use strict";

const token = { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z][A-Za-z0-9]*$" };
const seconds = { type: "number", minimum: 0, maximum: 86400 };
const armyValue = { type: "integer", minimum: 0, maximum: 1_000_000 };

/** @param {Record<string, object>} properties */
function strictObject(properties) {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

const side = strictObject({
  army: {
    type: "object", maxProperties: 64, propertyNames: token,
    additionalProperties: { type: "integer", minimum: 1, maximum: 2000 },
  },
  value: armyValue,
  valueLost: armyValue,
  lossShare: { type: "number", minimum: 0, maximum: 1 },
  upgrades: { type: "array", maxItems: 64, items: token },
});

const FIGHT_SUMMARY_SCHEMA = strictObject({
  fights: {
    type: "array", maxItems: 20,
    items: strictObject({
      start: seconds,
      length: seconds,
      sides: { type: "array", minItems: 2, maxItems: 2, items: side },
      inBase: { type: "boolean" },
      decisive: { type: "boolean" },
    }),
  },
  moments: {
    type: "array", maxItems: 20,
    items: strictObject({
      time: seconds,
      end: seconds,
      unit: token,
      kills: { type: "integer", minimum: 5, maximum: 2000 },
      side: { enum: ["me", "opp"] },
    }),
  },
});

module.exports = { FIGHT_SUMMARY_SCHEMA };
