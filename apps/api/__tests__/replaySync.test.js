// @ts-nocheck
"use strict";

const request = require("supertest");
const { randomUUID, createHash } = require("node:crypto");
const { startHarness, resetCollections, insertDeviceToken, sampleGame, userIdForClerk } = require("./helpers/browserIngestHarness");
const { ENGINE_FLOOR } = require("../src/services/replaySyncPlanner");

jest.mock("@clerk/backend", () => ({
  verifyToken: jest.fn(async token => {
    if (token === "admin" || token.startsWith("owner-")) return { sub: "user_" + token };
    throw new Error("invalid");
  }),
}));

let harness, owner, device, second, admin, planner, login;
const headers = token => ({ authorization: "Bearer " + token });
const start = (id = randomUUID(), fields = {}) => ({ requestId: id, engineVersion: ENGINE_FLOOR, agentVersion: "0.27.7", ...fields });
const hash = n => createHash("sha256").update("replay " + n).digest("hex");
const game = (n, fields) => sampleGame(n, {
  playSignatureSha256: hash(n), engineVersion: ENGINE_FLOOR, agentVersion: "0.27.7", ...fields,
});
const post = (path, body, token = device) => request(harness.app).post("/v1/" + path).set(headers(token)).send(body);
const call = (action, body, token) => post("replay-sync/" + action, body, token);
const submit = (runId, ...games) => post("games", { replaySyncRunId: runId, games });
const status = (token = login) => request(harness.app).get("/v1/replay-sync/status").set(headers(token));
const manifest = (runId, ids) => call("manifest", { runId, items: ids.map(n => ({ sha256: hash(n) })) });
const approval = { mode: "force", reason: "Rebuild a damaged analysis" };
const adminPath = id => "admin/users/" + id + "/replay-sync";
const override = (body, token = "admin", id = owner) => post(adminPath(id) + "/override", body, token);

beforeAll(async () => {
  harness = await startHarness("replay_sync_integration", { adminUserIds: ["user_admin"] });
  await status("admin").expect(200);
  admin = await userIdForClerk(harness.db, "user_admin");
  planner = harness.services.replaySync;
}, 60000);
beforeEach(async () => {
  await resetCollections(harness.db);
  login = "owner-" + randomUUID();
  await status().expect(200);
  owner = await userIdForClerk(harness.db, "user_" + login);
  await harness.db.replaySyncSessions.deleteMany({});
  await harness.db.replaySyncAudit.deleteMany({});
  await harness.db.reanalysisJobs.deleteMany({});
  planner.files = null;
  device = await insertDeviceToken(harness.db, owner);
  second = await insertDeviceToken(harness.db, owner);
});
afterAll(async () => { await harness?.stop(); });

test("admission binds the account and paired device, cooldown covers a cancelled run, normal new games still work", async () => {
  await call("start", start(), login).expect(403);
  await call("start", start(undefined, { mode: "force" })).expect(400);
  await call("start", start(undefined, { agentVersion: "0.27.6" })).expect(426);
  await call("start", start(undefined, { engineVersion: "1.6.0" })).expect(426);
  const id = randomUUID();
  const first = await call("start", start(id)).expect(200);
  const { runId } = first.body;
  expect(first.body.mode).toBe("incremental");
  expect(first.body.runKey).toBeUndefined();
  expect((await call("start", start(id)).expect(200)).body.runId).toBe(runId);
  expect((await call("start", start(id), second).expect(409)).body.error.code).toBe("replay_sync_active");
  await call("heartbeat", { runId }, second).expect(409);
  await call("heartbeat", { runId }).expect(200);
  await post("import/start", { force: true }, login).expect(409);
  await post("macro/backfill/start", { force: true }, login).expect(409);
  await call("manifest", { runId, items: [{ sha256: hash(1) }] }, second).expect(409);
  await post("games", { games: [game(1)], replaySyncRunId: runId }, second).expect(409);
  await post("games", { games: [game(1)], replaySyncRunId: runId }, "admin").expect(403);
  await call("finish", { runId, outcome: "cancelled" }).expect(200);
  const blocked = await call("start", start(), second).expect(429);
  expect(blocked.body.error).toMatchObject({ code: "replay_sync_cooldown", nextEligibleAt: first.body.nextEligibleAt });
  expect(+blocked.headers["retry-after"]).toBeGreaterThan(86300);
  await post("import/start", { force: true }, login).expect(429);
  await post("macro/backfill/start", { force: true }, login).expect(429);
  await submit(runId, game(1)).expect(409);
  expect((await submit(undefined, game(1)).expect(202)).body.accepted[0].created).toBe(true);
});

