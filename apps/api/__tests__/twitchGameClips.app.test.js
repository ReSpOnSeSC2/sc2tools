"use strict";

const request = require("supertest");
const { startHarness, insertDeviceToken, sampleGame, userIdForClerk } = require("./helpers/browserIngestHarness");
const { scopesForPurpose } = require("../src/services/platformOauthClients");

jest.mock("@clerk/backend", () => ({ verifyToken: jest.fn(async () => ({ sub: "clerk_clip_fixture" })) }));

const overlayToken = "fixture-dock-token";
/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;

beforeAll(async () => {
  harness = await startHarness("twitch_game_clips_app", { twitchClipsEnabled: false });
  await harness.db.overlayTokens.insertOne({
    token: overlayToken,
    userId: "fixture-streamer",
    revokedAt: null,
  });
});

afterAll(async () => { await harness?.stop(); });

test("the app serves the clip wall gate without a bearer token", async () => {
  await request(harness.app).get("/v1/game-clips").expect(200, { available: false, clips: [] });
});

test("the closed wall blocks browsing and sharing but still allows owners to remove clips", async () => {
  const path = "/v1/me/twitch-clips/wall";
  const owner = "Bearer local-mock";
  await request(harness.app).get(path).set("authorization", owner)
    .expect(200, { available: false, permission: false, clips: [] });
  await request(harness.app).get("/v1/me/twitch-clips/recent").set("authorization", owner).expect(409);
  await request(harness.app).post(path).set("authorization", owner).send({ clipId: "Example" }).expect(409);
  await request(harness.app).delete(path).set("authorization", owner).send({ clipId: "Example" })
    .expect(200, { removed: false });
});

test.each(["/v1/multichat", "/v1/overlay/multichat"])("%s clip list and downloads use the Dock token", async prefix => {
  const owner = `${prefix}/${overlayToken}/twitch-clips`;
  const unknown = `${prefix}/unrecognized-token/twitch-clips`;
  await request(harness.app).get(owner).expect("Cache-Control", "private, no-store")
    .expect(200, { available: false, clips: [] });
  const download = await request(harness.app).get(`${owner}/sample_clip/download`)
    .expect("Cache-Control", "private, no-store").expect(404);
  expect(download.body.error.code).toBe("clip_unavailable");
  await request(harness.app).get(unknown).expect(401, { error: { code: "invalid_overlay_token" } });
  await request(harness.app).get(`${unknown}/sample_clip/download`)
    .expect(401, { error: { code: "invalid_overlay_token" } });
});

const clientId = "clip-test-client";

/** @param {import("../src/services/platformIntegrations").PlatformIntegrationsService} integrations
 * @param {string} userId @param {number} started */
async function connectTwitch(integrations, userId, started) {
  if (!integrations.vault) throw new Error("Missing Twitch integration");
  const scopes = scopesForPurpose("twitch", "clips");
  const twitch = { confirmed: false, create: jest.fn() };
  integrations.rawFetchImpl = async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    switch (pathname) {
      case "/oauth2/validate": return Response.json({ user_id: "42", client_id: clientId, scopes });
      case "/helix/streams": return Response.json({ data: [{ user_id: "42", type: "live", id: "91",
        started_at: new Date(started - 300_000).toISOString() }] });
      case "/helix/videos": return Response.json({ data: [{ user_id: "42", type: "archive", id: "92", stream_id: "91" }] });
      case "/helix/videos/clips":
        twitch.create(init?.method, Object.fromEntries(searchParams));
        return Response.json({ data: [{ id: "ConfirmedWin" }] }, { status: 202 });
      case "/helix/clips": return Response.json({ data: twitch.confirmed ? [{ id: "ConfirmedWin", broadcaster_id: "42" }] : [] });
      default: throw new Error("Unexpected provider request");
    }
  };
  await integrations.vault.saveConnection(userId, "twitch", {
    platformUserId: "42", platformUserName: "Channel", scopes, accessToken: "mock-access",
    metadata: { clipsConsent: true, subscriptionsReady: true },
  });
  return twitch;
}

test("a missed start can recover from a trusted game update, clip one win and confirm it in the Dock", async () => {
  const { app, services, db, stop } = await startHarness("twitch_game_clips_enabled", {
    twitchClipsEnabled: true, platformIntegrations: {
      enabled: true, encryptionKey: Buffer.alloc(32, 17), twitch: { clientId },
    },
  });
  try {
    const owner = "Bearer local-mock";
    await request(app).get("/v1/me").set("authorization", owner).expect(200);
    const userId = await userIdForClerk(db, "clerk_clip_fixture");
    const device = `Bearer ${await insertDeviceToken(db, userId)}`;
    await db.overlayTokens.insertOne({ token: overlayToken, userId, revokedAt: null });
    const dock = `/v1/overlay/multichat/${overlayToken}/twitch-clips`;
    const clips = services.twitchClips;
    if (!clips) throw new Error("Missing clips service");
    const started = Date.now() - 508_000;
    const twitch = await connectTwitch(services.platformIntegrations, userId, started);
    await request(app).get(dock).expect(200, { available: true, reason: "disabled", clips: [] });
    await request(app).put("/v1/me/twitch-clips").set("authorization", owner)
      .send({ enabled: true, duration: 45, moments: ["burst", "fight", "win"] }).expect(200);
    const players = [{ name: "Me", race: "Protoss", type: "user" }, { name: "[Team]Opp#1234", race: "Zerg", type: "user" }];
    /** @param {string} bearer */
    const progress = bearer => request(app).post("/v1/agent/live").set("authorization", bearer).send({
      phase: "match_in_progress", isReplay: false, capturedAt: Date.now() / 1000, displayTime: 506,
      gameKey: `Me|Opp|${started}`, players, user: players[0], opponent: players[1],
    }).expect(200);
    const onReplay = jest.spyOn(clips, "onReplay");
    const game = sampleGame(1, { date: new Date().toISOString(), startedAt: new Date(started).toISOString(),
      durationSec: 508, playerCount: 2, matchFormat: "1v1" });
    await progress(owner);
    await request(app).post("/v1/games").set("authorization", device)
      .send({ games: [{ ...game, gameId: "unmatched" }] }).expect(202);
    await onReplay.mock.results[0].value;
    await request(app).get(dock).expect(200, { available: true, reason: "live_game_missing", clips: [] });
    await request(app).get("/v1/game-clips").expect(200, { available: true, clips: [] });
    expect(twitch.create).not.toHaveBeenCalled();
    onReplay.mockClear();
    await progress(device);
    const upload = () => request(app).post("/v1/games").set("authorization", device).send({ games: [game] }).expect(202);
    await upload();
    expect(onReplay).toHaveBeenCalledTimes(1);
    await onReplay.mock.results[0].value;
    expect(twitch.create).toHaveBeenCalledWith("POST", expect.objectContaining({ duration: "45", vod_id: "92", title: "Game win · PvZ" }));
    expect((await request(app).get(dock).expect(200)).body).toMatchObject({ reason: null, clips: [{ state: "pending", url: null }] });
    twitch.confirmed = true;
    await upload();
    expect((await request(app).get(dock).expect(200)).body.clips).toMatchObject([
      { state: "created", url: "https://clips.twitch.tv/ConfirmedWin" },
    ]);
    expect(twitch.create).toHaveBeenCalledTimes(1);
  } finally { await stop(); }
});
