"use strict";

const request = require("supertest");
const { startHarness, insertDeviceToken, userIdForClerk } = require("./helpers/browserIngestHarness");
const { scopesForPurpose } = require("../src/services/platformOauthClients");
const { TWITCH_STARCRAFT_GAME_ID } = require("../src/services/sc2Categories");

jest.mock("@clerk/backend", () => ({ verifyToken: async (/** @type {string} */ token) => ({ sub: token }) }));

const settings = "/v1/me/twitch-clips";
const wall = settings + "/wall";
const recent = settings + "/recent";
const feed = "/v1/game-clips";
const day = 86_400_000;
const now = Date.now();
const clientId = "clip-test-client";
const fixture = { id: "Old-Clip_1", title: "Last minute comeback", game_id: TWITCH_STARCRAFT_GAME_ID,
  broadcaster_id: "42", created_at: new Date(now - 90 * day).toISOString(), creator_name: "Viewer",
  url: "https://example.org/not-the-clip", kills: 999 };
const body = { clipId: fixture.id };
const helix = jest.fn(/** @param {URLSearchParams} _query */ async _query => Response.json({ data: [fixture] }));

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
let nextUser = 0;
/** @type {string} */
let owner;
/** @type {string} */
let userId;

beforeAll(async () => {
  harness = await startHarness("twitch_game_clip_wall", { twitchClipsEnabled: true,
    platformIntegrations: { enabled: true, encryptionKey: Buffer.alloc(32, 17), twitch: { clientId } } });
  const scopes = scopesForPurpose("twitch", "clips");
  harness.services.platformIntegrations.rawFetchImpl = async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname === "/oauth2/validate") return Response.json({ user_id: "42", client_id: clientId, scopes });
    if (pathname === "/helix/clips" && init?.method === "GET") return helix(searchParams);
    throw new Error("Unexpected provider request");
  };
});

beforeEach(async () => {
  const { db, app, services } = harness;
  const token = `clip-owner-${++nextUser}`;
  owner = "Bearer " + token;
  await request(app).get("/v1/me").set("authorization", owner).expect(200);
  userId = await userIdForClerk(db, token);
  if (!services.twitchClips || !services.platformIntegrations.vault) throw new Error("Missing Twitch integration");
  services.twitchClips.now = () => now;
  await db.twitchAutomationReceipts.deleteMany({});
  await db.platformConnections.deleteMany({});
  await services.platformIntegrations.vault.saveConnection(userId, "twitch", {
    platformUserId: "42", platformUserName: "Channel", scopes: scopesForPurpose("twitch", "clips"),
    accessToken: "mock-access", metadata: { clipsConsent: true, subscriptionsReady: true },
  });
});

afterAll(async () => { await harness?.stop(); });

test("wall management and recent clips require a browser session and explicit clips permission to share", async () => {
  const { app, db } = harness;
  const device = `Bearer ${await insertDeviceToken(db, userId)}`;
  await request(app).get(wall).expect(401);
  for (const op of [request(app).get(wall), request(app).get(recent), request(app).post(wall).send(body),
    request(app).delete(wall).send(body)]) {
    await op.set("authorization", device).expect("Cache-Control", "private, no-store").expect(403);
  }
  await db.platformConnections.updateOne({ userId }, { $set: { "metadata.clipsConsent": false } });
  await request(app).get(wall).set("authorization", owner).expect(200, { available: true, permission: false, clips: [] });
  await request(app).get(recent).set("authorization", owner).expect(409);
  await request(app).post(wall).set("authorization", owner).send(body).expect(409);
  expect(helix).not.toHaveBeenCalled();
});

test("the picker returns only recent StarCraft II clips on the connected channel, newest first", async () => {
  const row = { ...fixture, created_at: new Date(now - day).toISOString() };
  helix.mockResolvedValueOnce(Response.json({ data: [row, { ...fixture, id: "TooOld" }, { ...row, id: "Other", broadcaster_id: "43" },
    { ...row, id: "OtherGame", game_id: "1234" }, { ...row, id: "Bad/Slug" },
    { ...row, id: "New", created_at: new Date(now - 300_000).toISOString() }] }));
  const { app } = harness;
  const result = await request(app).get(recent).set("authorization", owner).expect("Cache-Control", "private, no-store").expect(200);
  expect(Object.fromEntries(helix.mock.calls[0][0])).toEqual({ broadcaster_id: "42", first: "100",
    started_at: new Date(now - 30 * day).toISOString(), ended_at: new Date(now).toISOString() });
  expect(result.body).toMatchObject({ available: true, clips: [{ id: "New" }, { id: fixture.id, createdAt: row.created_at }] });
  await request(app).get(feed).expect(200, { available: true, clips: [] });
});

