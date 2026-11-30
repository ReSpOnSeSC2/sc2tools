"use strict";

const request = require("supertest");
const { startHarness } = require("./helpers/browserIngestHarness");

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
