// @ts-nocheck -- The provider and Mongo fixtures implement only the tested methods.
"use strict";

const { TwitchGameClips, chooseMoment } = require("../src/services/twitchGameClips");
const { validateGameRecord } = require("../src/validation/gameRecord");
const { TwitchClipProvider } = require("../src/services/twitchClipProvider");

const start = Date.parse("2026-11-30T14:20:00Z");
const game = {
  gameId: "game-id", date: new Date(start + 100_000).toISOString(), startedAt: new Date(start).toISOString(),
  map: "Alcyone LE", result: "Victory", myRace: "Terran", opponent: { name: "Other", race: "Zerg", mmr: 5340 },
  matchFormat: "1v1", playerCount: 2, ingestSource: "agent", durationSec: 100,
  macroBreakdown: { fightSummary: { fights: [], moments: [
    { time: 65, end: 67, unit: "WidowMine", kills: 8, side: "me" },
    { time: 87, end: 90, unit: "Baneling", kills: 11, side: "opp" },
  ] } },
};

test("validates bounded anonymous summaries and rejects names on any moment", () => {
  expect(validateGameRecord(game).valid).toBe(true);
  const invalid = structuredClone(game);
  invalid.macroBreakdown.fightSummary.moments[0].playerName = "Other";
  expect(validateGameRecord(invalid).valid).toBe(false);
  delete invalid.macroBreakdown.fightSummary.moments[0].playerName;
  invalid.macroBreakdown.fightSummary.moments = Array(21).fill(invalid.macroBreakdown.fightSummary.moments[0]);
  expect(validateGameRecord(invalid).valid).toBe(false);
});

test("prioritizes the largest clip by the player and falls back to a win", () => {
  expect(chooseMoment(game, ["burst", "fight", "win"])).toMatchObject({ unit: "WidowMine", kills: 8, time: 67 });
  expect(chooseMoment(game, ["win"])).toMatchObject({ unit: "", time: 100 });
  expect(chooseMoment({ ...game, result: "Defeat" }, ["win"])).toBeNull();
});

test("a win needs a replay clock but does not require optional fight analysis", () => {
  const win = { result: "Victory", durationSec: 508 };
  expect(chooseMoment(win, ["burst", "fight", "win"])).toMatchObject({ label: "Game win", time: 508 });
  expect(chooseMoment(win, ["burst", "fight"])).toBeNull();
  expect(chooseMoment({ ...win, durationSec: undefined }, ["win"])).toBeNull();
});

function fixture() {
  const now = start + 102_000;
  const users = {
    findOne: jest.fn().mockResolvedValue({ preferences: { twitchGameClips: { enabled: true } } }),
    updateOne: jest.fn(),
  };
  const receipts = { updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }) };
  const provider = {
    currentBroadcast: jest.fn().mockResolvedValue({ vodId: "123", started: start - 200_000 }),
    create: jest.fn().mockResolvedValue("Clip123"), confirmed: jest.fn().mockResolvedValue(true),
  };
  const integrations = { withTwitchAutomationGrant: jest.fn((_owner, _permissions, work) =>
    work({ platformUserId: "1234", platformUserName: "Channel" })) };
  const service = new TwitchGameClips({ enabled: true, provider, users, receipts, integrations,
    now: () => now, waitForArchive: async () => {} });
  const players = [{ name: "Me", type: "user", race: "Terran" }, { name: "Other", type: "user", race: "Zerg" }];
  const env = { phase: "match_in_progress", capturedAt: now / 1000, receivedAt: now, gameKey: "live|1",
    displayTime: 100, isReplay: false, players, user: players[0], opponent: players[1] };
  return { service, users, provider, receipts, integrations, env };
}

test("a five-second game can go straight from loading to a live result", async () => {
  const { service, provider, env } = fixture();
  service.observeStart("owner", { ...env, phase: "match_loading", displayTime: 0 });
  service.observeStart("owner", { ...env, phase: "match_ended", displayTime: 5,
    players: [{ ...env.user, result: "Victory" }, { ...env.opponent, result: "Defeat" }] });
  await service.onReplay("owner", { ...game, startedAt: new Date(start + 95_000).toISOString(), durationSec: 5 });
  expect(provider.create).toHaveBeenCalledTimes(1);
  expect(provider.create.mock.calls[0][1].title).toMatch(/^Game win/);
});

