"use strict";

const AjvModule = require("ajv");
const Ajv = /** @type {any} */ (AjvModule).default || AjvModule;

const slot = { type: "integer", minimum: 1, maximum: 16 };
const time = { type: "number", minimum: 0, maximum: 86400 };
const amount = { type: "number", minimum: 0, maximum: 100000000 };
const name = { type: "string", minLength: 1, maxLength: 80, pattern: "^[^\\u0000-\\u001f\\u007f]+$" };

// Only the additional players carry their own logs, samples and lifetimes.
// Keep this nested payload bounded and explicit because admin reads expose
// those arrays directly. Replay identities belong to this game only.
const validateRoster = new Ajv({ allErrors: false }).compile({
  type: "array", minItems: 3, maxItems: 16,
  items: {
    type: "object", additionalProperties: false,
    required: ["pid", "side", "name", "race"],
    properties: {
      pid: slot, teamId: slot, name,
      race: { ...name, maxLength: 24 },
      side: { enum: ["me", "opp", "other"] },
      buildLog: {
        type: "array", maxItems: 5000,
        items: { type: "string", maxLength: 256 },
      },
      stats_events: {
        type: "array", maxItems: 5000,
        items: {
          type: "object", additionalProperties: false, required: ["time"],
          properties: {
            time, food_used: amount, food_made: amount, food_workers: amount,
            minerals_collection_rate: amount, vespene_collection_rate: amount,
            minerals_current: amount, vespene_current: amount,
            minerals_used_in_progress: amount, vespene_used_in_progress: amount,
            army_value: amount,
          },
        },
      },
      unit_timeline: {
        type: "array", maxItems: 5000,
        items: {
          type: "object", additionalProperties: false, required: ["time", "my"],
          properties: {
            time,
            my: {
              type: "object", maxProperties: 256,
              propertyNames: {
                type: "string", minLength: 1, maxLength: 64,
                pattern: "^(?!__proto__$|constructor$|prototype$)[^.$\\u0000-\\u001f\\u007f]+$",
              },
              additionalProperties: { type: "integer", minimum: 0, maximum: 1000000 },
            },
          },
        },
      },
      production_buildings: {
        type: "array", maxItems: 2000,
        items: {
          type: "object", additionalProperties: false,
          required: ["name", "born_time", "died_time"],
          properties: {
            name, started_time: time, born_time: time, died_time: time, destroyed: { type: "boolean" },
            unit_id: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          },
        },
      },
    },
  },
});

/**
 * The two primary players index the existing top-level replay fields.
 * Never associate those fields by array position, name or race. Check on
 * both ingest and read so a stale or corrupt roster cannot relabel a log.
 * @param {Record<string, any>} game
 */
function validPlayerBuildOrders(game) {
  const players = game.playerBuildOrders;
  if (!Array.isArray(players) || !validateRoster(players) || game.matchFormat === "1v1"
    || (game.playerCount != null && players.length !== game.playerCount)) return false;
  const pids = new Set();
  const stats = game.macroBreakdown?.player_stats;
  let me, opp;
  for (const player of players) {
    if (pids.has(player.pid) || !player.name.trim() || !player.race.trim()) return false;
    pids.add(player.pid);
    if (player.side === "other") continue;
    if (player.buildLog || player.stats_events || player.unit_timeline || player.production_buildings) return false;
    if (player.side === "me") {
      if (me || (stats?.me?.pid != null && stats.me.pid !== player.pid)) return false;
      me = player;
    } else {
      if (opp || (stats?.opponent?.pid != null && stats.opponent.pid !== player.pid)) return false;
      opp = player;
    }
  }
  return !!me && !!opp && (me.teamId == null || me.teamId !== opp.teamId);
}

module.exports = { validPlayerBuildOrders };