test("a connected 0.27.7 Agent keeps working beyond the start cooldown while all competing entry points stay blocked", async () => {
  const first = (await call("start", start()).expect(200)).body;
  const { runId } = first;
  // Simulate an older live run using real Mongo time. Its original cleanup
  // deadline is approaching and its 24-hour wait has already elapsed.
  const now = Date.now();
  const hour = 3_600_000;
  const elapsed = new Date(now - 23 * hour);
  await harness.db.replaySyncSessions.updateOne({ userId: owner }, { $set: {
    "run.startedAt": new Date(now - 47 * hour), nextEligibleAt: elapsed, expireAt: new Date(now + hour),
  } });
  const renewed = (await call("heartbeat", { runId }).expect(200)).body;
  expect(renewed).toMatchObject({ runId, mode: first.mode, nextEligibleAt: elapsed.toISOString() });
  expect((await harness.db.replaySyncSessions.findOne({ userId: owner })).expireAt.getTime()).toBeGreaterThan(now + 24 * hour);
  const visible = (await status().expect(200)).body;
  expect(visible).toMatchObject({ nextEligibleAt: null, activeRun: { id: runId, stalled: false } });
  const adminView = await request(harness.app).get("/v1/" + adminPath(owner)).set(headers("admin")).expect(200);
  expect(adminView.body).toEqual(visible);
  for (const res of [
    await call("start", start(), second).expect(409),
    await post("import/start", { force: true }, login).expect(409),
    await post("macro/backfill/start", { force: true }, login).expect(409),
  ]) expect(res.body.error).toMatchObject({ code: "replay_sync_active", nextEligibleAt: null });
  await override(approval).expect(409);
  expect((await manifest(runId, [1]).expect(200)).body.items[0].action).toBe("parse");
  expect((await submit(runId, game(1)).expect(202)).body.accepted[0].created).toBe(true);
  expect((await manifest(runId, [1]).expect(200)).body.items[0].action).toBe("current");
  await call("finish", { runId, outcome: "completed" }).expect(200);
  const next = (await call("start", start(), second).expect(200)).body;
  expect(next.runId).not.toBe(runId);
  await call("heartbeat", { runId }).expect(409);
});

test("manifest screens only the owner, recognizes renamed originals, protects excluded games, repairs archives without analysis", async () => {
  const { runId } = (await call("start", start()).expect(200)).body;
  const row = n => ({ userId: owner, ingestSource: "agent", ...game(n) });
  const file = n => ({ sha256: hash(n), storedAt: new Date(), sizeBytes: 4096 });
  await harness.db.games.insertMany([
    { ...row(1), replayFile: file(1) }, { ...row(2), engineVersion: "1.6.10" },
    { ...row(3), agentVersion: "0.27.5" }, { ...row(4), excluded: true },
    { ...row(5), userId: admin }, { ...row(6), _deleted: true },
    { ...row(7), replayFile: file(7) }, row(8),
    { ...row(9), replayFile: file(9), playSignatureSha256: undefined, agentVersion: "0.26.2" },
    { ...row(10), isResumedFromReplay: true }, { ...row(11), _deletionPending: true },
    { ...row(12), agentVersion: "0.27.6", replayFile: file(12) },
  ]);
  const verify = jest.fn(async (_user, id) => id !== game(7).gameId);
  planner.files = { verifyAvailableMarker: verify };
  const response = await manifest(runId, [1,2,3,4,5,6,7,8,9,10,11,12,1]).expect(200);
  expect(response.body.items.map(x => x.action)).toEqual([
    "current","parse","parse","excluded","parse","excluded","archive","archive","parse","excluded","excluded","current","current",
  ]);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(response.body.items[4]).toEqual({ sha256: hash(5), action: "parse" });
  expect(response.body.items[6].gameId).toBe(game(7).gameId);
  verify.mockRejectedValue(new Error("storage offline"));
  const retried = await manifest(runId, [1,7]).expect(200);
  expect(retried.body.items.map(x => x.action)).toEqual(["current","archive"]);
  expect(verify).toHaveBeenCalledTimes(4);
  await manifest(runId, []).expect(400);
  await manifest(runId, Array(201).fill(1)).expect(400);
  await call("manifest", { runId, items: [{ sha256: { $gt: "" } }] }).expect(400);
  await call("manifest", { runId, items: [{ sha256: hash(1), userId: admin }] }).expect(400);
});

