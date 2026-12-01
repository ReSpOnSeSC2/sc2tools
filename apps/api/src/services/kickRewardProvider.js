"use strict";

const { fetchJson } = require("./platformOauthHttp");
const { rewardError, safeText } = require("./twitchRewardPolicy");

const API = "https://api.kick.com/public/v1";
const REWARDS = `${API}/channels/rewards`;
const REDEMPTIONS = `${REWARDS}/redemptions`;

/** @typedef {{accessToken:string,platformUserId:string,boundedFetch:typeof fetch}} Grant */
/** @typedef {{title:string,cost:number,is_enabled:boolean,is_user_input_required:boolean,should_redemptions_skip_request_queue:boolean}} KickCreateRewardBody */
/** @typedef {{ids:string[]}} KickSettleRewardBody */
/** @typedef {{id?:string,title?:string,is_enabled?:boolean,is_paused?:boolean,should_redemptions_skip_request_queue?:boolean}} KickRewardRow */
/** @typedef {KickRewardRow & {id:string,title:string}} KickCatalogRow */
/** @typedef {KickCatalogRow & {cost?:number,is_user_input_required?:boolean}} KickCreatedReward */
/** @typedef {{broadcaster_user_id?:number|string,stream?:{is_live?:boolean}|null}} KickChannelRow */
/** @typedef {{id?:string,status:string}} KickRedemptionRow */
/** @typedef {{reward?:{id?:string,can_manage?:boolean}|null,redemptions?:(KickRedemptionRow|null)[]|null}} KickRedemptionGroup */
/** @template Data @typedef {{data?:Data|null}|null} KickResponse */

/** @param {unknown} value @returns {value is string} */
const kickRewardId = value => typeof value === "string" && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);

/** @overload @param {Grant} grant @param {typeof REWARDS} url @returns {Promise<KickResponse<(KickRewardRow|null)[]>>} */
/** @overload @param {Grant} grant @param {typeof REWARDS} url @param {KickCreateRewardBody} body @returns {Promise<KickResponse<KickCreatedReward>>} */
/** @overload @param {Grant} grant @param {`${typeof API}/channels?${string}`} url @returns {Promise<KickResponse<(KickChannelRow|null)[]>>} */
/** @overload @param {Grant} grant @param {`${typeof REDEMPTIONS}?${string}`} url @returns {Promise<KickResponse<(KickRedemptionGroup|null)[]>>} */
/** @overload @param {Grant} grant @param {`${typeof REDEMPTIONS}/${"accept"|"reject"}`} url @param {KickSettleRewardBody} body @returns {Promise<KickResponse<unknown[]>>} */
/** @param {Grant} grant @param {string} url @param {KickCreateRewardBody|KickSettleRewardBody} [body] @returns {Promise<KickResponse<unknown>>} */
async function request(grant, url, body) {
  try {
    return await fetchJson(grant.boundedFetch, url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${grant.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }, "kick_reward_request");
  } catch (error) {
    if (body && (!/** @type {{status?:number}} */ (error)?.status || Number(/** @type {{status?:number}} */ (error).status) >= 500)) {
      throw rewardError("kick_reward_unconfirmed", 502, "Check Kick to confirm the result before retrying.");
    }
    throw rewardError("kick_reward_unavailable", 502, "Kick could not complete the reward request.");
  }
}

/** @param {KickCatalogRow} row @param {boolean} manageable */
function catalogEntry(row, manageable) {
  return { id: String(row.id), title: safeText(row.title, 50), enabled: row.is_enabled === true && row.is_paused !== true,
    manageable, autoSkipsQueue: row.should_redemptions_skip_request_queue !== false };
}

class KickRewardProvider {
  /** @param {Grant} grant @param {readonly string[]} managedIds @returns {Promise<ReturnType<typeof catalogEntry>[]>} */
  async list(grant, managedIds) {
    const result = await request(grant, REWARDS);
    if (!Array.isArray(result?.data)) throw rewardError("kick_reward_catalog_unavailable", 502);
    const managed = new Set(managedIds);
    const rows = result.data;
    return rows.slice(0, 50).filter(/** @returns {row is KickCatalogRow} */ row => kickRewardId(row?.id) && typeof row.title === "string")
      .map(row => catalogEntry(row, managed.has(row.id)));
  }

  /** @param {Grant} grant @param {{title:string,cost:number,requiresInput:boolean}} input */
  async create(grant, input) {
    const result = await request(grant, REWARDS, { title: input.title, cost: input.cost,
      is_enabled: false, is_user_input_required: input.requiresInput, should_redemptions_skip_request_queue: false });
    const row = result?.data;
    if (!kickRewardId(row?.id) || row.title !== input.title || row.cost !== input.cost || row.is_enabled !== false
      || row.is_user_input_required !== input.requiresInput || row.should_redemptions_skip_request_queue !== false) {
      throw rewardError("kick_reward_create_unconfirmed", 502, "Check the Kick rewards list before creating this reward again.");
    }
    return catalogEntry(row, true);
  }

  /** @param {Grant} grant */
  async isLive(grant) {
    const result = await request(grant, `${API}/channels?${new URLSearchParams({ broadcaster_user_id: grant.platformUserId })}`);
    const row = Array.isArray(result?.data) && result.data.length === 1 ? result.data[0] : null;
    if (!row || String(row.broadcaster_user_id) !== grant.platformUserId || typeof row.stream?.is_live !== "boolean") {
      throw rewardError("kick_reward_channel_unavailable", 502);
    }
    return row.stream.is_live;
  }

  /** @param {Grant} grant @param {string} rewardId @param {string} redemptionId */
  async redemption(grant, rewardId, redemptionId) {
    if (!kickRewardId(rewardId) || !kickRewardId(redemptionId)) return null;
    // Kick disallows combining the redemption ID with other filters.
    const result = await request(grant, `${REDEMPTIONS}?${new URLSearchParams({ id: redemptionId })}`);
    if (!Array.isArray(result?.data)) throw rewardError("kick_redemption_unavailable", 502);
    const groups = result.data;
    const group = groups.find(row => row?.reward?.id === rewardId);
    const redemptions = Array.isArray(group?.redemptions) ? group.redemptions : [];
    const redemption = redemptions.find(row => row?.id === redemptionId);
    return redemption && ["pending", "accepted", "rejected"].includes(redemption.status)
      ? { status: redemption.status, manageable: group?.reward?.can_manage === true } : null;
  }

  /** @param {Grant} grant @param {string} rewardId @param {string} redemptionId @param {'FULFILLED'|'CANCELED'} status */
  async settle(grant, rewardId, redemptionId, status) {
    const current = await this.redemption(grant, rewardId, redemptionId);
    if (!current) return "unconfirmed";
    if (current.status !== "pending") return "already_settled";
    if (!current.manageable) return "unmanaged";
    const fulfill = status === "FULFILLED";
    const result = await request(grant, `${REDEMPTIONS}/${fulfill ? "accept" : "reject"}`, { ids: [redemptionId] });
    if (!Array.isArray(result?.data) || result.data.length) return "unconfirmed";
    return fulfill ? "fulfilled" : "refunded";
  }
}

module.exports = { KickRewardProvider, kickRewardId };