test.each([{ phase: "match_loading" }, { phase: "menu" }, { phase: "match_ended" }, { isReplay: true },
  { synthetic: true }, { isTest: true }, { isObserver: true }, { sourceObserver: true }, { capturedAt: start },
  { displayTime: undefined }, { displayTime: -8 }, { displayTime: 900 }, { players: [] },
  { opponent: { name: "Someone else" } }])("rejects unsafe or unmatched recovery telemetry %j", async patch => {
  const { service, integrations, env } = fixture();
  service.observeStart("owner", { ...env, ...patch });
  await service.onReplay("owner", game);
  expect(integrations.withTwitchAutomationGrant).not.toHaveBeenCalled();
});

test("an unresolved start doesn't mask later evidence of a Random player's actual race", async () => {
  const { service, provider, env } = fixture();
  service.observeStart("owner", { ...env, phase: "match_started", user: { name: "Me", race: "?" } });
  service.observeStart("owner", { ...env, user: { name: "Me", race: "Random" } });
  await service.onReplay("owner", game);
  expect(provider.create).toHaveBeenCalledTimes(1);
});

test.each([
  ["offline", null], ["archive_missing", { started: start, vodId: null }],
  ["outside_broadcast", { started: start + 1000, vodId: "123" }],
  ["reconnect", { status: 403 }], ["lookup_failed", { status: 503 }],
])("records a safe Dock reason for %s without creating a receipt or clip", async (reason, result) => {
  const { service, users, provider, receipts, env } = fixture();
  if (result?.status) provider.currentBroadcast.mockRejectedValue({ ...result, message: "sensitive text" });
  else provider.currentBroadcast.mockResolvedValue(result);
  service.observeStart("owner", env);
  await service.onReplay("owner", game);
  expect(users.updateOne.mock.calls[0][1]).toEqual({
    $set: { "preferences.twitchGameClips.lastSkip": { at: env.receivedAt, reason } },
  });
  expect(receipts.updateOne).not.toHaveBeenCalled();
  expect(provider.create).not.toHaveBeenCalled();
});

test("a delayed archive gets one more lookup, with only one clip request", async () => {
  const { service, provider, env, integrations } = fixture();
  provider.currentBroadcast.mockResolvedValueOnce({ started: start - 200_000, vodId: null });
  service.observeStart("owner", env);
  await service.onReplay("owner", game);
  expect(integrations.withTwitchAutomationGrant).toHaveBeenCalledTimes(2);
  expect(provider.currentBroadcast).toHaveBeenCalledTimes(2);
  expect(provider.create).toHaveBeenCalledTimes(1);
});

test("turning off clips during archive discovery prevents creation", async () => {
  const { service, users, provider, env } = fixture();
  provider.currentBroadcast.mockResolvedValueOnce({ started: start - 200_000, vodId: null });
  users.findOne.mockResolvedValueOnce({ preferences: { twitchGameClips: { enabled: true } } }).mockResolvedValue({});
  service.observeStart("owner", env);
  await service.onReplay("owner", game);
  expect(provider.currentBroadcast).toHaveBeenCalledTimes(1);
  expect(provider.create).not.toHaveBeenCalled();
});

test("a delayed lookup cannot move a clip to another Twitch connection", async () => {
  const { service, integrations, provider, env } = fixture();
  provider.currentBroadcast.mockResolvedValueOnce({ started: start - 200_000, vodId: null });
  integrations.withTwitchAutomationGrant.mockImplementationOnce((_owner, _permissions, work) =>
    work({ platformUserId: "42", connectionRevision: "original" }));
  service.observeStart("owner", env);
  await service.onReplay("owner", game);
  expect(integrations.withTwitchAutomationGrant).toHaveBeenCalledTimes(2);
  expect(provider.currentBroadcast).toHaveBeenCalledTimes(1);
  expect(provider.create).not.toHaveBeenCalled();
});

