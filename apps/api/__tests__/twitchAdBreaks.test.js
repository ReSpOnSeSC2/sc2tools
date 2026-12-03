// @ts-nocheck
"use strict";

/**
 * Between-game ad breaks end to end against a real in-memory database: the
 * gates and the streamer's switch, the one receipt per game written before
 * Twitch is called, the request shape, what a started, skipped, refused or
 * unconfirmed break is called, the Dock notice, and the Settings routes.
 */

const express = require("express");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");
const { TwitchAdBreaksService, createTwitchAdBreaks } = require("../src/services/twitchAdBreaks");
const { TwitchAdBreakProvider } = require("../src/services/twitchAdBreakProvider");
const { TwitchAdBreakNotices } = require("../src/services/twitchAdBreakNotice");
const { TwitchAutomationProvider } = require("../src/services/twitchAutomationProvider");
const { adSettings, gameEnd, receiptView, failureOutcome } = require("../src/services/twitchAdBreakPolicy");
const { buildTwitchAutomationRouter } = require("../src/routes/twitchAutomation");
const { scopesForPurpose, TWITCH_SCOPES } = require("../src/services/platformOauthClients");
const { loadConfig } = require("../src/config/loader");
const { buildErrorHandler } = require("../src/middleware/errorHandler");
const { attachSocketAuth } = require("../src/socket/auth");

const OWNER = "owner-1", SELF_ID = "42";
const NOW = Date.UTC(2026, 11, 3, 12);
const SAVED = { enabled: true, lengthSec: 90, minGapMin: 20, delaySec: 15 };
let mongo, client, users, now, fetchMock, grant, link, service, leased, emitted, inGame;

const ready = (extra = {}) => ({ platform: "twitch", configured: true, connected: true, ready: true, platformUserId: SELF_ID, platformUserName: "me", scopes: ["channel:edit:commercial"], adsConsent: true, ...extra });
const reply = (status, body) => ({ ok: status < 400, status, headers: new Headers(), body: body === undefined ? null : new Response(JSON.stringify(body)).body });
const live = () => reply(200, { data: [{ user_id: SELF_ID, type: "live" }] });
const game = (id = "game-1", agoMs = 5000, extra = {}) => ({ gameId: id, date: new Date(now - agoMs).toISOString(), ...extra });
const stored = async () => (await users.findOne({ userId: OWNER })).preferences?.twitchAds || {};
const posts = () => fetchMock.mock.calls.filter(([, init]) => init.method === "POST");
/** Answer the live check, then the Start Commercial call. */
const twitch = commercial => { fetchMock = jest.fn(async (url, init) => (init.method === "GET" ? live() : commercial())); };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  users = client.db("twitch_ad_breaks").collection("users");
});
afterAll(async () => { await client?.close(); await mongo?.stop(); });

function build({ enabled = true } = {}) {
  const integrations = {
    statuses: jest.fn(async () => ({ platforms: link })),
    withTwitchAutomationGrant: jest.fn(async (userId, permissions, callback) => { leased.push(permissions); return callback(grant); }),
  };
  const io = { to: room => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) };
  return new TwitchAdBreaksService({ users, integrations, enabled, now: () => now, inGame: () => inGame,
    provider: new TwitchAdBreakProvider(new TwitchAutomationProvider({ clientId: "client", timeoutMs: 200 })), notices: new TwitchAdBreakNotices({ io, now: () => now }) });
}

beforeEach(async () => {
  await users.deleteMany({});
  await users.insertOne({ userId: OWNER, preferences: { twitchAds: { ...SAVED } } });
  now = NOW; leased = []; emitted = []; inGame = false; link = [ready()];
  twitch(() => reply(200, { data: [{ length: 90, message: "", retry_after: 480 }] }));
  grant = { accessToken: "mock-bearer", platformUserId: SELF_ID, assertCurrent: jest.fn(async () => {}), boundedFetch: (url, init) => fetchMock(url, init) };
  service = build();
});
afterEach(() => service.stop());

/** Ingest a game and run its scheduled break without waiting out the timer. */
async function play(id = "game-1") {
  const scheduled = await service.onGameIngested(OWNER, game(id));
  service.stop();
  return scheduled && service.run(OWNER);
}

