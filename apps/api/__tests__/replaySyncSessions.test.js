"use strict";

process.env.MONGOMS_RUNTIME_DOWNLOAD = "false";
const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { ReplaySyncSessions } = require("../src/services/replaySyncSessions");

const HOUR = 3600000, LEASE = HOUR / 4, DAY = 24 * HOUR;
const BASE = Date.UTC(2040, 0, 1);
const USER = "user_account";
const A = { deviceId: "a".repeat(64), requestId: "retry-001" };
const B = { deviceId: "b".repeat(64), requestId: "retry-002" };
const ADMIN = { adminId: "user_moderator", reason: "   Repair older replays   ", mode: /** @type {const} */ ("force") };
const INACTIVE = { status: 409, code: "replay_sync_inactive" };
const COOL = { status: 429, code: "replay_sync_cooldown" };
const ACTIVE = { status: 409, code: "replay_sync_active" };
const PENDING = { status: 409, code: "replay_sync_override_pending" };
const BUSY = { status: 429, code: "replay_sync_batch_busy", retryAfterSeconds: 3 };

/** @type {MongoMemoryServer} */ let server;
/** @type {Awaited<ReturnType<typeof connect>>} */ let db;
/** @type {ReplaySyncSessions} */ let service;
/** @type {number} */ let time;
const instance = () => new ReplaySyncSessions(db, { now: () => time });
/** @param {number} ms */
const iso = ms => new Date(BASE + ms).toISOString();
/** @param {{runId:string}} run */
const lease = run => ({ deviceId: A.deviceId, runId: run.runId });

beforeAll(async () => {
  server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  db = await connect({ uri: server.getUri(), dbName: "sync_session_test" });
});
afterAll(async () => {
  if (db) await db.close();
  if (server) await server.stop();
});
beforeEach(async () => {
  time = BASE;
  service = instance();
  await db.replaySyncSessions.deleteMany({});
  await db.replaySyncAudit.deleteMany({});
});
afterEach(() => { jest.restoreAllMocks(); });

test("simultaneous starts across API instances admit one device and independent accounts", async () => {
  const trials = await Promise.allSettled(Array.from({ length: 16 }, (_, i) =>
    instance().start(USER, { ...A, deviceId: "device" + i })));
  expect(trials.filter(t => t.status === "fulfilled")).toHaveLength(1);
  for (const trial of trials) if (trial.status === "rejected") expect(trial.reason).toMatchObject(ACTIVE);
  expect(await db.replaySyncSessions.countDocuments({ userId: USER })).toBe(1);
  await expect(service.start("another-owner", A)).resolves.toMatchObject({ mode: "incremental" });
});

test("retrying one device request observes one run without exposing credentials or extending deadlines", async () => {
  expect(await service.status(USER)).toEqual({ nextEligibleAt: null, override: null, activeRun: null });
  const [first, ...retries] = await Promise.all(Array.from({ length: 12 }, () => instance().start(USER, A)));
  expect(first).toEqual({
    runId: expect.any(String), runKey: expect.any(String), engineVersion: "1.6.13", mode: "incremental",
    expiresAt: iso(LEASE), nextEligibleAt: iso(DAY),
  });
  for (const retry of retries) expect(retry).toEqual(first);
  time += 1000;
  expect(await service.start(USER, A)).toEqual(first);
  await expect(service.start(USER, { ...B, deviceId: A.deviceId })).rejects.toMatchObject(ACTIVE);
  const state = await service.status(USER);
  expect(state).toEqual({
    activeRun: { id: first.runId, startedAt: iso(0), updatedAt: iso(0), stalled: false },
    nextEligibleAt: iso(DAY), override: null,
  });
  const stored = await db.replaySyncSessions.findOne({ userId: USER });
  expect(stored).toMatchObject({ _id: USER, _schemaVersion: 1, userId: USER });
  expect(stored?.expireAt.getTime()).toBeGreaterThan(BASE + DAY);
  for (const secret of [A.deviceId, A.requestId]) expect(JSON.stringify([stored, first, state])).not.toContain(secret);
});

