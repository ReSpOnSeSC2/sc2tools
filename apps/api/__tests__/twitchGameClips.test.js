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