describe("rules", () => {
  test("stored settings fall back to the defaults and a save must be complete and in range", () => {
    expect(adSettings(undefined)).toEqual({ enabled: false, lengthSec: 60, minGapMin: 20, delaySec: 15 });
    expect(adSettings({ enabled: "yes", lengthSec: 45, minGapMin: 9, delaySec: 61 })).toEqual({ enabled: false, lengthSec: 60, minGapMin: 20, delaySec: 15 });
    expect(adSettings(SAVED, true)).toEqual(SAVED);
    const bad = [{}, null, [], { ...SAVED, extra: 1 }, { enabled: true, lengthSec: 90, minGapMin: 20 }, { ...SAVED, enabled: "true" }, { ...SAVED, lengthSec: 45 },
      { ...SAVED, minGapMin: 9 }, { ...SAVED, minGapMin: 121 }, { ...SAVED, minGapMin: 20.5 }, { ...SAVED, delaySec: 4 }, { ...SAVED, delaySec: 61 }];
    for (const body of bad) expect(() => adSettings(body, true)).toThrow(expect.objectContaining({ status: 400, code: "invalid_ad_break_settings" }));
    for (const edge of [{ minGapMin: 10 }, { minGapMin: 120 }, { delaySec: 5 }, { delaySec: 60 }, { lengthSec: 30 }, { lengthSec: 180 }]) expect(adSettings({ ...SAVED, ...edge }, true)).toMatchObject(edge);
  });

  test("only a game that just ended can be followed by a break", () => {
    expect(gameEnd(game("g", 5000), now)).toEqual({ gameId: "g", endedAt: now - 5000 });
    expect(gameEnd(game("g", 5 * 60_000), now)).not.toBeNull();
    expect(gameEnd(game("g", 5 * 60_000 + 1), now)).toBeNull();
    expect(gameEnd(game("g", -30_000), now)).not.toBeNull();
    expect(gameEnd(game("g", -30_001), now)).toBeNull();
    for (const row of [null, {}, { gameId: "", date: new Date(now).toISOString() }, { gameId: "g", date: "not a date" }, { gameId: "g" }, { gameId: "x".repeat(201), date: new Date(now).toISOString() }]) expect(gameEnd(row, now)).toBeNull();
  });

  test("a receipt view hides the game and expires a pending receipt nobody answered", () => {
    expect(receiptView({ gameId: "secret", state: "started", at: now, lengthSec: 90 }, now)).toEqual({ state: "started", reason: null, at: now, lengthSec: 90 });
    expect(receiptView({ gameId: "g", state: "pending", at: now - 3 * 60_000 }, now)).toMatchObject({ state: "pending", reason: null });
    expect(receiptView({ gameId: "g", state: "pending", at: now - 3 * 60_000 - 1 }, now)).toMatchObject({ state: "failed", reason: "worker_expired" });
    expect(receiptView({ state: "skipped", at: now, reason: "<script>", lengthSec: 9999 }, now)).toEqual({ state: "skipped", reason: null, at: now, lengthSec: null });
    for (const row of [null, {}, { state: "started" }, { state: "queued", at: now }]) expect(receiptView(row, now)).toBeNull();
  });

  test("a failure is named by what Twitch said, and an unclear start counts as possibly running", () => {
    expect(failureOutcome({ status: 502, uncertain: true }, true)).toEqual({ state: "unconfirmed", reason: "provider_unconfirmed" });
    expect(failureOutcome(new Error("boom"), true)).toEqual({ state: "unconfirmed", reason: "provider_unconfirmed" });
    expect(failureOutcome({ status: 429, uncertain: false }, true)).toEqual({ state: "skipped", reason: "twitch_cooldown" });
    expect(failureOutcome({ status: 401, uncertain: false }, true)).toEqual({ state: "failed", reason: "reconnect_required" });
    expect(failureOutcome({ status: 403, uncertain: false }, false)).toEqual({ state: "failed", reason: "reconnect_required" });
    expect(failureOutcome({ status: 400, uncertain: false }, true)).toEqual({ state: "failed", reason: "provider_rejected" });
    expect(failureOutcome({ status: 429, uncertain: false }, false)).toEqual({ state: "failed", reason: "provider_rejected" });
    expect(failureOutcome({ status: 502 }, false)).toEqual({ state: "failed", reason: "provider_rejected" });
  });
});

