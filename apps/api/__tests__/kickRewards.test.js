// @ts-nocheck
"use strict";

const { KickRewardProvider } = require("../src/services/kickRewardProvider");
const { kickRewardsEnabled, signedKickRedemption, KICK_REWARD_SCOPES } = require("../src/services/kickRewardPolicy");
const { scopesForPurpose } = require("../src/services/platformOauthClients");
const { TwitchRewardsService } = require("../src/services/twitchRewards");

const REWARD_ID = "01KBHE7RZNHB0SKDV1H86CD4F3";
const REDEMPTION_ID = "01KBHE78QE4HZY1617DK5FC7YD";
const NOW = Date.parse("2025-12-02T22:54:19.323Z");
const headers = { eventType: "channel.reward.redemption.updated", eventVersion: "1" };
const payload = { id: REDEMPTION_ID, status: "pending", redeemed_at: new Date(NOW).toISOString(), user_input: "my build please",
  broadcaster: { user_id: 42 }, redeemer: { user_id: 123, username: "viewer" }, reward: { id: REWARD_ID, title: "Pin a message" } };

function fixture() {
  const responses = [];
  const fetch = jest.fn(async () => {
    if (!responses.length) throw new Error("Unexpected request");
    return Response.json(responses.shift());
  });
  const grant = { accessToken: "fixture-token", broadcasterId: "42", platformUserId: "42", boundedFetch: fetch, assertCurrent: jest.fn() };
  return { responses, fetch, grant, provider: new KickRewardProvider() };
}

test("Kick rewards opt in explicitly and use a separate pair of scopes", () => {
  const previous = process.env.KICK_REWARDS_ENABLED;
  try {
    delete process.env.KICK_REWARDS_ENABLED;
    expect(kickRewardsEnabled()).toBe(false);
    process.env.KICK_REWARDS_ENABLED = "true";
    expect(kickRewardsEnabled()).toBe(true);
    expect(scopesForPurpose("kick", "alerts")).not.toEqual(expect.arrayContaining(KICK_REWARD_SCOPES));
    expect(scopesForPurpose("kick", "rewards")).toEqual(expect.arrayContaining(KICK_REWARD_SCOPES));
    expect(scopesForPurpose("twitch", "rewards", KICK_REWARD_SCOPES)).not.toEqual(expect.arrayContaining(KICK_REWARD_SCOPES));
    expect(() => scopesForPurpose("kick", "raids")).toThrow();
  } finally {
    if (previous === undefined) delete process.env.KICK_REWARDS_ENABLED;
    else process.env.KICK_REWARDS_ENABLED = previous;
  }
});

test("validates the exact signed reward event before storing it", () => {
  expect(signedKickRedemption(payload, headers, "42", NOW)).toMatchObject({ rewardId: REWARD_ID, redemptionId: REDEMPTION_ID,
    input: "my build please", providerStatus: "unfulfilled", viewerId: "123" });
  expect(signedKickRedemption({ ...payload, status: "accepted" }, headers, "42", NOW)?.providerStatus).toBe("fulfilled");
  expect(signedKickRedemption({ ...payload, status: "rejected" }, headers, "42", NOW)).toBeNull();
  expect(signedKickRedemption(payload, headers, "99", NOW)).toBeNull();
  expect(signedKickRedemption(payload, { ...headers, eventVersion: "2" }, "42", NOW)).toBeNull();
  expect(signedKickRedemption(payload, headers, "42", NOW + 121_000)).toBeNull();
});

test("creates a disabled queue-enabled reward and requires an exact provider response", async () => {
  const { grant, fetch, responses, provider } = fixture();
  const data = { id: REWARD_ID, title: "Pin a message", cost: 500, is_enabled: false, is_user_input_required: true, should_redemptions_skip_request_queue: false };
  responses.push({ data }, { data: [data] }, { data: { ...data, cost: 1 } });
  const input = { title: data.title, cost: data.cost, requiresInput: true };
  await expect(provider.create(grant, input)).resolves.toMatchObject({ id: REWARD_ID, enabled: false, manageable: true });
  expect(fetch.mock.calls[0][0]).toBe("https://api.kick.com/public/v1/channels/rewards");
  const { id, ...request } = data;
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(request);
  await expect(provider.list(grant, [REWARD_ID])).resolves.toEqual([{ id: REWARD_ID, title: data.title, enabled: false, manageable: true, autoSkipsQueue: false }]);
  await expect(provider.create(grant, input)).rejects.toMatchObject({ code: "kick_reward_create_unconfirmed" });
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("checks app ownership and current status before issuing exactly one refund", async () => {
  const { grant, fetch, responses, provider } = fixture();
  const result = (manageable, status) => ({ data: [{ reward: { id: REWARD_ID, can_manage: manageable }, redemptions: [{ id: REDEMPTION_ID, status }] }] });
  responses.push(result(false, "pending"), result(true, "accepted"), result(true, "pending"), { data: [] },
    result(true, "pending"), { data: [{ id: REDEMPTION_ID, reason: "NOT_PENDING" }] });
  await expect(provider.settle(grant, REWARD_ID, REDEMPTION_ID, "CANCELED")).resolves.toBe("unmanaged");
  await expect(provider.settle(grant, REWARD_ID, REDEMPTION_ID, "CANCELED")).resolves.toBe("already_settled");
  await expect(provider.settle(grant, REWARD_ID, REDEMPTION_ID, "CANCELED")).resolves.toBe("refunded");
  await expect(provider.settle(grant, REWARD_ID, REDEMPTION_ID, "FULFILLED")).resolves.toBe("unconfirmed");
  expect(fetch.mock.calls.filter(([, init]) => init.method === "POST").map(([url, init]) => [new URL(url).pathname, JSON.parse(init.body)])).toEqual([
    ["/public/v1/channels/rewards/redemptions/reject", { ids: [REDEMPTION_ID] }],
    ["/public/v1/channels/rewards/redemptions/accept", { ids: [REDEMPTION_ID] }],
  ]);
  expect(new URL(fetch.mock.calls[0][0]).searchParams.toString()).toBe(`id=${REDEMPTION_ID}`);
});

test("the shared worker stops a Kick redemption refunded by the broadcaster", async () => {
  const { grant } = fixture();
  const actions = { token: jest.fn(async () => "overlay-token"), run: jest.fn() };
  const receipts = { claim: jest.fn(async () => true), finish: jest.fn() };
  const users = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
  const integrations = { withKickRewardsGrant: async (_owner, callback) => callback(grant) };
  const kickProvider = { isLive: async () => true, redemption: async () => ({ status: "rejected" }) };
  const service = new TwitchRewardsService({ users, integrations, receipts, actions, kickProvider, provider: {}, now: () => NOW });
  const settings = { enabled: true, broadcasterId: "42", target: "target", revision: "revision", mappings: [{ rewardId: REWARD_ID, enabled: true }] };
  jest.spyOn(service, "config").mockResolvedValue(settings);
  const { sha256 } = require("../src/util/hash");
  const row = { userId: "owner", broadcasterId: "42", platform: "kick", rewardId: REWARD_ID, redemptionId: REDEMPTION_ID, deadlineAt: new Date(NOW + 1_000),
    settingsKey: sha256(JSON.stringify([settings.target, settings.revision, settings.mappings[0]])) };
  await service.process(row);
  expect(actions.run).not.toHaveBeenCalled();
  expect(receipts.finish).toHaveBeenCalledWith(row, "skipped", "provider_refunded", "already_settled");
});