test("an older or foreign VOD is never substituted for the live archive", async () => {
  const transport = { request: jest.fn()
    .mockResolvedValueOnce({ data: [{ id: "10", user_id: "42", type: "live", started_at: new Date(start).toISOString() }] })
    .mockResolvedValueOnce({ data: [
      { user_id: "42", id: "99", stream_id: "9", type: "archive" },
      { user_id: "43", id: "101", stream_id: "10", type: "archive" },
    ] }) };
  const provider = new TwitchClipProvider(transport);
  await expect(provider.currentBroadcast({ platformUserId: "42" })).resolves.toEqual({ started: start, vodId: null });
});

test("a Dock confirmation in progress cannot discard the next game", async () => {
  const { service, provider, env } = fixture();
  let finish;
  provider.confirmed.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const checking = service.reconcilePending("owner", [{ state: "pending", clipId: "Previous", accountId: "1234" }]);
  service.observeStart("owner", env);
  await service.onReplay("owner", game);
  finish(true);
  await checking;
  expect(provider.create).toHaveBeenCalledTimes(1);
});

test("requires a live matching agent game and never repeats an ambiguous create", async () => {
  let now = start;
  const provider = {
    currentBroadcast: jest.fn().mockResolvedValue({ vodId: "123", started: start - 50_000 }),
    create: jest.fn().mockRejectedValue(Object.assign(new Error("timeout"), { uncertain: true })),
  };
  const docs = new Set();
  const receipts = { updateOne: jest.fn(async (filter, _, options) => {
    if (!options?.upsert || docs.has(filter.gameKey)) return { upsertedCount: 0 };
    docs.add(filter.gameKey);
    return { upsertedCount: 1 };
  }) };
  const users = { findOne: jest.fn().mockResolvedValue({ preferences: { twitchGameClips: { enabled: true } } }) };
  const integrations = { withTwitchAutomationGrant: jest.fn((_owner, _permissions, work) =>
    work({ platformUserId: "1234", platformUserName: "Channel" })) };
  const service = new TwitchGameClips({ enabled: true, provider, users, receipts, integrations, now: () => now });
  const envelope = { phase: "match_started", isReplay: false, receivedAt: now, capturedAt: now, gameKey: "live|1",
    user: { name: "My Name", race: "Terran" }, opponent: { name: "Other", race: "Zerg" },
    players: [{ name: "My Name", type: "user" }, { name: "Other", type: "user" }] };
  service.observeStart("owner", envelope);
  now += 102_000;
  await service.onReplay("owner", { ...game, ingestSource: "browser" });
  await service.onReplay("owner", { ...game, matchFormat: "team" });
  expect(provider.create).not.toHaveBeenCalled();
  await service.onReplay("owner", game);
  await service.onReplay("owner", game);
  expect(provider.create).toHaveBeenCalledTimes(1);
  expect(provider.create.mock.calls[0][1]).toMatchObject({ vodId: "123", duration: 45, end: 127, title: "8 kills · Widow Mine · TvZ · 5300 MMR" });
  expect(receipts.updateOne.mock.calls[1][1]).toEqual({ $set: { state: "unconfirmed" } });
});

test("uses Twitch's VOD clip query, accepts 202, and filters download hosts", async () => {
  const transport = { request: jest.fn()
    .mockResolvedValueOnce({ data: [{ id: "clip_123" }] })
    .mockResolvedValueOnce({ data: [{ clip_id: "clip_123", landscape_download_url: "https://production.assets.clips.twitchcdn.net/file.mp4", portrait_download_url: "https://example.org/redirect" }] }) };
  const provider = new TwitchClipProvider(transport);
  const grant = { platformUserId: "123" };
  await expect(provider.create(grant, { vodId: "456", end: 63, duration: 45, title: "A title" })).resolves.toBe("clip_123");
  expect(transport.request).toHaveBeenNthCalledWith(1, grant,
    "videos/clips?broadcaster_id=123&editor_id=123&vod_id=456&vod_offset=63&duration=45&title=A+title", "POST", undefined, undefined, 202);
  await expect(provider.downloads(grant, "clip_123")).resolves.toEqual({
    landscape: "https://production.assets.clips.twitchcdn.net/file.mp4", portrait: null,
  });
});
