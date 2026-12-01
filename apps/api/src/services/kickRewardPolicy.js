"use strict";

const { kickRewardId } = require("./kickRewardProvider");
const { object, PENDING_MS, safeText } = require("./twitchRewardPolicy");

const KICK_REWARD_SCOPES = Object.freeze(["channel:rewards:read", "channel:rewards:write"]);
const KICK_REWARD_EVENT = "channel.reward.redemption.updated";
const kickRewardsEnabled = () => process.env.KICK_REWARDS_ENABLED === "true";

/** @typedef {{id?:unknown,title?:unknown}} KickWebhookReward */
/** @typedef {{user_id?:unknown,username?:unknown}} KickWebhookRedeemer */
/** @typedef {{id?:unknown,reward?:KickWebhookReward|null,redeemer?:KickWebhookRedeemer|null,
 * broadcaster?:{user_id?:unknown}|null,status:string,redeemed_at?:unknown,user_input?:unknown}} KickRewardWebhook */

/** @param {unknown} value */
function userId(value) {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof text === "string" && /^[1-9][0-9]{0,29}$/.test(text) ? text : "";
}

/** @param {KickRewardWebhook} payload @param {{eventType?:string,eventVersion?:string}} headers @param {string} broadcasterId @param {number} now */
function signedKickRedemption(payload, headers, broadcasterId, now) {
  const /** @type {KickWebhookReward} */ reward = object(payload.reward),
    /** @type {KickWebhookRedeemer} */ redeemer = object(payload.redeemer);
  const viewerId = userId(redeemer.user_id);
  if (headers.eventType !== KICK_REWARD_EVENT || headers.eventVersion !== "1" || !viewerId || !broadcasterId
    || userId(payload.broadcaster?.user_id) !== broadcasterId || !kickRewardId(payload.id) || !kickRewardId(reward.id)
    || !["pending", "accepted"].includes(payload.status)) return null;
  const at = typeof payload.redeemed_at === "string" ? Date.parse(payload.redeemed_at) : NaN;
  if (!Number.isFinite(at) || now - at > PENDING_MS || at - now > 5000) return null;
  const name = safeText(typeof redeemer.username === "string" ? redeemer.username : "", 60);
  return { redemptionId: payload.id, broadcasterId, rewardId: reward.id, viewerId,
    providerStatus: payload.status === "pending" ? "unfulfilled" : "fulfilled",
    rewardTitle: safeText(typeof reward.title === "string" ? reward.title : "", 50), name, login: name,
    input: safeText(typeof payload.user_input === "string" ? payload.user_input : "", 200) };
}

module.exports = { KICK_REWARD_SCOPES, kickRewardsEnabled, signedKickRedemption };
