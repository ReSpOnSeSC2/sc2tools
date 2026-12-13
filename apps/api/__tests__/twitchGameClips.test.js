// @ts-nocheck -- The provider and Mongo fixtures implement only the tested methods.
"use strict";

const { TwitchGameClips, chooseMoment } = require("../src/services/twitchGameClips");
const { validateGameRecord } = require("../src/validation/gameRecord");
const { TwitchClipProvider } = require("../src/services/twitchClipProvider");
const { scopesForPurpose } = require("../src/services/platformOauthClients");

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

test("clip permission depends on the clips grant even when EventSub notifications are unavailable", async () => {
  const { service, integrations } = fixture();
  const twitch = { platform: "twitch", connected: true, platformUserId: "1234", streamingAvailable: true, ready: false,
    clipsConsent: true, scopes: scopesForPurpose("twitch", "clips") };
  integrations.statuses = jest.fn().mockResolvedValue({ platforms: [twitch] });
  await expect(service.settingsView("owner")).resolves.toMatchObject({ permission: true });
  for (const patch of [{ connected: false }, { clipsConsent: false }, { streamingAvailable: false },
    { scopes: scopesForPurpose("twitch", "alerts") }, { scopes: ["channel:manage:clips"] }]) {
    integrations.statuses.mockResolvedValueOnce({ platforms: [{ ...twitch, ready: true, ...patch }] });
    await expect(service.settingsView("owner")).resolves.toMatchObject({ permission: false });
  }
});

function pendingClip() {
  const setup = fixture();
  setup.service.now = Date.now;
  setup.service.observeStart("owner", setup.env);
  const row = { _id: "receipt", state: "pending", clipId: "Clip123", accountId: "1234", createdAt: new Date() };
  setup.receipts.findOne = jest.fn(async () => row);
  setup.provider.confirmed.mockResolvedValue(false);
  return { ...setup, row };
}

describe("automatic confirmation of pending Twitch clips", () => {
  beforeEach(() => jest.useFakeTimers({ now: start + 102_000 }));
  afterEach(() => jest.useRealTimers());

  test("after a transient lookup error, confirms by ID without a Dock visit or another POST", async () => {
    const { service, provider, receipts, integrations } = pendingClip();
    provider.confirmed.mockRejectedValueOnce({ status: 502 }).mockResolvedValueOnce(true);
    await service.onReplay("owner", game);
    expect(service.active.size).toBe(0);
    expect(service.checking.size).toBe(0);
    expect(provider.confirmed).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(receipts.findOne).toHaveBeenCalledWith(expect.objectContaining({
      userId: "owner", kind: "gameClip", clipId: "Clip123", accountId: "1234", state: "pending",
      gameKey: expect.stringMatching(/^clip:/), expiresAt: { $gt: new Date() },
    }), expect.anything());
    expect(receipts.updateOne).toHaveBeenLastCalledWith({ _id: "receipt", userId: "owner", state: "pending" },
      { $set: { state: "created" } });
    expect(integrations.withTwitchAutomationGrant).toHaveBeenLastCalledWith("owner", { clips: true }, expect.any(Function));
    expect(provider.confirmed).toHaveBeenLastCalledWith(expect.objectContaining({ platformUserId: "1234" }), "Clip123");
    await jest.advanceTimersByTimeAsync(120_000);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.confirmed).toHaveBeenCalledTimes(2);
    expect(service.scheduled.size).toBe(0);
  });

  test("gives Twitch one minute before marking a repeatedly missing ID unconfirmed", async () => {
    const { service, provider, row } = pendingClip();
    await service.onReplay("owner", game);
    await jest.advanceTimersByTimeAsync(59_999);
    expect(row.state).toBe("pending");
    expect(provider.confirmed).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(row.state).toBe("unconfirmed");
    expect(provider.confirmed).toHaveBeenCalledTimes(4);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(service.scheduled.size).toBe(0);
  });
});

describe("confirmation stops and concurrency", () => {
  beforeEach(() => jest.useFakeTimers({ now: start + 102_000 }));
  afterEach(() => jest.useRealTimers());

  test("does not overlap a slow provider read with another timer or Dock lookup", async () => {
    const { service, provider, row } = pendingClip();
    await service.onReplay("owner", game);
    let complete;
    provider.confirmed.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    await jest.advanceTimersByTimeAsync(70_000);
    await service.reconcilePending("owner", [row]);
    expect(provider.confirmed).toHaveBeenCalledTimes(2);
    complete(true);
    await jest.advanceTimersByTimeAsync(1);
    expect(row.state).toBe("created");
    expect(service.checking.size).toBe(0);
    expect(service.scheduled.size).toBe(0);
  });

  test.each(["expired", "opted out", "disconnected", "switched account", "server disabled"])("stops when %s", async reason => {
    const { service, provider, integrations, users, receipts } = pendingClip();
    await service.onReplay("owner", game);
    if (reason === "expired") receipts.findOne.mockResolvedValueOnce(null);
    if (reason === "opted out") users.findOne.mockResolvedValueOnce({});
    if (reason === "disconnected") integrations.withTwitchAutomationGrant.mockRejectedValueOnce({ status: 403 });
    if (reason === "switched account") integrations.withTwitchAutomationGrant.mockImplementationOnce((_user, _grant, work) =>
      work({ platformUserId: "different" }));
    if (reason === "server disabled") service.enabled = false;
    await jest.advanceTimersByTimeAsync(120_000);
    expect(provider.confirmed).toHaveBeenCalledTimes(1);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(service.scheduled.size).toBe(0);
  });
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
  ["reconnect", { status: 403 }], ["reconnect", { status: 400, code: "twitch_token_refresh" }], ["lookup_failed", { status: 503 }],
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
