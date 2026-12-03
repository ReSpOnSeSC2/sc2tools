// @ts-nocheck
"use strict";
const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");
const oauth = require("../src/services/platformOauthClients");
const { PlatformIntegrationsService } = require("../src/services/platformIntegrations");
let mongo, client, db, service, providerFetch, hooks, scopes, now;
const KEY = Buffer.alloc(32, 53), OWNER = "ads-owner", AD_SCOPE = "channel:edit:commercial";
const configuration = { enabled: true, encryptionKey: KEY, twitch: { clientId: "mock-client", clientSecret: "mock-secret", redirectUri: "https://api.fixture.invalid/v1/integrations/twitch/callback" } };
beforeAll(async () => {
  mongo = await MongoMemoryServer.create(); client = await MongoClient.connect(mongo.getUri()); const database = client.db("twitch_ads_oauth");
  db = { platformConnections: database.collection("connections"), platformOauthStates: database.collection("states"), platformWebhookReceipts: database.collection("receipts"), platformEvents: database.collection("events") };
  await db.platformConnections.createIndex({ userId: 1, platform: 1 }, { unique: true });
});
afterAll(async () => { await client?.close(); await mongo?.stop(); });
beforeEach(async () => {
  for (const collection of Object.values(db)) await collection.deleteMany({});
  now = Date.UTC(2026, 11, 3, 12); scopes = oauth.scopesForPurpose("twitch", "ads");
  providerFetch = jest.fn(async () => { throw new Error("Real provider access is forbidden"); });
  hooks = { ...oauth, validateTwitchUserToken: jest.fn(async () => ({ userId: "42", userName: "Synthetic broadcaster", clientId: configuration.twitch.clientId, scopes })),
    exchangeTwitchCode: jest.fn(async () => ({ accessToken: "mock-new-access", refreshToken: "mock-new-refresh", scopes, expiresAt: new Date(now + 3600000) })),
    getTwitchAppToken: jest.fn(async () => "mock-app-token"), reconcileTwitchEventSubscriptions: jest.fn(async () => {}), revokeTwitchToken: jest.fn(async () => {}) };
  service = new PlatformIntegrationsService(db, { config: configuration, overlayTokens: { list: async () => [] }, oauth: hooks, fetchImpl: providerFetch, now: () => now });
});
async function connect(metadata = { adsConsent: true }, granted = scopes) {
  await service.vault.saveConnection(OWNER, "twitch", { accessToken: "mock-access", refreshToken: "mock-refresh", expiresAt: new Date(now + 3600000), platformUserId: "42", platformUserName: "Synthetic broadcaster", scopes: granted, metadata });
}

test("a completed Connect ad breaks stores the ad consent, and only that consent", async () => {
  const flow = await service.begin(OWNER, "twitch", { purpose: "ads" });
  expect(new URL(flow.authorizeUrl).searchParams.get("scope").split(" ")).toEqual([...oauth.TWITCH_SCOPES, AD_SCOPE]);
  await service.complete("twitch", { state: new URL(flow.authorizeUrl).searchParams.get("state"), code: "disposable-code" });
  const row = await service.vault.getConnection(OWNER, "twitch");
  expect(row.metadata).toMatchObject({ adsConsent: true, raidsConsent: false, predictionsConsent: false, rewardsConsent: false, clipsConsent: false, streamingConsent: false });
  expect(row.scopes).toContain(AD_SCOPE);
  expect(await service.withTwitchAutomationGrant(OWNER, { ads: true }, async grant => grant.platformUserId)).toBe("42");
  expect((await service.statuses(OWNER)).platforms.find(item => item.platform === "twitch")).toMatchObject({ adsConsent: true, connected: true });
  expect(providerFetch).not.toHaveBeenCalled();
});

test.each(["consent", "scope"])("a grant without the ad %s cannot enter the callback", async denied => {
  await connect(denied === "consent" ? {} : { adsConsent: true }, denied === "scope" ? oauth.TWITCH_SCOPES : scopes);
  const callback = jest.fn();
  await expect(service.withTwitchAutomationGrant(OWNER, { ads: true }, callback)).rejects.toMatchObject({ status: 403 });
  expect(callback).not.toHaveBeenCalled();
});

test("another connect keeps a granted ad permission on the same account and never adds an unconsented one", async () => {
  await connect({ adsConsent: true });
  const kept = await service.begin(OWNER, "twitch", { purpose: "raids" });
  expect(new URL(kept.authorizeUrl).searchParams.get("scope").split(" ")).toContain(AD_SCOPE);
  await connect({}, scopes);
  const dropped = await service.begin(OWNER, "twitch", { purpose: "raids" });
  expect(new URL(dropped.authorizeUrl).searchParams.get("scope").split(" ")).not.toContain(AD_SCOPE);
});

test("an ads-only grant takes the distributed lease, so a second process cannot enter", async () => {
  await connect(); let release; const held = new Promise(resolve => { release = resolve; }); let entered; const started = new Promise(resolve => { entered = resolve; });
  const first = service.withTwitchAutomationGrant(OWNER, { ads: true }, async grant => { await grant.assertCurrent(); entered(); await held; return "done"; }); await started;
  const peer = new PlatformIntegrationsService(db, { config: configuration, overlayTokens: { list: async () => [] }, oauth: hooks, fetchImpl: providerFetch, now: () => now });
  await expect(peer.withTwitchAutomationGrant(OWNER, { ads: true }, async () => "must-not-enter")).rejects.toMatchObject({ status: 409, code: "streaming_account_busy" });
  release(); expect(await first).toBe("done");
});