test("a full page of 100 Twitch results returns at most 20 matching suggestions", async () => {
  const data = Array.from({ length: 100 }, (_, i) => ({ ...fixture, id: "Highlight" + i,
    created_at: new Date(now - (100 - i) * 60_000).toISOString(), thumbnail_url: "x".repeat(250),
    game_id: i < 70 ? "1234" : fixture.game_id }));
  helix.mockResolvedValueOnce(Response.json({ data }));
  const { body } = await request(harness.app).get(recent).set("authorization", owner).expect(200);
  expect(body.clips).toHaveLength(20);
  expect(body.clips[0].id).toBe("Highlight99");
  expect(body.clips[19].id).toBe("Highlight80");
  expect(body.popular).toBe(false);
});

test("an empty recent picker falls back to older clips from the same StarCraft II channel", async () => {
  const { app } = harness;
  helix.mockResolvedValueOnce(Response.json({ data: [] })).mockResolvedValueOnce(Response.json({ data: [
    fixture, { ...fixture, id: "Other", broadcaster_id: "43" }, { ...fixture, id: "OtherGame", game_id: "123" },
  ] }));
  const result = await request(app).get(recent).set("authorization", owner).expect(200);
  expect(Object.fromEntries(helix.mock.calls[1][0])).toEqual({ broadcaster_id: "42", first: "100" });
  expect(result.body).toMatchObject({ popular: true, clips: [{ id: fixture.id, createdAt: fixture.created_at }] });
  await request(app).get(feed).expect(200, { available: true, clips: [] });
});

test("only the owner sees the latest skipped game, and a newer attempt supersedes it", async () => {
  const { app, db } = harness;
  await request(app).put(settings).set("authorization", owner).send({ public: true, enabled: true }).expect(200);
  await db.users.updateOne({ userId }, { $set: { "preferences.twitchGameClips.lastSkip": { at: now - day, reason: "offline" } } });
  const read = () => request(app).get(wall).set("authorization", owner).expect(200);
  expect((await read()).body.automatic).toEqual({ sharing: true, reason: "offline" });
  await request(app).get(feed).expect(200, { available: true, clips: [] });
  await db.twitchAutomationReceipts.insertOne({ userId, kind: "gameClip", gameKey: "clip:123", state: "pending", createdAt: new Date(now) });
  expect((await read()).body.automatic).toEqual({ sharing: true, reason: null });
  await request(app).put(settings).set("authorization", owner).send({ moments: ["win"] }).expect(200);
  expect((await read()).body.automatic.sharing).toBe(false);
  expect(helix).not.toHaveBeenCalled();
});

test("an invalid Twitch refresh token prompts reconnection", async () => {
  const { app, services } = harness;
  const grant = jest.spyOn(services.platformIntegrations, "withTwitchAutomationGrant")
    .mockRejectedValueOnce({ status: 400, code: "twitch_token_refresh" });
  try {
    const result = await request(app).get(recent).set("authorization", owner).expect(409);
    expect(result.body.error.code).toBe("clips_permission_required");
  } finally { grant.mockRestore(); }
});

test("rejects submitted metadata, malformed IDs, mismatched Twitch results and other channels or games", async () => {
  const { app } = harness;
  for (const invalid of [{ ...body, kills: 8 }, { clipId: "a?b" }, { clipId: { $ne: null } }]) {
    await request(app).post(wall).set("authorization", owner).send(invalid).expect(400);
    await request(app).delete(wall).set("authorization", owner).send(invalid).expect(400);
  }
  expect(helix).not.toHaveBeenCalled();
  for (const data of [[], [{ ...fixture, id: "Different" }], [{ ...fixture, broadcaster_id: "43" }],
    [{ ...fixture, game_id: "1234" }]]) {
    helix.mockResolvedValueOnce(Response.json({ data }));
    await request(app).post(wall).set("authorization", owner).send(body).expect(404);
  }
  await request(app).get(feed).expect(200, { available: true, clips: [] });
});

