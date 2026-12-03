"use strict";

const { TwitchAutomationProviderError } = require("./twitchAutomationProvider");
const { LENGTHS, MAX_SERVED_SEC } = require("./twitchAdBreakPolicy");

/** @typedef {Parameters<import('./twitchAutomationProvider').TwitchAutomationProvider['request']>[0]} Grant */

/**
 * Twitch's Start Commercial call (`POST helix/channels/commercial`, scope
 * `channel:edit:commercial`) over the shared bounded Helix transport. Only an
 * Affiliate or Partner who is live can run one, and Twitch answers 429 while
 * its cooldown from the last break is still running.
 */
class TwitchAdBreakProvider {
  /** @param {import('./twitchAutomationProvider').TwitchAutomationProvider} transport */
  constructor(transport) { this.transport = transport; }

  /** @param {Grant} grant */
  isLive(grant) { return this.transport.isLive(grant); }

  /**
   * Start one break. Twitch answers with the length it will serve, which can
   * differ from the length asked for and is zero when it serves none. An
   * answer that is not the documented receipt is reported as unconfirmed, so
   * the caller never asks twice for one game.
   *
   * @param {Grant} grant @param {number} lengthSec
   * @returns {Promise<{ lengthSec: number }>}
   */
  async start(grant, lengthSec) {
    if (!LENGTHS.includes(lengthSec)) throw new TwitchAutomationProviderError("twitch_ad_length_invalid", 400, false);
    const reply = /** @type {{ data?: Array<{ length?: unknown }> } | null} */ (
      await this.transport.request(grant, "channels/commercial", "POST", { broadcaster_id: grant.platformUserId, length: lengthSec }));
    const row = Array.isArray(reply?.data) && reply.data.length === 1 ? reply.data[0] : null;
    const served = row?.length;
    if (typeof served !== "number" || !Number.isInteger(served) || served < 0 || served > MAX_SERVED_SEC) {
      throw new TwitchAutomationProviderError("twitch_ad_receipt_incomplete", 502, true);
    }
    return { lengthSec: served };
  }
}

module.exports = { TwitchAdBreakProvider };