test("ingest checks do not extend the lease and every operation checks owner, device and fence", async () => {
  const run = await service.start(USER, A);
  const valid = lease(run);
  time += LEASE - 1;
  expect(await service.assertActive(USER, valid)).toEqual(run);
  for (const [owner, token] of /** @type {[string, typeof valid][]} */ ([
    ["other", valid], [USER, { ...valid, deviceId: B.deviceId }], [USER, { ...valid, runId: "wrong" }],
  ])) {
    await expect(service.assertActive(owner, token)).rejects.toMatchObject(INACTIVE);
    await expect(service.heartbeat(owner, token)).rejects.toMatchObject(INACTIVE);
    await expect(service.complete(owner, { ...token, outcome: "failed" })).rejects.toMatchObject(INACTIVE);
  }
  expect(await service.heartbeat(USER, valid)).toEqual({ ...run, expiresAt: iso(2 * LEASE - 1) });
  expect((await service.status(USER)).activeRun?.updatedAt).toBe(iso(LEASE - 1));
});

test("a crash can be recovered only by the same device and request, with one new fence", async () => {
  const run = await service.start(USER, A);
  time += LEASE;
  expect((await service.status(USER)).activeRun?.stalled).toBe(true);
  await expect(service.heartbeat(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(service.assertActive(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).rejects.toMatchObject(INACTIVE);
  for (const changed of [{ ...A, deviceId: B.deviceId }, { ...A, requestId: B.requestId }]) {
    await expect(service.start(USER, changed)).rejects.toMatchObject({ ...COOL, nextEligibleAt: iso(DAY) });
  }
  const [renewed, ...others] = await Promise.all(Array.from({ length: 12 }, () => instance().start(USER, A)));
  for (const r of others) expect(r).toEqual(renewed);
  expect(renewed.runId).not.toBe(run.runId);
  expect(renewed.runKey).toBe(run.runKey);
  expect(renewed.expiresAt).toBe(iso(2 * LEASE));
  expect(renewed.nextEligibleAt).toBe(iso(DAY));
  expect((await service.status(USER)).activeRun?.startedAt).toBe(iso(0));
  await expect(service.assertActive(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).rejects.toMatchObject(INACTIVE);
  expect(await service.assertActive(USER, lease(renewed))).toEqual(renewed);
});

test("an existing capped lease crosses the cooldown on its next heartbeat without rotating ownership", async () => {
  const run = await service.start(USER, A);
  time += DAY - 60_000;
  // Reproduce a live pre-deployment document, with just a minute left.
  await db.replaySyncSessions.updateOne({ userId: USER }, {
    $set: { "run.updatedAt": new Date(time), "run.expiresAt": new Date(run.nextEligibleAt) },
  });
  const renewed = await instance().heartbeat(USER, lease(run));
  expect(renewed).toEqual({ ...run, expiresAt: iso(DAY - 60_000 + LEASE) });
  const batch = await service.acquireBatch(USER, lease(run));
  time += 60_000;
  expect(await instance().status(USER)).toEqual({
    activeRun: { id: run.runId, startedAt: iso(0), updatedAt: iso(DAY - 60_000), stalled: false },
    nextEligibleAt: null, override: null,
  });
  expect(await instance().start(USER, A)).toEqual(renewed);
  await expect(instance().start(USER, B)).rejects.toMatchObject({ ...ACTIVE, nextEligibleAt: null });
  await expect(service.heartbeat(USER, { ...lease(run), deviceId: B.deviceId })).rejects.toMatchObject(INACTIVE);
  await expect(service.assertActive(USER, { ...lease(run), batchId: batch.batchId })).resolves.toEqual(renewed);
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).rejects.toMatchObject(BUSY);
  await service.releaseBatch(USER, batch);
  const end = { ...lease(run), outcome: "completed" };
  const idle = { activeRun: null, nextEligibleAt: null, override: null };
  expect(await service.complete(USER, end)).toEqual(idle);
  expect(await instance().complete(USER, end)).toEqual(idle);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  expect((await instance().start(USER, B)).nextEligibleAt).toBe(iso(2 * DAY));
});

test("a recovered run can cross 24h, but a missed lease after that frees the slot", async () => {
  const run = await service.start(USER, A);
  time += DAY - 60_000;
  const resumed = await service.start(USER, A);
  expect(resumed.expiresAt).toBe(iso(DAY - 60_000 + LEASE));
  expect(resumed.nextEligibleAt).toBe(run.nextEligibleAt);
  time += LEASE - 1;
  await expect(service.start(USER, B)).rejects.toMatchObject(ACTIVE);
  time++;
  expect(await service.status(USER)).toEqual({ activeRun: null, nextEligibleAt: null, override: null });
  await expect(service.heartbeat(USER, lease(resumed))).rejects.toMatchObject(INACTIVE);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  const next = await service.start(USER, B);
  expect(next.runKey).not.toBe(run.runKey);
  expect(next.mode).toBe("incremental");
  expect(next.nextEligibleAt).toBe(iso(2 * DAY - 60_000 + LEASE));
  await expect(service.complete(USER, { ...lease(resumed), outcome: "completed" })).rejects.toMatchObject(INACTIVE);
});

test("a multi-day forced run retains its original grant and outlives the original Mongo cleanup time", async () => {
  await service.override(USER, ADMIN);
  const run = await service.start(USER, A);
  const original = await db.replaySyncSessions.findOne({ userId: USER });
  // Accelerate the clock, keeping gaps strictly shorter than the lease.
  for (let i = 0; i < 3 * DAY; i += 12 * 60_000) {
    time += 12 * 60_000;
    const renewed = await service.heartbeat(USER, lease(run));
    expect(renewed).toMatchObject({ runKey: run.runKey, runId: run.runId, mode: "force", nextEligibleAt: iso(DAY) });
  }
  const stored = await db.replaySyncSessions.findOne({ userId: USER });
  expect(+original?.expireAt).toBeLessThan(time);
  expect(+stored?.expireAt).toBeGreaterThanOrEqual(time + LEASE + DAY);
  expect(stored?.requests).toEqual(original?.requests);
  expect(stored?.run.auditId).toBe(original?.run.auditId);
  await expect(instance().start(USER, B)).rejects.toMatchObject(ACTIVE);
  await expect(service.override(USER, ADMIN)).rejects.toMatchObject(ACTIVE);
  const grant = await service.override(USER, { ...ADMIN, mode: "incremental", supersedeRunId: run.runId });
  expect(grant.nextEligibleAt).toBeNull();
  expect(grant.activeRun).toBeNull();
  await expect(service.heartbeat(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  expect((await service.start(USER, B)).mode).toBe("incremental");
});

test("an admin review that outlives the extended lease cannot leave a grant for a stale run", async () => {
  await service.start(USER, A);
  time += DAY - 1000;
  const resumed = await service.start(USER, A);
  time += LEASE - 1;
  const save = db.replaySyncAudit.insertOne.bind(db.replaySyncAudit);
  jest.spyOn(db.replaySyncAudit, "insertOne").mockImplementationOnce(async doc => {
    time++;
    return save(doc);
  });
  await expect(service.override(USER, { ...ADMIN, supersedeRunId: resumed.runId })).rejects.toMatchObject(INACTIVE);
  expect((await instance().start(USER, B)).mode).toBe("incremental");
});

test.each(["completed", "failed", "cancelled"])("%s is terminal and preserves the account cooldown", async outcome => {
  const run = await service.start(USER, A);
  const input = { ...lease(run), outcome };
  time += 1234;
  const state = await service.complete(USER, input);
  expect(state).toEqual({ activeRun: null, nextEligibleAt: iso(DAY), override: null });
  expect(await instance().complete(USER, input)).toEqual(state);
  await expect(service.complete(USER, { ...input, outcome: outcome === "failed" ? "cancelled" : "failed" }))
    .rejects.toMatchObject(INACTIVE);
  await expect(service.heartbeat(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  for (const request of [A, B]) {
    await expect(service.start(USER, request)).rejects.toMatchObject({ ...COOL, nextEligibleAt: iso(DAY), retryAfterSeconds: 86399 });
  }
  time = BASE + DAY;
  await expect(service.start(USER, B)).resolves.toMatchObject({ nextEligibleAt: iso(2 * DAY) });
});

test.each(/** @type {const} */ (["incremental", "force"]))("admin %s is audited, expiring and consumable once", async mode => {
  const run = await service.start(USER, A);
  await service.complete(USER, { ...lease(run), outcome: "cancelled" });
  time += HOUR;
  const grant = await service.override(USER, { ...ADMIN, mode });
  expect(grant).toEqual({ activeRun: null, nextEligibleAt: iso(DAY), override: { mode, expiresAt: iso(2 * HOUR) } });
  expect(await service.status(USER)).toEqual(grant);
  await expect(service.override(USER, ADMIN)).rejects.toMatchObject(PENDING);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  const first = await service.start(USER, B);
  expect(first).toMatchObject({ mode, nextEligibleAt: iso(HOUR + DAY) });
  expect(await service.start(USER, B)).toEqual(first);
  expect((await service.status(USER)).override).toBeNull();
  const audit = await db.replaySyncAudit.findOne({ userId: USER });
  expect(audit).toMatchObject({
    _schemaVersion: 1, userId: USER, adminId: ADMIN.adminId, mode, reason: ADMIN.reason.trim(), granted: true,
    createdAt: new Date(time), expiresAt: new Date(time + HOUR), consumedAt: new Date(time), runId: first.runId,
  });
  expect(JSON.stringify(audit)).not.toContain(B.deviceId);
  await service.complete(USER, { deviceId: B.deviceId, runId: first.runId, outcome: "failed" });
  await expect(service.start(USER, { ...A, requestId: "third" })).rejects.toMatchObject(COOL);
  time += DAY;
  await expect(service.start(USER, { ...A, requestId: "third" })).resolves.toMatchObject({ mode: "incremental" });
});

test("an unused grant expires at one hour without cancelling the existing cooldown", async () => {
  const run = await service.start(USER, A);
  await service.complete(USER, { ...lease(run), outcome: "completed" });
  await service.override(USER, ADMIN);
  time += HOUR;
  expect((await service.status(USER)).override).toBeNull();
  await expect(service.start(USER, B)).rejects.toMatchObject(COOL);
  time += DAY;
  await expect(service.start(USER, B)).resolves.toMatchObject({ mode: "incremental" });
});

test.each([0, LEASE])("overriding at age %i requires the current run id, fences it, and blocks stale restarts", async age => {
  const run = await service.start(USER, A);
  time += age;
  await expect(service.override(USER, ADMIN)).rejects.toMatchObject(ACTIVE);
  await expect(service.override(USER, { ...ADMIN, supersedeRunId: "other" })).rejects.toMatchObject(ACTIVE);
  const state = await service.override(USER, { ...ADMIN, supersedeRunId: run.runId });
  expect(state.activeRun).toBeNull();
  expect((await db.replaySyncAudit.findOne({ granted: true }))?.supersedeRunId).toBe(run.runId);
  await expect(service.heartbeat(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  const replacement = await service.start(USER, B);
  expect(replacement.mode).toBe("force");
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).rejects.toMatchObject(INACTIVE);
  time += LEASE;
  const recovered = await service.start(USER, B);
  expect(recovered).toMatchObject({ mode: "force", nextEligibleAt: replacement.nextEligibleAt });
  expect(recovered.runId).not.toBe(replacement.runId);
  expect(recovered.runKey).toBe(replacement.runKey);
});

test("parallel admin grants and parallel claimants have only one winner each", async () => {
  const grants = await Promise.allSettled(Array.from({ length: 12 }, () => instance().override(USER, ADMIN)));
  expect(grants.filter(t => t.status === "fulfilled")).toHaveLength(1);
  for (const grant of grants) if (grant.status === "rejected") expect(grant.reason).toMatchObject(PENDING);
  const claims = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    instance().start(USER, { deviceId: "dev" + i, requestId: "claim" + i })));
  expect(claims.filter(t => t.status === "fulfilled")).toHaveLength(1);
  for (const claim of claims) {
    if (claim.status === "rejected") expect(claim.reason).toMatchObject(ACTIVE);
    else expect(claim.value.mode).toBe("force");
  }
  expect(await db.replaySyncAudit.countDocuments({ granted: true, consumedAt: { $exists: true } })).toBe(1);
});

test("override fails closed before any permit or revocation when its audit cannot be persisted", async () => {
  const run = await service.start(USER, A);
  jest.spyOn(db.replaySyncAudit, "insertOne").mockRejectedValueOnce(new Error("audit unavailable"));
  await expect(service.override(USER, { ...ADMIN, supersedeRunId: run.runId })).rejects.toThrow("audit unavailable");
  expect(await instance().assertActive(USER, lease(run))).toEqual(run);
  expect((await service.status(USER)).override).toBeNull();
});

test("an admin precondition cannot supersede a different run after a concurrent recovery", async () => {
  const run = await service.start(USER, A);
  time += LEASE;
  const save = db.replaySyncAudit.insertOne.bind(db.replaySyncAudit);
  jest.spyOn(db.replaySyncAudit, "insertOne").mockImplementationOnce(async doc => {
    await instance().start(USER, A);
    return save(doc);
  });
  await expect(service.override(USER, { ...ADMIN, supersedeRunId: run.runId })).rejects.toMatchObject(ACTIVE);
  const status = await service.status(USER);
  expect(status.override).toBeNull();
  expect(status.activeRun?.id).not.toBe(run.runId);
  expect(await db.replaySyncAudit.countDocuments({ granted: false })).toBe(1);
});

test("strict engine versions survive storage and renewal, and a resumed request cannot downgrade", async () => {
  const request = { ...A, engineVersion: "1.10.4" };
  const first = await service.start(USER, request);
  expect(first.engineVersion).toBe(request.engineVersion);
  expect((await instance().heartbeat(USER, lease(first))).engineVersion).toBe(request.engineVersion);
  expect((await service.assertActive(USER, lease(first))).engineVersion).toBe(request.engineVersion);
  const old = { ...A, engineVersion: "1.9.99" };
  await expect(service.start(USER, old)).rejects.toMatchObject({ code: "replay_sync_engine_downgrade" });
  time += LEASE;
  await expect(service.start(USER, old)).rejects.toMatchObject({ code: "replay_sync_engine_downgrade" });
  const next = await service.start(USER, { ...A, engineVersion: "1.10.5" });
  expect(next.engineVersion).toBe("1.10.5");
  expect(next.runId).not.toBe(first.runId);
  await expect(service.assertActive(USER, lease(first))).rejects.toMatchObject(INACTIVE);
});

test("rejects untrusted mode, malformed identifiers, bad engine versions, outcomes, reasons and stale revocations", async () => {
  const bad = { status: 400, code: "replay_sync_request_invalid" };
  for (const input of [{ ...A, mode: "force" }, { ...A, engineVersion: "1.06.13" }, { ...A, deviceId: "" },
    { ...A, requestId: "bad\nid" }, { ...A, requestId: "t".repeat(129) }]) {
    await expect(service.start(USER, input)).rejects.toMatchObject(bad);
  }
  for (const reason of ["    tiny   ", "x".repeat(301), "contains\u0000null"]) {
    await expect(service.override(USER, { ...ADMIN, reason })).rejects.toMatchObject(bad);
  }
  await expect(service.override(USER, { ...ADMIN, supersedeRunId: "unknown" })).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...A, runId: "bad", outcome: "partial" })).rejects.toMatchObject(bad);
  expect(await db.replaySyncSessions.countDocuments({})).toBe(0);
  expect(await db.replaySyncAudit.countDocuments({})).toBe(0);
});

test("the real Mongo clock enforces expiry even before asynchronous TTL cleanup", async () => {
  const live = new ReplaySyncSessions(db);
  const run = await live.start(USER, A);
  await live.heartbeat(USER, lease(run));
  expect((await live.assertActive(USER, lease(run))).runId).toBe(run.runId);
  const batch = await live.acquireBatch(USER, lease(run));
  await expect(live.acquireBatch(USER, lease(run))).rejects.toMatchObject(BUSY);
  await live.releaseBatch(USER, batch);
  await db.replaySyncSessions.updateOne({ userId: USER }, { $set: { "run.expiresAt": new Date(0) } });
  await expect(live.assertActive(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  await expect(live.heartbeat(USER, lease(run))).rejects.toMatchObject(INACTIVE);
  const renewed = await live.start(USER, A);
  expect(renewed.runId).not.toBe(run.runId);
  await expect(live.complete(USER, { ...lease(renewed), outcome: "completed" })).resolves.toMatchObject({ activeRun: null });
});

test("a sleeping device's stale terminal retry cannot consume an override after the cooldown", async () => {
  const old = await service.start(USER, A);
  time += DAY + HOUR;
  await service.override(USER, ADMIN);
  await expect(service.complete(USER, { ...lease(old), outcome: "completed" })).rejects.toMatchObject(INACTIVE);
  await expect(service.start(USER, A)).rejects.toMatchObject(INACTIVE);
  const fresh = await service.start(USER, B);
  expect(fresh.mode).toBe("force");
  expect(fresh.runKey).not.toBe(old.runKey);
});

test("only one worker acquires upload ownership, while reads and heartbeats remain available", async () => {
  const run = await service.start(USER, A);
  const trials = await Promise.allSettled(Array.from({ length: 16 }, () => instance().acquireBatch(USER, lease(run))));
  const won = trials.filter(trial => trial.status === "fulfilled");
  expect(won).toHaveLength(1);
  for (const trial of trials) if (trial.status === "rejected") expect(trial.reason).toMatchObject(BUSY);
  const batch = won[0].value;
  expect(batch).toMatchObject({ ...run, batchId: expect.any(String) });
  expect(await service.assertActive(USER, { ...lease(run), batchId: batch.batchId })).toEqual(run);
  expect(await service.assertActive(USER, lease(run))).toEqual(run);
  await expect(service.heartbeat(USER, lease(run))).resolves.toEqual(run);
  await expect(service.acquireBatch(USER, { ...lease(run), deviceId: B.deviceId })).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).rejects.toMatchObject(BUSY);
  await service.releaseBatch(USER, batch);
  await service.releaseBatch(USER, batch);
  await expect(service.assertActive(USER, { ...lease(run), batchId: batch.batchId })).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...lease(run), outcome: "completed" })).resolves.toMatchObject({ activeRun: null });
  await expect(service.acquireBatch(USER, lease(run))).rejects.toMatchObject(INACTIVE);
});

test("an abandoned worker expires at four minutes, and cannot release its successor", async () => {
  const run = await service.start(USER, A);
  const old = await service.acquireBatch(USER, lease(run));
  time += 240000 - 1;
  await service.heartbeat(USER, lease(run));
  await expect(instance().acquireBatch(USER, lease(run))).rejects.toMatchObject(BUSY);
  time++;
  await expect(service.assertActive(USER, { ...lease(run), batchId: old.batchId })).rejects.toMatchObject(INACTIVE);
  const fresh = await service.acquireBatch(USER, lease(run));
  expect(fresh.batchId).not.toBe(old.batchId);
  await instance().releaseBatch(USER, old);
  await instance().releaseBatch("other", fresh);
  await instance().releaseBatch(USER, { ...fresh, runId: "wrong" });
  await expect(service.assertActive(USER, { ...lease(run), batchId: fresh.batchId })).resolves.toMatchObject({ runId: run.runId });
  await expect(service.acquireBatch(USER, lease(run))).rejects.toMatchObject(BUSY);
});

test("renewal cannot extend a batch past the lease in effect at acquisition", async () => {
  const run = await service.start(USER, A);
  time += LEASE - 100;
  const batch = await service.acquireBatch(USER, lease(run));
  time += 50;
  await service.heartbeat(USER, lease(run));
  time += 50;
  await expect(service.assertActive(USER, { ...lease(run), batchId: batch.batchId })).rejects.toMatchObject(INACTIVE);
  await expect(service.complete(USER, { ...lease(run), outcome: "cancelled" })).resolves.toMatchObject({ activeRun: null });
});

test("an explicit admin override fences a worker even if a heartbeat raced the audit", async () => {
  const original = await service.start(USER, A);
  const batch = await service.acquireBatch(USER, lease(original));
  const save = db.replaySyncAudit.insertOne.bind(db.replaySyncAudit);
  jest.spyOn(db.replaySyncAudit, "insertOne").mockImplementationOnce(async doc => {
    await instance().heartbeat(USER, lease(original));
    return save(doc);
  });
  await service.override(USER, { ...ADMIN, supersedeRunId: original.runId });
  await expect(service.assertActive(USER, { ...lease(original), batchId: batch.batchId })).rejects.toMatchObject(INACTIVE);
  const fresh = await service.start(USER, B);
  const worker = await instance().acquireBatch(USER, { ...B, runId: fresh.runId });
  await service.releaseBatch(USER, batch);
  await expect(service.assertActive(USER, { ...B, runId: worker.runId, batchId: worker.batchId }))
    .resolves.toMatchObject({ runId: fresh.runId });
});