test("bulk retries and untagged desktop uploads cannot overwrite current or stale analysis, force applies once", async () => {
  const old = game(1, { engineVersion: "1.6.11", agentVersion: "0.27.5" });
  await submit(undefined, old, game(2)).expect(202);
  const read = () => harness.db.games.find({ userId: owner }).sort({ gameId: 1 }).toArray();
  const before = await read();
  const runId = (await call("start", start()).expect(200)).body.runId;
  const next = game(1, { buildLog: ["[0:15] Gateway"] });
  const forged = game(2, { buildLog: ["[0:15] Nexus"], _replaySyncRun: "spoofed", force: true });
  await submit(undefined, next, forged).expect(202);
  await post("games", forged).expect(202);
  await post("games", forged, login).expect(202);
  const moved = await submit(undefined, game(11, { playSignatureSha256: hash(2) })).expect(202);
  expect(moved.body.rejected[0].errors).toContain("replay_sync_original_mismatch");
  expect(await read()).toEqual(before);
  expect((await submit(runId, old).expect(202)).body.rejected[0].errors).toContain("replay_sync_parse_invalid");
  expect((await submit(runId, game(1, { playSignatureSha256: hash(9) })).expect(202)).body.rejected[0].errors)
    .toContain("replay_sync_original_mismatch");
  const res = await submit(runId, next, forged, game(3)).expect(202);
  expect(res.body.accepted).toHaveLength(3);
  const after = await read();
  expect(after[0].engineVersion).toBe(ENGINE_FLOOR);
  expect(after[1]).toEqual(before[1]);
  expect(after[2]._replaySyncRun).toBe(after[0]._replaySyncRun);
  await submit(runId, next, forged).expect(202);
  expect(await read()).toEqual(after);
  await call("finish", { runId, outcome: "completed" }).expect(200);
  await override(approval).expect(200);
  const fresh = (await call("start", start()).expect(200)).body;
  expect(fresh.mode).toBe("force");
  expect((await manifest(fresh.runId, [1,2])).body.items.map(x => x.action)).toEqual(["parse","parse"]);
  await submit(fresh.runId, next, forged).expect(202);
  const forced = await read();
  expect(forced[1]._replaySyncRun).not.toBe("spoofed");
  expect(forced[1]._replaySyncRun).toBeDefined();
  expect(forced[1]._customBuildRevision).not.toBe(before[1]._customBuildRevision);
  expect((await manifest(fresh.runId, [1,2])).body.items.map(x => x.action)).toEqual(["current","current"]);
  await submit(fresh.runId, next, forged).expect(202);
  expect(await read()).toEqual(forced);
  expect(await harness.db.gameDetails.countDocuments({ userId: owner })).toBe(3);
  await call("finish", { runId: fresh.runId, outcome: "completed" }).expect(200);
  await call("start", start()).expect(429);
});

test("admin approval is explicit, scoped and audited, including an override on the admin's own account", async () => {
  await override(approval, login).expect(403);
  await override(approval, device).expect(403);
  await override(approval, "admin", "missing").expect(404);
  await override({ ...approval, reason: "  " }).expect(400);
  const runId = (await call("start", start()).expect(200)).body.runId;
  await override(approval).expect(409);
  await override({ ...approval, supersedeRunId: randomUUID() }).expect(409);
  const response = await override({ ...approval, supersedeRunId: runId }).expect(200);
  expect(response.body.activeRun).toBeNull();
  expect(response.body.override.mode).toBe("force");
  await submit(runId, game(6)).expect(409);
  expect((await status().expect(200)).body).toEqual(response.body);
  expect(JSON.stringify(response.body)).not.toContain(approval.reason);
  await override(approval).expect(409);
  expect(await harness.db.replaySyncAudit.findOne({ userId: owner })).toMatchObject({ adminId: admin, ...approval, supersedeRunId: runId });
  await override({ ...approval, mode: "incremental" }, "admin", admin).expect(200);
  const self = await request(harness.app).get("/v1/" + adminPath(admin)).set(headers("admin")).expect(200);
  expect(self.body.override.mode).toBe("incremental");
  expect((await call("start", start(), second).expect(200)).body.mode).toBe("force");
});

test("an interrupted tag remains retryable and completion prevents a second classification", async () => {
  const { runId } = (await call("start", start()).expect(200)).body;
  const tag = jest.spyOn(harness.services.customBuilds, "tagSingleGame").mockRejectedValueOnce(new Error("interrupted"));
  try {
    const first = await submit(runId, game(1)).expect(202);
    expect(first.body.rejected[0].retryable).toBe(true);
    expect((await manifest(runId, [1])).body.items[0].action).toBe("parse");
    await submit(runId, game(1)).expect(202);
    expect((await manifest(runId, [1])).body.items[0].action).toBe("current");
    await submit(runId, game(1)).expect(202);
    expect(tag).toHaveBeenCalledTimes(2);
    expect(await harness.db.games.countDocuments({ userId: owner })).toBe(1);
  } finally { tag.mockRestore(); }
});

test("targeted game repairs remain single use and cannot be repeated as a bulk replacement", async () => {
  const id = game(1).gameId;
  await submit(undefined, game(1)).expect(202);
  const read = () => harness.db.games.findOne({ userId: owner, gameId: id });
  const first = (await read())._customBuildRevision;
  expect(planner.requestRepair(owner, id)).toBe(true);
  await submit(undefined, game(1)).expect(202);
  const repaired = (await read())._customBuildRevision;
  expect(repaired).not.toBe(first);
  await submit(undefined, game(1)).expect(202);
  expect((await read())._customBuildRevision).toBe(repaired);
  for (let n = 2; n <= 8; n++) expect(planner.requestRepair(owner, game(n).gameId)).toBe(true);
  expect(planner.requestRepair(owner, id)).toBe(false);
});