describe("gates", () => {
  test("the server gate starts off, and ad breaks ask Twitch for their one scope only", () => {
    const env = { MONGODB_URI: "mongodb://fixture.invalid/test", CLERK_SECRET_KEY: "mock-only", SERVER_PEPPER_HEX: "a".repeat(64) };
    for (const value of [undefined, "", "false", "1", "on"]) expect(loadConfig({ ...env, TWITCH_ADS_ENABLED: value }).twitchAdsEnabled).toBe(false);
    expect(loadConfig({ ...env, TWITCH_ADS_ENABLED: "true" }).twitchAdsEnabled).toBe(true);
    expect(scopesForPurpose("twitch", "ads")).toEqual([...TWITCH_SCOPES, "channel:edit:commercial"]);
    expect(scopesForPurpose("twitch", "raids")).not.toContain("channel:edit:commercial");
    expect(createTwitchAdBreaks({ db: { users }, config: {}, integrations: {} }).deps.enabled).toBe(false);
    const wired = createTwitchAdBreaks({ db: { users }, config: { twitchAdsEnabled: true }, integrations: {}, broker: { latest: userId => ({ phase: userId }) } });
    expect(wired.deps.enabled).toBe(true);
    expect(["match_started", "match_in_progress", "match_loading", "match_ended", "menu", "idle"].map(phase => wired.deps.inGame(phase))).toEqual([true, true, false, false, false, false]);
    expect(createTwitchAdBreaks({ db: { users }, config: {}, integrations: {} }).deps.inGame("match_started")).toBe(false);
  });

  test("nothing is written or sent while the server gate or the streamer's switch is off, or for an old game", async () => {
    const off = build({ enabled: false });
    expect(await off.onGameIngested(OWNER, game())).toBeNull();
    expect(await off.run(OWNER)).toBeNull();
    await users.updateOne({ userId: OWNER }, { $set: { "preferences.twitchAds.enabled": false } });
    expect(await service.onGameIngested(OWNER, game())).toBeNull();
    await users.updateOne({ userId: OWNER }, { $set: { "preferences.twitchAds.enabled": true } });
    expect(await service.onGameIngested(OWNER, game("old", 6 * 60_000))).toBeNull();
    expect(await service.onGameIngested(OWNER, null)).toBeNull();
    expect((await stored()).last).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
    expect(service.timers.size).toBe(0);
  });

  test("a channel that is not connected or has not allowed ads gets a skipped receipt and no notice", async () => {
    for (const [row, reason] of [[ready({ adsConsent: false }), "ad_permission_required"], [ready({ scopes: [] }), "ad_permission_required"],
      [ready({ ready: false }), "ad_permission_required"], [ready({ connected: false }), "connect_twitch"]]) {
      link = [row];
      await users.updateOne({ userId: OWNER }, { $unset: { "preferences.twitchAds.last": "" } });
      expect(await service.onGameIngested(OWNER, game())).toEqual({ state: "skipped", reason });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
    expect(service.timers.size).toBe(0);
  });
});

describe("a break after a game", () => {
  test("the receipt is written, the Dock is told, and after the wait Twitch is asked once for the saved length", async () => {
    expect(await service.onGameIngested(OWNER, game())).toEqual({ state: "pending", reason: null });
    expect((await stored()).last).toEqual({ gameId: "game-1", state: "pending", at: NOW });
    expect(service.timers.has(OWNER)).toBe(true);
    expect(emitted).toEqual([{ room: `user:${OWNER}`, event: "overlay:adBreak", payload: { phase: "starting", remainingMs: 15_000, lengthSec: null, confirmed: true, reason: null } }]);
    expect(fetchMock).not.toHaveBeenCalled();
    service.stop(); now += 15_000;
    expect(await service.run(OWNER)).toEqual({ state: "started", reason: null });
    expect(leased).toEqual([{ ads: true }]);
    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([["GET", `https://api.twitch.tv/helix/streams?user_id=${SELF_ID}`], ["POST", "https://api.twitch.tv/helix/channels/commercial"]]);
    expect(JSON.parse(posts()[0][1].body)).toEqual({ broadcaster_id: SELF_ID, length: 90 });
    expect(await stored()).toMatchObject({ lastStartedAt: now, last: { gameId: "game-1", state: "started", at: now, lengthSec: 90 } });
    expect(emitted[1]).toEqual({ room: `user:${OWNER}`, event: "overlay:adBreak", payload: { phase: "running", remainingMs: 90_000, lengthSec: 90, confirmed: true, reason: null } });
  });

  test("the timer runs the break by itself after the streamer's wait", async () => {
    await users.updateOne({ userId: OWNER }, { $set: { "preferences.twitchAds.delaySec": 5 } });
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"], now: NOW });
    try {
      await service.onGameIngested(OWNER, game());
      const ran = jest.spyOn(service, "run").mockResolvedValue(null);
      jest.advanceTimersByTime(4999);
      expect(ran).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(ran).toHaveBeenCalledWith(OWNER, 0);
      expect(service.timers.size).toBe(0);
    } finally { jest.useRealTimers(); }
  });

  test("the length Twitch serves is the one recorded and counted down", async () => {
    twitch(() => reply(200, { data: [{ length: 60, message: "", retry_after: 480 }] }));
    expect(await play()).toEqual({ state: "started", reason: null });
    expect((await stored()).last.lengthSec).toBe(60);
    expect(emitted.at(-1).payload).toMatchObject({ phase: "running", remainingMs: 60_000, lengthSec: 60 });
  });

  test("one game starts one break: a second upload of the same game does nothing", async () => {
    await play();
    expect(await service.onGameIngested(OWNER, game())).toBeNull();
    expect(await service.run(OWNER)).toBeNull();
    expect(await service.settle(OWNER, "game-1", { state: "failed", reason: "provider_rejected" })).toBeNull();
    expect((await stored()).last.state).toBe("started");
    expect(posts()).toHaveLength(1);
    expect(service.timers.size).toBe(0);
  });

  test("two games that arrive together share one break instead of cancelling each other", async () => {
    await Promise.all([service.onGameIngested(OWNER, game("game-1")), service.onGameIngested(OWNER, game("game-2", 4000))]);
    expect(service.timers.size).toBe(1);
    const pending = (await stored()).last;
    expect(pending.state).toBe("pending");
    service.stop();
    expect(await service.run(OWNER)).toEqual({ state: "started", reason: null });
    expect((await stored()).last).toMatchObject({ gameId: pending.gameId, state: "started" });
    expect(await service.run(OWNER)).toBeNull();
    expect(posts()).toHaveLength(1);
  });
});

describe("when no break runs", () => {
  test("a game inside the streamer's gap is skipped, and the next game after it is not", async () => {
    await play();
    now += 20 * 60_000 - 1;
    expect(await service.onGameIngested(OWNER, game("game-2"))).toEqual({ state: "skipped", reason: "min_gap" });
    expect((await stored()).last).toMatchObject({ gameId: "game-2", state: "skipped", reason: "min_gap" });
    expect((await stored()).lastStartedAt).toBe(NOW);
    now += 1;
    expect(await play("game-3")).toEqual({ state: "started", reason: null });
    expect(posts()).toHaveLength(2);
  });

  test.each([
    ["the next game already started", () => { inGame = true; }, "next_game_started"],
    ["the switch went off during the wait", () => users.updateOne({ userId: OWNER }, { $set: { "preferences.twitchAds.enabled": false } }), "switch_off"],
    ["the channel is offline", () => { fetchMock = jest.fn(async () => reply(200, { data: [] })); }, "channel_offline"],
    ["Twitch is still in its cooldown", () => twitch(() => reply(429, { message: "cooldown" })), "twitch_cooldown"],
    ["Twitch serves no ad", () => twitch(() => reply(200, { data: [{ length: 0, message: "", retry_after: 0 }] })), "twitch_no_ad"],
  ])("no break when %s, and the Dock is told the announced break is off", async (_name, arrange, reason) => {
    await service.onGameIngested(OWNER, game());
    service.stop();
    await arrange();
    expect(await service.run(OWNER)).toEqual({ state: "skipped", reason });
    expect(await stored()).toMatchObject({ last: { state: "skipped", reason } });
    expect((await stored()).lastStartedAt).toBeUndefined();
    expect(emitted.at(-1).payload).toEqual({ phase: "skipped", remainingMs: 15_000, lengthSec: null, confirmed: true, reason });
  });

  test("the live check never reaches Start Commercial when it fails or says offline", async () => {
    fetchMock = jest.fn(async () => reply(500, {}));
    expect(await play()).toEqual({ state: "failed", reason: "provider_rejected" });
    expect(posts()).toHaveLength(0);
  });

  test.each([[401, "reconnect_required"], [403, "reconnect_required"], [400, "provider_rejected"]])("a %i from Twitch is a failed break that restarts no gap", async (status, reason) => {
    twitch(() => reply(status, { message: "no" }));
    expect(await play()).toEqual({ state: "failed", reason });
    expect((await stored()).lastStartedAt).toBeUndefined();
    expect(emitted.at(-1).payload).toMatchObject({ phase: "skipped", reason });
  });

});

describe("answers Twitch did not confirm, and failures after the answer", () => {
  test.each([
    ["a server error", () => reply(500, {})],
    ["an answer without the receipt", () => reply(200, { data: [] })],
    ["a length that is not a number", () => reply(200, { data: [{ length: "90" }] })],
  ])("%s is unconfirmed: the Dock counts down as if it runs, the gap restarts and Twitch is never asked again", async (_name, commercial) => {
    twitch(commercial);
    expect(await play()).toEqual({ state: "unconfirmed", reason: "provider_unconfirmed" });
    expect(await stored()).toMatchObject({ lastStartedAt: NOW, last: { state: "unconfirmed", reason: "provider_unconfirmed", lengthSec: 90 } });
    expect(emitted.at(-1).payload).toEqual({ phase: "running", remainingMs: 90_000, lengthSec: 90, confirmed: false, reason: null });
    expect(await service.run(OWNER)).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  test("a refused Twitch grant fails the receipt, and a grant lost after Twitch answered keeps the answer", async () => {
    await service.onGameIngested(OWNER, game());
    service.stop();
    service.deps.integrations.withTwitchAutomationGrant.mockRejectedValueOnce(Object.assign(new Error("no consent"), { status: 403 }));
    expect(await service.run(OWNER)).toEqual({ state: "failed", reason: "reconnect_required" });
    await users.updateOne({ userId: OWNER }, { $unset: { "preferences.twitchAds.last": "" } });
    await service.onGameIngested(OWNER, game("game-2"));
    service.stop();
    service.deps.integrations.withTwitchAutomationGrant.mockImplementationOnce(async (_userId, _permissions, callback) => { await callback(grant); throw new Error("lease lost on release"); });
    expect(await service.run(OWNER)).toEqual({ state: "started", reason: null });
    expect(await stored()).toMatchObject({ lastStartedAt: NOW, last: { gameId: "game-2", state: "started", lengthSec: 90 } });
    expect(emitted.at(-1).payload).toMatchObject({ phase: "running", confirmed: true });
  });

  test("a database error after Twitch answered never relabels the break: it is written on the second try, or at least shown on the Dock", async () => {
    const write = users.updateOne.bind(users);
    let failures = 1;
    const spy = jest.spyOn(users, "updateOne").mockImplementation((filter, update, ...rest) =>
      (update?.$set?.["preferences.twitchAds.last.state"] && failures-- > 0 ? Promise.reject(new Error("database down")) : write(filter, update, ...rest)));
    try {
      expect(await play()).toEqual({ state: "started", reason: null });
      expect(await stored()).toMatchObject({ lastStartedAt: NOW, last: { state: "started", lengthSec: 90 } });
      await write({ userId: OWNER }, { $unset: { "preferences.twitchAds.last": "", "preferences.twitchAds.lastStartedAt": "" } });
      failures = 2; emitted = [];
      expect(await play("game-2")).toEqual({ state: "started", reason: null });
      expect((await stored()).last).toEqual({ gameId: "game-2", state: "pending", at: NOW });
      expect(emitted.map(row => row.payload.phase)).toEqual(["starting", "running"]);
      expect(emitted.at(-1).payload).toMatchObject({ remainingMs: 90_000, confirmed: true });
      expect(posts()).toHaveLength(2);
    } finally { spy.mockRestore(); }
  });
});

describe("a full server, and an erasure in progress", () => {
  test("a full server waits and tries again before it gives up, and a full timer table skips", async () => {
    await service.onGameIngested(OWNER, game());
    service.stop();
    service.active = 8;
    expect(await service.run(OWNER)).toEqual({ state: "pending", reason: null });
    expect(service.timers.has(OWNER)).toBe(true);
    expect((await stored()).last.state).toBe("pending");
    expect(await service.run(OWNER, 3)).toEqual({ state: "skipped", reason: "busy" });
    expect(fetchMock).not.toHaveBeenCalled();
    service.stop(); service.active = 7;
    await users.updateOne({ userId: OWNER }, { $unset: { "preferences.twitchAds.last": "" } });
    expect(await play("game-2")).toEqual({ state: "started", reason: null });
    expect(service.active).toBe(7);
    service.active = 0;
    await users.updateOne({ userId: OWNER }, { $unset: { "preferences.twitchAds.last": "", "preferences.twitchAds.lastStartedAt": "" } });
    for (let index = 0; index < 256; index++) service.timers.set(`other-${index}`, setTimeout(() => {}, 60_000));
    expect(await service.onGameIngested(OWNER, game("game-3"))).toEqual({ state: "skipped", reason: "busy" });
    expect(posts()).toHaveLength(1);
  });

  test("the wait after a full server is two seconds and carries the attempt", async () => {
    await service.onGameIngested(OWNER, game());
    service.stop();
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"], now: NOW });
    try {
      service.active = 8;
      await service.run(OWNER, 1);
      const ran = jest.spyOn(service, "run").mockResolvedValue(null);
      jest.advanceTimersByTime(1999);
      expect(ran).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(ran).toHaveBeenCalledWith(OWNER, 2);
    } finally { jest.useRealTimers(); }
  });

  test("an erasure in progress blocks the receipt", async () => {
    await users.updateOne({ userId: OWNER }, { $set: { _gdprMutation: { id: "erase" } } });
    await expect(service.onGameIngested(OWNER, game())).rejects.toMatchObject({ code: "gdpr_operation_busy" });
    expect((await stored()).last).toBeUndefined();
  });
});

describe("the Dock notice", () => {
  test("a Dock that connects mid-break gets the time left, then the notice goes away", () => {
    const notices = new TwitchAdBreakNotices({ now: () => now });
    expect(notices.latest(OWNER)).toBeNull();
    expect(notices.skipped(OWNER, "channel_offline")).toBeNull();
    notices.starting(OWNER, 15_000);
    now += 10_000;
    expect(notices.latest(OWNER)).toMatchObject({ phase: "starting", remainingMs: 5000 });
    notices.running(OWNER, 60, true);
    now += 45_000;
    expect(notices.latest(OWNER)).toEqual({ phase: "running", remainingMs: 15_000, lengthSec: 60, confirmed: true, reason: null });
    now += 15_000 + 19_999;
    expect(notices.latest(OWNER)).toMatchObject({ phase: "running", remainingMs: -19_999 });
    now += 1;
    expect(notices.latest(OWNER)).toBeNull();
    expect(notices.skipped(OWNER, "channel_offline")).toBeNull();
    notices.starting(OWNER, 5000);
    now += 5000 + 29_999;
    expect(notices.latest(OWNER)).not.toBeNull();
    now += 1;
    expect(notices.latest(OWNER)).toBeNull();
  });
});

describe("Dock replay", () => {
  async function connect(resolveAdBreak) {
    let middleware, onConnection;
    const io = { use: fn => { middleware = fn; }, on: (event, fn) => { if (event === "connection") onConnection = fn; } };
    attachSocketAuth(io, { secretKey: "sk_test", resolveOverlayToken: async () => ({ userId: OWNER }), resolveAdBreak, resolveGuardian: () => ({ warnings: [] }) });
    const sent = [];
    const socket = { handshake: { auth: { overlayToken: "good" } }, data: {}, connected: true, join: () => {}, on: () => {}, emit: (event, payload) => sent.push({ event, payload }), disconnect: () => {} };
    await new Promise((resolve, reject) => middleware(socket, error => (error ? reject(error) : resolve())));
    onConnection(socket); await new Promise(resolve => setImmediate(resolve));
    return sent;
  }

  test("a Dock that connects during a break gets the time left at once, beside the guardian replay", async () => {
    await play();
    now += 30_000;
    const sent = await connect(userId => service.notices.latest(userId));
    expect(sent).toContainEqual({ event: "overlay:adBreak", payload: { phase: "running", remainingMs: 60_000, lengthSec: 90, confirmed: true, reason: null } });
    expect(sent).toContainEqual({ event: "overlay:guardian", payload: { warnings: [] } });
  });

  test("nothing is sent without a break, and a failing lookup never blocks the socket", async () => {
    expect((await connect(userId => service.notices.latest(userId))).filter(row => row.event === "overlay:adBreak")).toEqual([]);
    const sent = await connect(() => { throw new Error("boom"); });
    expect(sent.filter(row => row.event === "overlay:adBreak")).toEqual([]);
    expect(sent).toContainEqual({ event: "overlay:guardian", payload: { warnings: [] } });
  });
});

describe("settings", () => {
  let app;
  beforeEach(() => {
    const router = buildTwitchAutomationRouter({ auth: (req, _res, next) => { req.auth = { userId: OWNER, source: req.get("x-source") || "clerk" }; next(); }, automation: {}, status: {}, tokens: {}, ads: service });
    app = express().use(express.json()).use("/v1", router);
    app.use(buildErrorHandler({ error: () => {} }));
  });

  test("the view shows gates, options and the last receipt without the game id, and is never cached", async () => {
    await play();
    const response = await request(app).get("/v1/me/twitch-ad-breaks").expect(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body).toEqual({ serverEnabled: true, connected: true, permission: true, reason: null, settings: SAVED,
      options: { lengths: [30, 60, 90, 120, 150, 180], minGapMin: [10, 120], delaySec: [5, 60] }, last: { state: "started", reason: null, at: NOW, lengthSec: 90 } });
    expect(JSON.stringify(response.body)).not.toContain("game-1");
  });

  test("a save stores all four options, and only the signed-in owner can read or save", async () => {
    const next = { enabled: false, lengthSec: 30, minGapMin: 45, delaySec: 30 };
    const saved = await request(app).put("/v1/me/twitch-ad-breaks").send(next).expect(200);
    expect(saved.body.settings).toEqual(next);
    expect(await stored()).toMatchObject(next);
    await request(app).put("/v1/me/twitch-ad-breaks").send({ ...next, lengthSec: 45 }).expect(400);
    await request(app).get("/v1/me/twitch-ad-breaks").set("x-source", "device").expect(403);
    await request(app).put("/v1/me/twitch-ad-breaks").set("x-source", "device").send(next).expect(403);
    expect(await stored()).toMatchObject(next);
  });

  test("breaks cannot be switched on without the server gate, the connection and the permission, but can always be switched off", async () => {
    await users.updateOne({ userId: OWNER }, { $set: { "preferences.twitchAds.enabled": false } });
    for (const [arrange, reason] of [[() => { link = [ready({ adsConsent: false })]; }, "ad_permission_required"], [() => { link = [ready({ connected: false })]; }, "connect_twitch"],
      [() => { link = [ready()]; service.deps.enabled = false; }, "server_not_enabled"]]) {
      arrange();
      const refused = await request(app).put("/v1/me/twitch-ad-breaks").send(SAVED).expect(409);
      expect(refused.body.error.code).toBe(reason);
      expect((await request(app).get("/v1/me/twitch-ad-breaks")).body.reason).toBe(reason);
    }
    expect((await stored()).enabled).toBe(false);
    const off = await request(app).put("/v1/me/twitch-ad-breaks").send({ ...SAVED, enabled: false }).expect(200);
    expect(off.body.settings.enabled).toBe(false);
  });

  test("a streamer who is already on and lost the permission can still change the options, and no break runs meanwhile", async () => {
    link = [ready({ adsConsent: false })];
    const saved = await request(app).put("/v1/me/twitch-ad-breaks").send({ ...SAVED, lengthSec: 30 }).expect(200);
    expect(saved.body).toMatchObject({ reason: "ad_permission_required", settings: { enabled: true, lengthSec: 30 } });
    expect(await service.onGameIngested(OWNER, game())).toEqual({ state: "skipped", reason: "ad_permission_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