test("sharing an old clip posts only that clip for seven days without opting into automation or renewing on retry", async () => {
  const { app, services } = harness;
  if (!services.twitchClips) throw new Error("Missing clips service");
  const clip = { id: fixture.id, state: "created", title: fixture.title, url: `https://clips.twitch.tv/${fixture.id}`,
    channel: "Channel", kills: 0, race: "", unit: "", createdAt: new Date(now).toISOString() };
  await request(app).post(wall).set("authorization", owner).send(body)
    .expect("Cache-Control", "private, no-store").expect(200, { clip, added: true });
  expect(Object.fromEntries(helix.mock.calls[0][0])).toEqual({ id: fixture.id });
  services.twitchClips.now = () => now + 6 * day;
  await request(app).post(wall).set("authorization", owner).send(body).expect(200, { clip, added: false });
  expect(helix).toHaveBeenCalledTimes(2);
  await request(app).get(feed).expect(200, { available: true, clips: [clip] });
  await request(app).get(wall).set("authorization", owner).expect(200, { available: true, permission: true, clips: [clip] });
  expect((await request(app).get(settings).set("authorization", owner).expect(200)).body)
    .toMatchObject({ public: false, enabled: false });
  expect((await services.twitchClips.list(userId)).clips).toEqual([]);
  services.twitchClips.now = () => now + 7 * day + 1;
  await request(app).get(feed).expect(200, { available: true, clips: [] });
  await request(app).get(wall).set("authorization", owner).expect(200, { available: true, permission: true, clips: [] });
});

test("only the owner can remove a share, even after disconnecting Twitch", async () => {
  const { app, services } = harness;
  await request(app).post(wall).set("authorization", owner).send(body).expect(200);
  await request(app).get(wall).set("authorization", "Bearer visitor").expect(200, { available: true, permission: false, clips: [] });
  await request(app).delete(wall).set("authorization", "Bearer visitor").send(body).expect(200, { removed: false });
  await services.platformIntegrations.vault?.disconnect(userId, "twitch");
  expect((await request(app).get(wall).set("authorization", owner).expect(200)).body)
    .toMatchObject({ permission: false, clips: [{ id: fixture.id }] });
  await request(app).delete(wall).set("authorization", owner).send(body).expect(200, { removed: true });
  await request(app).get(feed).expect(200, { available: true, clips: [] });
  expect(helix).toHaveBeenCalledTimes(1);
});

test("the owner can replace one of 40 active shares and account deletion hides all of them", async () => {
  const { app, db } = harness;
  await db.twitchAutomationReceipts.insertMany(Array.from({ length: 40 }, (_, i) => ({
    userId, kind: "wallClip", gameKey: `wall:Pick${i}`, clipId: `Pick${i}`, accountId: "42", wallRevision: 0,
    state: "created", channel: "Channel", title: "Highlight", createdAt: new Date(now - day), expiresAt: new Date(now + 6 * day),
  })));
  const full = await request(app).post(wall).set("authorization", owner).send(body).expect(409);
  expect(full.body.error.code).toBe("clip_wall_limit");
  await request(app).delete(wall).set("authorization", owner).send({ clipId: "Pick0" }).expect(200, { removed: true });
  await request(app).post(wall).set("authorization", owner).send(body).expect(200);
  const result = await request(app).get(feed).expect(200);
  expect(result.body.clips).toHaveLength(40);
  expect(result.body.clips[0].id).toBe(fixture.id);
  await db.users.deleteOne({ userId });
  await request(app).get(feed).expect(200, { available: true, clips: [] });
});

test("an auto-listed clip is ranked once, and opting out clears manual shares without deleting game receipts", async () => {
  const { app, db } = harness;
  await db.twitchAutomationReceipts.insertOne({ userId, kind: "gameClip", gameKey: "clip:1", clipId: fixture.id,
    accountId: "42", channel: "Channel", state: "created", title: "Widow Mine", createdAt: new Date(now),
    race: "Terran", unit: "WidowMine", kills: 8 });
  await request(app).post(wall).set("authorization", owner).send(body).expect(200);
  await request(app).put(settings).set("authorization", owner).send({ public: true }).expect(200);
  expect((await request(app).get(feed).expect(200)).body.clips).toMatchObject([{ id: fixture.id, kills: 8 }]);
  await request(app).put(settings).set("authorization", owner).send({ public: false }).expect(200);
  await request(app).get(feed).expect(200, { available: true, clips: [] });
  await request(app).get(wall).set("authorization", owner).expect(200, { available: true, permission: true, clips: [] });
  expect(await db.twitchAutomationReceipts.countDocuments({ userId, kind: "gameClip" })).toBe(1);
});

test("opting out during a Twitch lookup prevents the in-flight share from republishing", async () => {
  const { app } = harness;
  helix.mockImplementationOnce(async () => {
    await request(app).put(settings).set("authorization", owner).send({ public: false }).expect(200);
    return Response.json({ data: [fixture] });
  });
  const result = await request(app).post(wall).set("authorization", owner).send(body).expect(409);
  expect(result.body.error.code).toBe("clip_wall_changed");
  await request(app).get(feed).expect(200, { available: true, clips: [] });
});
