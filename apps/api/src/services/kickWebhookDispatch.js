"use strict";

const { kickRewardsEnabled, signedKickRedemption } = require("./kickRewardPolicy");

/** @param {{headers:Record<string,unknown>, rawBody:Buffer|string,
 *   rewards?:import('./twitchRewards').TwitchRewardsService|null,
 *   vault:import('./platformCredentialVault').PlatformCredentialVault,
 *   webhooks:typeof import('./platformWebhooks'), events:import('./platformEvents').PlatformEventsService,
 *   publicKey?:string, nowMs:number, broadcasterId:(payload:any)=>string}} deps */
async function dispatchKickWebhook(deps) {
  const { vault, webhooks, events, rewards, rawBody, nowMs } = deps;
  const verified = webhooks.verifyKickWebhook({ headers: deps.headers, rawBody, publicKey: deps.publicKey, nowMs });
  const payload = webhooks.parseWebhookJson(rawBody);
  const platformUserId = deps.broadcasterId(payload);
  const userId = await vault.findOwnerByPlatformIdentity("kick", platformUserId);
  let rewardAdmitted = false;
  if (userId) {
    const redemption = rewards && kickRewardsEnabled() ? signedKickRedemption(payload, verified, platformUserId, nowMs) : null;
    if (rewards && redemption) rewardAdmitted = await rewards.accept(userId, redemption, "kick");
    const event = webhooks.normalizeKickEvent(verified.eventType, payload, verified.messageId);
    if (event) await events.publish(userId, event);
  }
  await vault.claimWebhookReceipt("kick", verified.messageId);
  return rewardAdmitted ? { status: 204, rewardAdmitted: true } : { status: 204 };
}

module.exports = { dispatchKickWebhook };
