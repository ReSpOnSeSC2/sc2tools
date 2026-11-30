// @ts-nocheck
"use strict";

const { buildReportsRouter } = require("../src/routes/reports");
const { TwitchGameClips } = require("../src/services/twitchGameClips");
const { DiscordWebhooksService } = require("../src/services/discordWebhooks");

const id = "FixtureClip";
const startAt = "2026-11-30T13:00:00.000Z";
const endAt = "2026-11-30T14:00:00.000Z";

test("the stream lookup is windowed, owner-scoped, bounded, and includes only confirmed clips", async () => {
  const toArray = jest.fn(async () => [{ clipId: id, title: "Fixture Baneling", state: "created", channel: "Fixture Zerg",
    unit: "Baneling", kills: 9, race: "Zerg", createdAt: new Date(endAt) }]);
  const limit = jest.fn(() => ({ toArray }));
  const sort = jest.fn(() => ({ limit }));
  const receipts = { find: jest.fn(() => ({ sort })) };
  const service = new TwitchGameClips({ receipts, enabled: true });
  await expect(service.confirmedForSession("owner", Date.parse(startAt), Date.parse(endAt))).resolves.toEqual([
    { id, title: "Fixture Baneling", state: "created", channel: "Fixture Zerg", unit: "Baneling", kills: 9,
      race: "Zerg", createdAt: endAt, url: `https://clips.twitch.tv/${id}` },
  ]);
  expect(receipts.find).toHaveBeenCalledWith({ userId: "owner", kind: "gameClip", state: { $in: ["created", "pending"] },
    gameAt: { $gte: new Date(startAt), $lte: new Date(endAt) } }, { maxTimeMS: 1500 });
  expect(limit).toHaveBeenCalledWith(40);
  await expect(service.confirmedForSession("owner", NaN, Date.parse(endAt))).resolves.toEqual([]);
  expect(receipts.find).toHaveBeenCalledTimes(1);
});

test("opening the stream report verifies a pending provider receipt without recreating it", async () => {
  const row = { _id: "pending-row", accountId: "twitch-account", clipId: id, state: "pending", title: "Fixture clip", createdAt: new Date(endAt) };
  const receipts = { find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [row] }) }) }), updateOne: jest.fn(async () => ({})) };
  const provider = { confirmed: jest.fn(async () => true), create: jest.fn() };
  const integrations = { withTwitchAutomationGrant: async (_owner, _permission, work) => work({ platformUserId: "twitch-account" }) };
  const clips = new TwitchGameClips({ receipts, enabled: true, provider, integrations });
  await expect(clips.confirmedForSession("owner", Date.parse(startAt), Date.parse(endAt))).resolves.toMatchObject([{ id, state: "created" }]);
  expect(provider.confirmed).toHaveBeenCalledTimes(1);
  expect(provider.create).not.toHaveBeenCalled();
});

function fixture() {
  const streams = { get: jest.fn(async userId => userId === "owner" ? { startAt, endAt } : null) };
  const clips = { confirmedForSession: jest.fn(async () => [{ id }]) };
  const discord = { queueTwitchClip: jest.fn(async () => ({ queued: 1 })) };
  const router = buildReportsRouter({ streams, clips, discord, auth: (_req, _res, next) => next() });
  const route = router.stack.find(layer => layer.route?.path === "/reports/streams/:id/clips/discord");
  const handle = route.route.stack.at(-1).handle;
  const invoke = async (userId, clipId, source = "clerk") => {
    const res = { set: jest.fn(), json: jest.fn() };
    const next = jest.fn();
    await handle({ auth: { userId, source }, params: { id: "mystream" }, body: { clipId, hookId: "hook-id" } }, res, next);
    return { res, next };
  };
  return { invoke, discord, clips };
}

test("only the authenticated browser owner can post a confirmed clip from that stream", async () => {
  const { invoke, discord, clips } = fixture();
  expect((await invoke("owner", id, "agent")).next.mock.calls[0][0]).toMatchObject({ status: 403 });
  expect((await invoke("other", id)).next.mock.calls[0][0]).toMatchObject({ status: 404 });
  expect((await invoke("owner", "ForeignClip")).next.mock.calls[0][0]).toMatchObject({ status: 404 });
  expect(discord.queueTwitchClip).not.toHaveBeenCalled();
  expect((await invoke("owner", id)).res.json).toHaveBeenCalledWith({ queued: 1 });
  expect(clips.confirmedForSession).toHaveBeenLastCalledWith("owner", Date.parse(startAt), Date.parse(endAt));
  expect(discord.queueTwitchClip).toHaveBeenCalledWith("owner", "hook-id", id);
});

test("the Discord queue uses the existing result subscription and requires current link consent", async () => {
  const service = new DiscordWebhooksService({}, { encryptionKey: null });
  const hook = { _id: "hook-id", enabled: true, status: "active", events: { result: true }, options: { replayLink: false } };
  jest.spyOn(service, "ownHook").mockResolvedValue(hook);
  const enqueue = jest.spyOn(service, "enqueue").mockResolvedValue(1);
  await expect(service.queueTwitchClip("owner", "hook-id", id)).rejects.toMatchObject({ code: "discord_clip_not_enabled" });
  expect(enqueue).not.toHaveBeenCalled();
  hook.options.replayLink = true;
  await expect(service.queueTwitchClip("owner", "hook-id", id)).resolves.toEqual({ queued: 1 });
  const [, kind, key, build, delivery] = enqueue.mock.calls[0];
  expect([kind, key]).toEqual(["result", `twitch-clip:${id}`]);
  expect(delivery).toEqual({ hookId: "hook-id", requiresReplayLink: true });
  expect(build()).toMatchObject({ allowed_mentions: { parse: [] }, embeds: [{ url: `https://clips.twitch.tv/${id}` }] });
});
