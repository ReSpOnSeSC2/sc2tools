// @ts-nocheck
"use strict";

/**
 * Storage-backend integration tests for GameDetailsStore.
 *
 * Covers both backends in one suite:
 *
 *   - ``MongoDetailsStore`` is exercised against an in-process
 *     ``mongodb-memory-server`` so the contract is verified without
 *     mocks or network.
 *   - ``R2DetailsStore`` is exercised against a hand-rolled S3-API
 *     fake that responds to the exact subset of the SDK's commands
 *     the store calls. The fake stores blobs in memory keyed on the
 *     same ``${prefix}/${userId}/${gameId}.json.gz`` scheme so the
 *     production key derivation gets coverage too. Real
 *     ``@aws-sdk/client-s3`` Command objects round-trip through the
 *     fake — there's no monkey-patching of the SDK internals.
 */

const zlib = require("zlib");
const { promisify } = require("util");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");

const {
  STORE_KINDS,
  MongoDetailsStore,
  R2DetailsStore,
  buildStoreFromConfig,
} = require("../src/services/gameDetailsStore");
const { COLLECTIONS } = require("../src/config/constants");
const { GameDetailsService } = require("../src/services/gameDetails");
const { overlayListDetails } = require("../src/services/opponentListDetails");
const { gamesMatchStage } = require("../src/util/parseQuery");

const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);

const SAMPLE_BLOB = {
  buildLog: ["[0:00] Nexus", "[0:17] Pylon"],
  oppBuildLog: ["[0:00] Hatchery", "[0:30] Drone"],
  macroBreakdown: { raw: { sq: 80 }, top_3_leaks: [], stats_events: [], casualty_events: [
    { time: 110.25, owner: "opp", killer: "me", category: "workers", name: "Drone" },
    { time: 240, owner: "me", killer: null, category: "units", name: "Marine" },
    { time: 241.5, owner: "me", killer: "opp", category: "buildings", name: "Nexus" },
  ] },
  apmCurve: { window_sec: 30, has_data: true, players: [] },
};

const RECORDED_PLAYBACK = {
  v: 6, mapName: "Test map", gameLength: 600,
  bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  units: [{ owner: "me", name: "Probe", born: 0, died: null, wp: [0, 20, 20, 600, 25, 25] }],
  buildings: [], effects: [],
  creep: { width: 2, height: 2, encoding: "rle", frames: [{ t: 0, runs: [] }] },
  fidelity: { positions: "engine", paths: "observed", complete: true, attacks: "observed",
    effects: "observed", creep: "observed", sampleSeconds: 0.1786, positionError: 0.15 },
};
const TRACKER_PLAYBACK = { v: 6, mapName: "Test map", gameLength: 600, units: [],
  fidelity: { positions: "tracker", paths: "observed", complete: false } };

function playerBuildOrdersContract(getStore) {
  test("multiplayer log attribution survives metric writes but never attaches to a legacy combined log", async () => {
    const store = getStore();
    const details = new GameDetailsService(store);
    const date = new Date();
    const playerBuildOrders = [
      { pid: 1, side: "me", name: "One", race: "Protoss" },
      { pid: 2, side: "opp", name: "Two", race: "Terran" },
      { pid: 3, side: "other", name: "Three", race: "Zerg", buildLog: ["[0:47] Hatchery"] },
    ];
    const recorded = { buildLogFull: ["[0:00] Probe"], buildLogSupply: [14], playerBuildOrders };
    for (const playback of [{}, { mapPlayback: TRACKER_PLAYBACK }]) {
      await details.upsert("u1", "team", date, { ...recorded, buildLog: ["[0:15] Pylon"], oppBuildLog: ["[0:41] Barracks"] });
      await details.upsert("u1", "team", date, { apmCurve: { v: 3 } });
      const roster = await details.findMany("u1", ["team"], { fields: Object.keys(recorded), tolerateCorruptObjects: true });
      expect(roster.get("team")).toEqual(recorded);
      await details.upsert("u1", "team", date, { oppBuildLog: ["[0:41] Barracks", "[0:47] Hatchery"], ...playback });
      expect(await store.read("u1", "team")).not.toHaveProperty("playerBuildOrders");
      await details.upsert("u1", "team", date, { playerBuildOrders });
      expect(await store.read("u1", "team")).toMatchObject({ playerBuildOrders, oppBuildLog: [] });
    }
  });
}

function playbackPreservationContract(getStore) {
  test("tracker and partial resyncs preserve recorded playback while updating other analytics", async () => {
    const store = getStore();
    const date = new Date();
    await store.write("u1", "recorded", date, { mapPlayback: RECORDED_PLAYBACK, buildLog: ["old"] });
    for (const incoming of [TRACKER_PLAYBACK, { ...RECORDED_PLAYBACK, fidelity: { ...RECORDED_PLAYBACK.fidelity, complete: false } }]) {
      await store.write("u1", "recorded", date, { mapPlayback: incoming, buildLog: ["new $literal"] });
      expect(await store.read("u1", "recorded")).toMatchObject({ mapPlayback: RECORDED_PLAYBACK, buildLog: ["new $literal"] });
    }
  });

  test.each([
    ["missing attack channel", { ...RECORDED_PLAYBACK, fidelity: { ...RECORDED_PLAYBACK.fidelity, attacks: "unavailable" } }],
    ["partial capture", { ...RECORDED_PLAYBACK, fidelity: { ...RECORDED_PLAYBACK.fidelity, complete: false } }],
    ["missing creep channel", { ...RECORDED_PLAYBACK, creep: null }],
    ["empty recording", { ...RECORDED_PLAYBACK, units: [] }],
    ["missing sample provenance", { ...RECORDED_PLAYBACK, fidelity: { ...RECORDED_PLAYBACK.fidelity, sampleSeconds: undefined } }],
  ])("does not preserve %s as an authoritative recording", async (_name, invalid) => {
    const store = getStore();
    await store.write("u1", "unverified", new Date(), { mapPlayback: invalid });
    await store.write("u1", "unverified", new Date(), { mapPlayback: TRACKER_PLAYBACK });
    expect((await store.read("u1", "unverified")).mapPlayback).toEqual(TRACKER_PLAYBACK);
  });

  test("allows a new complete recorded version and known changed replay source", async () => {
    const store = getStore();
    const date = new Date();
    const upgraded = { ...RECORDED_PLAYBACK, v: 7, replaySha256: "a".repeat(64) };
    await store.write("u1", "upgraded", date, { mapPlayback: RECORDED_PLAYBACK });
    await store.write("u1", "upgraded", date, { mapPlayback: upgraded });
    expect((await store.read("u1", "upgraded")).mapPlayback).toEqual(upgraded);
    await store.write("u1", "upgraded", date, { mapPlayback: { ...TRACKER_PLAYBACK, replaySha256: "a".repeat(64) } });
    expect((await store.read("u1", "upgraded")).mapPlayback).toEqual(upgraded);
    const changedSource = { ...TRACKER_PLAYBACK, replaySha256: "b".repeat(64) };
    await store.write("u1", "upgraded", date, { mapPlayback: changedSource });
    expect((await store.read("u1", "upgraded")).mapPlayback).toEqual(changedSource);
  });

  test("does not mix different map or duration identities or owner namespaces", async () => {
    const store = getStore();
    const date = new Date();
    await store.write("u1", "same-id", date, { mapPlayback: RECORDED_PLAYBACK });
    await store.write("u2", "same-id", date, { mapPlayback: TRACKER_PLAYBACK });
    expect((await store.read("u1", "same-id")).mapPlayback).toEqual(RECORDED_PLAYBACK);
    expect((await store.read("u2", "same-id")).mapPlayback).toEqual(TRACKER_PLAYBACK);
    const otherGame = { ...TRACKER_PLAYBACK, gameLength: 700 };
    await store.write("u1", "same-id", date, { mapPlayback: otherGame });
    expect((await store.read("u1", "same-id")).mapPlayback).toEqual(otherGame);
  });

  test("concurrent complete and tracker updates retain the recording and other updates", async () => {
    const store = getStore();
    const date = new Date();
    await store.write("u1", "racing", date, { mapPlayback: TRACKER_PLAYBACK });
    await Promise.all([
      store.write("u1", "racing", date, { mapPlayback: RECORDED_PLAYBACK }),
      store.write("u1", "racing", date, { mapPlayback: TRACKER_PLAYBACK, buildLog: ["stats refresh"] }),
    ]);
    expect(await store.read("u1", "racing")).toMatchObject({ mapPlayback: RECORDED_PLAYBACK, buildLog: ["stats refresh"] });
  });
}

describe("MongoDetailsStore", () => {
  /** @type {MongoMemoryServer} */
  let mongo;
  /** @type {MongoClient} */
  let client;
  /** @type {MongoDetailsStore} */
  let store;
  /** @type {import('mongodb').Collection} */
  let collection;

  playbackPreservationContract(() => store);
  playerBuildOrdersContract(() => store);

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    client = new MongoClient(mongo.getUri());
    await client.connect();
    const db = client.db("test_gd_store");
    collection = db.collection(COLLECTIONS.GAME_DETAILS);
    store = new MongoDetailsStore({ gameDetails: collection });
  });

  afterAll(async () => {
    await client.close();
    await mongo.stop();
  });

  beforeEach(async () => {
    await collection.deleteMany({});
  });

  test("write + read round-trips the blob", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    const got = await store.read("u1", "g1");
    expect(got).toMatchObject(SAMPLE_BLOB);
    // Bookkeeping fields are trimmed off the read response so callers
    // never have to filter them out themselves.
    expect(got).not.toHaveProperty("userId");
    expect(got).not.toHaveProperty("createdAt");
    expect(got).not.toHaveProperty("_id");
  });

  test("read returns null for missing gameId", async () => {
    expect(await store.read("u1", "missing")).toBeNull();
  });

  test("readMany returns a Map keyed by gameId, only populated entries", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, { buildLog: ["a"] });
    await store.write("u1", "g2", date, { buildLog: ["b"] });
    const out = await store.readMany("u1", ["g1", "g2", "missing"]);
    expect(out.size).toBe(2);
    expect(out.get("g1").buildLog).toEqual(["a"]);
    expect(out.get("g2").buildLog).toEqual(["b"]);
    expect(out.has("missing")).toBe(false);
  });

  test("readMany short-circuits empty input without a query", async () => {
    const out = await store.readMany("u1", []);
    expect(out.size).toBe(0);
  });

  test("opt-in bulk tolerance omits a malformed Mongo detail sibling", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "valid", date, { buildLog: ["[0:17] Pylon"] });
    await collection.insertOne({
      userId: "u1",
      gameId: "corrupt",
      date,
      buildLog: "not-an-array",
    });

    const tolerant = await store.readMany("u1", ["valid", "corrupt"], {
      fields: ["buildLog"],
      strict: true,
      tolerateCorruptObjects: true,
    });
    expect(tolerant.get("valid").buildLog).toEqual(["[0:17] Pylon"]);
    expect(tolerant.has("corrupt")).toBe(false);

    const unchangedDefault = await store.readMany("u1", ["corrupt"], {
      fields: ["buildLog"],
      strict: true,
    });
    expect(unchangedDefault.get("corrupt").buildLog).toBe("not-an-array");
  });

  test("delete removes one row, leaves siblings intact", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, { buildLog: ["a"] });
    await store.write("u1", "g2", date, { buildLog: ["b"] });
    await store.delete("u1", "g1");
    expect(await store.read("u1", "g1")).toBeNull();
    expect(await store.read("u1", "g2")).not.toBeNull();
  });

  test("deleteAllForUser clears every row for that user only", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, { buildLog: ["a"] });
    await store.write("u1", "g2", date, { buildLog: ["b"] });
    await store.write("u2", "g3", date, { buildLog: ["c"] });
    await store.deleteAllForUser("u1");
    expect(await store.read("u1", "g1")).toBeNull();
    expect(await store.read("u1", "g2")).toBeNull();
    expect(await store.read("u2", "g3")).not.toBeNull();
  });
});

/**
 * In-memory S3 client compatible with the subset of @aws-sdk/client-s3
 * the R2DetailsStore uses. Distinct objects per key; supports list +
 * batch delete by prefix; throws an SDK-shaped NoSuchKey on misses.
 */
class FakeS3Client {
  constructor() {
    /** @type {Map<string, { body: Buffer, etag: string, ContentType?: string, ContentEncoding?: string, CacheControl?: string }>} */
    this.objects = new Map();
    this.deleteObjectsCalls = 0;
    this.preconditionFailures = 0;
    this.version = 0;
    this.forcedConflicts = 0;
    this.deleteErrors = [];
    this.headCalls = 0;
    this.headError = null;
    this.putCalls = 0;
    this.getErrors = new Map();
    this.getBodies = 0;
    this.notModified = 0;
  }

  async send(command) {
    const name = command.constructor.name;
    const input = command.input;
    if (name === "PutObjectCommand") {
      this.putCalls += 1;
      const previous = this.objects.get(input.Key);
      const forceConflict = this.forcedConflicts > 0;
      if (forceConflict) this.forcedConflicts -= 1;
      if (
        forceConflict
        || (input.IfNoneMatch === "*" && previous)
        || (input.IfMatch && (!previous || previous.etag !== input.IfMatch))
      ) {
        this.preconditionFailures += 1;
        const err = new Error("PreconditionFailed");
        err.name = "PreconditionFailed";
        err.$metadata = { httpStatusCode: 412 };
        throw err;
      }
      const body = await toBuffer(input.Body);
      this.version += 1;
      const etag = `"fake-etag-${this.version}"`;
      this.objects.set(input.Key, {
        body,
        etag,
        ContentType: input.ContentType,
        ContentEncoding: input.ContentEncoding,
        CacheControl: input.CacheControl,
      });
      return { ETag: etag };
    }
    if (name === "HeadObjectCommand") {
      this.headCalls += 1;
      if (this.headError) throw this.headError;
      const stored = this.objects.get(input.Key);
      if (!stored) {
        const err = new Error("NoSuchKey");
        err.name = "NoSuchKey";
        err.$metadata = { httpStatusCode: 404 };
        throw err;
      }
      if (input.IfMatch && stored.etag !== input.IfMatch) {
        this.preconditionFailures += 1;
        const err = new Error("PreconditionFailed");
        err.name = "PreconditionFailed";
        err.$metadata = { httpStatusCode: 412 };
        throw err;
      }
      return { ETag: stored.etag };
    }
    if (name === "GetObjectCommand") {
      if (this.getErrors.has(input.Key)) throw this.getErrors.get(input.Key);
      const stored = this.objects.get(input.Key);
      if (!stored) {
        const err = new Error("NoSuchKey");
        err.name = "NoSuchKey";
        err.$metadata = { httpStatusCode: 404 };
        throw err;
      }
      if (input.IfNoneMatch && input.IfNoneMatch === stored.etag) {
        this.notModified += 1;
        throw Object.assign(new Error("NotModified"), { $metadata: { httpStatusCode: 304 } });
      }
      this.getBodies += 1;
      return {
        Body: bufferToStream(stored.body),
        ContentLength: stored.body.length,
        ContentType: stored.ContentType,
        ContentEncoding: stored.ContentEncoding,
        ETag: stored.etag,
        $metadata: { httpStatusCode: 200 },
      };
    }
    if (name === "DeleteObjectCommand") {
      this.objects.delete(input.Key);
      return {};
    }
    if (name === "ListObjectsV2Command") {
      const matching = [];
      for (const key of this.objects.keys()) {
        if (key.startsWith(input.Prefix)) matching.push({ Key: key });
      }
      return {
        Contents: matching,
        IsTruncated: false,
        KeyCount: matching.length,
      };
    }
    if (name === "DeleteObjectsCommand") {
      this.deleteObjectsCalls += 1;
      for (const obj of input.Delete.Objects) {
        if (!this.deleteErrors.some((err) => err.Key === obj.Key)) {
          this.objects.delete(obj.Key);
        }
      }
      return { Errors: this.deleteErrors };
    }
    throw new Error(`FakeS3Client: unsupported command ${name}`);
  }
}

async function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (typeof input === "string") return Buffer.from(input);
  if (input && typeof input.pipe === "function") {
    return new Promise((resolve, reject) => {
      const chunks = [];
      input.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      input.on("end", () => resolve(Buffer.concat(chunks)));
      input.on("error", reject);
    });
  }
  if (input instanceof Uint8Array) return Buffer.from(input);
  throw new Error("FakeS3Client.toBuffer: unsupported body");
}

function bufferToStream(buf) {
  const { Readable } = require("stream");
  return Readable.from([buf]);
}

describe("conditional replay detail reads", () => {
  let s3, store, collection;

  beforeEach(() => {
    s3 = new FakeS3Client();
    collection = {
      findOne: jest.fn(async query => query.storedIn ? null : { _id: "metadata-row" }),
      updateOne: jest.fn(async () => ({ matchedCount: 1 })),
      deleteOne: jest.fn(),
    };
    store = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
  });

  test("avoid transferring an unchanged body and isolate each caller's data", async () => {
    await store.write("u1", "g1", new Date("2026-05-04T12:00:00Z"), SAMPLE_BLOB);
    const first = await store.readMany("u1", ["g1"], { fields: ["buildLog"], strict: true });
    first.get("g1").buildLog.push("caller change");
    const second = await store.readMany("u1", ["g1"], { fields: ["buildLog"], strict: true });
    expect(second.get("g1")).toEqual({ buildLog: SAMPLE_BLOB.buildLog });
    expect(s3.getBodies).toBe(1);
    expect(s3.notModified).toBe(1);
  });

  test("revalidate a warmed replay after another instance updates or deletes it and after provider errors", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    const other = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
    await other.write("u1", "g1", date, SAMPLE_BLOB);
    expect(await store.read("u1", "g1")).toEqual(SAMPLE_BLOB);

    await other.write("u1", "g1", date, { buildLog: ["updated replay"] });
    expect(await store.read("u1", "g1")).toEqual({ ...SAMPLE_BLOB, buildLog: ["updated replay"] });
    expect(s3.notModified).toBe(0);

    const key = store.keyFor("u1", "g1");
    s3.getErrors.set(key, Object.assign(new Error("Unavailable"), { $metadata: { httpStatusCode: 503 } }));
    await expect(store.read("u1", "g1")).rejects.toThrow("Unavailable");
    s3.getErrors.delete(key);
    await other.delete("u1", "g1");
    expect(await store.read("u1", "g1")).toBeNull();
  });

  test("a local write fences a pending conditional response for the previous revision", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await store.read("u1", "g1");

    let resume;
    let started;
    const canReturn = new Promise(resolve => { resume = resolve; });
    const checking = new Promise(resolve => { started = resolve; });
    const send = s3.send.bind(s3);
    jest.spyOn(s3, "send").mockImplementation(async command => {
      try { return await send(command); }
      catch (error) {
        if (command.constructor.name === "GetObjectCommand" && error.$metadata?.httpStatusCode === 304) {
          started();
          await canReturn;
        }
        throw error;
      }
    });

    const pending = store.read("u1", "g1");
    await checking;
    try { await store.write("u1", "g1", date, { buildLog: ["updated replay"] }); }
    finally { resume(); }
    expect(await pending).toEqual({ ...SAMPLE_BLOB, buildLog: ["updated replay"] });
  });
});

describe("R2DetailsStore", () => {
  /** @type {MongoMemoryServer} */
  let mongo;
  /** @type {MongoClient} */
  let mongoClient;
  /** @type {import('mongodb').Collection} */
  let collection;
  /** @type {FakeS3Client} */
  let s3;
  /** @type {R2DetailsStore} */
  let store;

  playbackPreservationContract(() => store);
  playerBuildOrdersContract(() => store);

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    mongoClient = new MongoClient(mongo.getUri());
    await mongoClient.connect();
    collection = mongoClient.db("test_gd_r2").collection(COLLECTIONS.GAME_DETAILS);
  });

  afterAll(async () => {
    await mongoClient.close();
    await mongo.stop();
  });

  beforeEach(async () => {
    await collection.deleteMany({});
    s3 = new FakeS3Client();
    store = new R2DetailsStore({
      client: s3,
      bucket: "test-bucket",
      prefix: "details",
      gameDetailsCollection: collection,
    });
  });

  test("keyFor encodes special characters in gameId", () => {
    // gameId contains the agent's literal ``date|opp|map|len`` — the
    // store must URL-encode it so ``|`` doesn't trip up tooling.
    const k = store.keyFor("u1", "2026-05-04T12:00:00|Opp|Goldenaura|600");
    expect(k).toBe(
      "details/u1/2026-05-04T12%3A00%3A00%7COpp%7CGoldenaura%7C600.json.gz",
    );
  });

  test("write uploads gzipped JSON + writes a slim Mongo metadata row", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    // Object lives at the deterministic key.
    expect(s3.objects.size).toBe(1);
    const [, stored] = [...s3.objects.entries()][0];
    expect(stored.ContentEncoding).toBe("gzip");
    // Verify the body is real gzip + the JSON we wrote.
    const json = (await gunzip(stored.body)).toString("utf8");
    expect(JSON.parse(json)).toEqual(SAMPLE_BLOB);
    // Mongo metadata row mirrors the (userId, gameId, date, storedIn) tuple.
    const meta = await collection.findOne({ userId: "u1", gameId: "g1" });
    expect(meta).not.toBeNull();
    expect(meta.storedIn).toBe(STORE_KINDS.R2);
    // Heavy fields are NOT echoed onto the slim metadata row — that's
    // the whole point of the offload.
    expect(meta).not.toHaveProperty("buildLog");
    expect(meta).not.toHaveProperty("macroBreakdown");
  });

  test("read pulls the blob back through the gzip path", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    const got = await store.read("u1", "g1");
    expect(got).toEqual(SAMPLE_BLOB);
  });

  test("rejects compressed expansion and oversized merged detail objects", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    const bombKey = store.keyFor("u1", "gzip-bomb");
    const bomb = await gzip(Buffer.from(JSON.stringify({
      buildLog: ["A".repeat(7 * 1024 * 1024)],
    }), "utf8"));
    s3.objects.set(bombKey, {
      body: bomb,
      etag: '"gzip-bomb"',
      ContentEncoding: "gzip",
    });

    await expect(store.read("u1", "gzip-bomb")).rejects.toMatchObject({
      code: "game_details_object_too_large",
      status: 413,
    });
    await expect(store.write("u1", "oversized", date, {
      buildLog: ["B".repeat(7 * 1024 * 1024)],
    })).rejects.toMatchObject({
      code: "game_details_object_too_large",
      status: 413,
    });
    expect(s3.objects.has(store.keyFor("u1", "oversized"))).toBe(false);
    expect(await collection.findOne({ userId: "u1", gameId: "oversized" })).toBeNull();
  });

  test("partial writes preserve fields already stored on the object", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    const replacementCurve = { window_sec: 10, has_data: true, players: ["new"] };

    await store.write("u1", "g1", date, { apmCurve: replacementCurve });

    expect(await store.read("u1", "g1")).toEqual({
      ...SAMPLE_BLOB,
      apmCurve: replacementCurve,
    });
  });

  test("R2 misses serve unmigrated Mongo details without writing or exposing metadata", async () => {
    await collection.insertOne({ userId: "u1", gameId: "legacy", date: new Date(), ...SAMPLE_BLOB });
    const details = new GameDetailsService(store);
    expect(await details.findOne("u1", "legacy")).toEqual(SAMPLE_BLOB);
    expect(await details.findOne("u1", "legacy", { fields: ["buildLog"] }))
      .toEqual({ buildLog: SAMPLE_BLOB.buildLog });
    expect(await details.findOne("other-user", "legacy")).toBeNull();
    expect(s3.putCalls).toBe(0);
    expect(await collection.findOne({ userId: "u1", gameId: "legacy" }))
      .toMatchObject(SAMPLE_BLOB);
    const batch = await details.findMany("u1", ["legacy", "missing"], {
      fields: ["macroBreakdown"], strict: true,
    });
    expect([...batch]).toEqual([["legacy", { macroBreakdown: SAMPLE_BLOB.macroBreakdown }]]);
  });

  test("R2-marked rows and metadata-only rows cannot resurrect old Mongo details", async () => {
    await collection.insertMany([
      { userId: "u1", gameId: "already-r2", storedIn: "r2", ...SAMPLE_BLOB },
      { userId: "u1", gameId: "metadata", date: new Date(), _schemaVersion: 1 },
      { userId: "u1", gameId: "null-fields", buildLog: null, macroBreakdown: null },
    ]);
    for (const gameId of ["already-r2", "metadata", "null-fields"]) {
      expect(await store.read("u1", gameId)).toBeNull();
    }
    await store.write("u1", "already-r2", new Date(), { apmCurve: { has_data: false } });
    expect(await store.read("u1", "already-r2"))
      .toEqual({ apmCurve: { has_data: false } });
  });

  test("R2 data and provider errors never fall back to stale Mongo details", async () => {
    await store.write("u1", "external", new Date(), SAMPLE_BLOB);
    await collection.insertOne({ userId: "u1", gameId: "failed", ...SAMPLE_BLOB });
    await collection.insertOne({ userId: "u1", gameId: "corrupt", ...SAMPLE_BLOB });
    s3.objects.set(store.keyFor("u1", "corrupt"), { body: Buffer.from("bad-gzip"), etag: '"corrupt"' });
    const lookup = jest.spyOn(collection, "findOne");
    try {
      expect(await store.read("u1", "external")).toEqual(SAMPLE_BLOB);
      for (const [field, name, status] of [["name", "AccessDenied", 403], ["name", "ServiceUnavailable", 503], ["name", "RequestTimeout", 504], ["name", "NoSuchBucket", 404], ["Code", "NoSuchBucket", 404]]) {
        const error = Object.assign(new Error("provider unavailable"), { [field]: name, $metadata: { httpStatusCode: status } });
        s3.getErrors.set(store.keyFor("u1", "failed"), error);
        await expect(store.read("u1", "failed")).rejects.toBe(error);
        await expect(store.write("u1", "failed", new Date(), { buildLog: [] })).rejects.toBe(error);
      }
      await expect(store.read("u1", "corrupt"))
        .rejects.toMatchObject({ code: "game_details_object_corrupt" });
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  test("first partial R2 write preserves legacy analytics and recorded playback before clearing Mongo", async () => {
    const legacy = { ...SAMPLE_BLOB, mapPlayback: RECORDED_PLAYBACK };
    await collection.insertOne({ userId: "u1", gameId: "legacy", storedIn: "mongo", ...legacy });
    await store.write("u1", "legacy", new Date(), {
      apmCurve: { has_data: false }, mapPlayback: TRACKER_PLAYBACK,
    });
    expect(await store.read("u1", "legacy"))
      .toEqual({ ...legacy, apmCurve: { has_data: false } });
    const metadata = await collection.findOne({ userId: "u1", gameId: "legacy" });
    expect(metadata.storedIn).toBe("r2");
    for (const field of Object.keys(legacy)) expect(metadata).not.toHaveProperty(field);
    expect(s3.putCalls).toBe(1);
  });

  test("failed first R2 write leaves every legacy field available in Mongo", async () => {
    await collection.insertOne({ userId: "u1", gameId: "legacy", ...SAMPLE_BLOB });
    s3.forcedConflicts = 10;
    await expect(store.write("u1", "legacy", new Date(), { apmCurve: { has_data: false } }))
      .rejects.toMatchObject({ name: "PreconditionFailed" });
    expect(await store.read("u1", "legacy")).toEqual(SAMPLE_BLOB);
    expect(await collection.findOne({ userId: "u1", gameId: "legacy" }))
      .toMatchObject(SAMPLE_BLOB);
    expect(s3.objects.size).toBe(0);
  });

  test("concurrent first partial writes keep legacy and both updated fields", async () => {
    await collection.insertOne({ userId: "u1", gameId: "legacy", ...SAMPLE_BLOB });
    const otherStore = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
    await Promise.all([
      store.write("u1", "legacy", new Date(), { apmCurve: { has_data: false } }),
      otherStore.write("u1", "legacy", new Date(), { buildLog: ["[0:00] Hatchery"] }),
    ]);
    expect(await store.read("u1", "legacy")).toEqual({
      ...SAMPLE_BLOB, apmCurve: { has_data: false }, buildLog: ["[0:00] Hatchery"],
    });
  });

  test("legacy fallback projects requested fields and preserves existing size limits", async () => {
    const oversized = { ...SAMPLE_BLOB, mapPlayback: { data: "X".repeat(7 * 1024 * 1024) } };
    await collection.insertOne({ userId: "u1", gameId: "oversized-legacy", ...oversized });
    const details = new GameDetailsService(store);
    expect(await details.findOne("u1", "oversized-legacy", { fields: ["buildLog"] }))
      .toEqual({ buildLog: SAMPLE_BLOB.buildLog });
    await expect(details.findOne("u1", "oversized-legacy"))
      .rejects.toMatchObject({ code: "game_details_object_too_large", status: 413 });
    await expect(store.write("u1", "oversized-legacy", new Date(), { apmCurve: { has_data: false } }))
      .rejects.toMatchObject({ code: "game_details_object_too_large", status: 413 });
    expect(s3.putCalls).toBe(0);
    expect(await collection.findOne({ userId: "u1", gameId: "oversized-legacy" }))
      .toMatchObject(oversized);
  });

  test("legacy fallback stays within shared admission and honors cancellation", async () => {
    const details = new GameDetailsService(store);
    let active = 0;
    let maximum = 0;
    const lookup = jest.spyOn(collection, "findOne").mockImplementation(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return { buildLog: SAMPLE_BLOB.buildLog };
    });
    try {
      await Promise.all([1, 2, 3, 4].map((id) => details.findOne("u1", `legacy-${id}`)));
      expect(maximum).toBe(2);
      const controller = new AbortController();
      lookup.mockImplementationOnce(async (_filter, opts) => {
        expect(opts.signal).toBe(controller.signal);
        controller.abort();
        return SAMPLE_BLOB;
      });
      await expect(details.findOne("u1", "cancelled", { signal: controller.signal }))
        .rejects.toMatchObject({ name: "AbortError" });
      expect(details.bulkReadCapacitySnapshot()).toMatchObject({ active: 0, queued: 0 });
    } finally {
      lookup.mockRestore();
    }
  });

  test("unchanged writes validate the ETag without rewriting the R2 object", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    const storedBefore = s3.objects.get(store.keyFor("u1", "g1"));

    await store.write("u1", "g1", date, SAMPLE_BLOB);

    expect(s3.putCalls).toBe(1);
    // The unchanged-object check plus a summary metadata fence per write.
    expect(s3.headCalls).toBe(3);
    expect(s3.objects.get(store.keyFor("u1", "g1"))).toBe(storedBefore);
    expect(await store.read("u1", "g1")).toEqual(SAMPLE_BLOB);
  });

  test("compact Trends facts survive out-of-order R2 metadata writes and a newer partial recompute", async () => {
    const date = new Date();
    let release;
    let arrived;
    const paused = new Promise((resolve) => { arrived = resolve; });
    const barrier = new Promise((resolve) => { release = resolve; });
    const writeMetadata = store._writeMetadata.bind(store);
    const spy = jest.spyOn(store, "_writeMetadata").mockImplementation(async (...args) => {
      arrived();
      await barrier;
      return writeMetadata(...args);
    });
    const older = store.write("u1", "ordered", date, {
      buildLog: ["[2:30] Stalker"],
      macroBreakdown: { stats_events: [{ time: 300, food_workers: 40 }], opp_stats_events: [{ time: 300, food_workers: 30 }] },
    });
    await paused;
    const concurrent = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
    await concurrent.write("u1", "ordered", date, { buildLog: ["[2:45] Stalker"] });
    release();
    await older;
    spy.mockRestore();
    const summary = (await collection.findOne({ userId: "u1", gameId: "ordered" })).trendsExplorerDetail;
    expect(summary.build.milestones).toContainEqual({ id: "first:Stalker", sec: 165 });
    expect(summary.leads.snapshots[0].workers).toEqual([40, 30]);
    expect((await store.read("u1", "ordered")).buildLog).toEqual(["[2:45] Stalker"]);
  });

  test.each([
    [["[0:00] Hatchery"], [], false],
    [[], ["[0:00] Hatchery"], true],
  ])("opponent metadata survives delayed R2 acknowledgement and later partial writes: %j -> %j", async (olderLog, newerLog, available) => {
    const date = new Date();
    let release, entered;
    const gate = new Promise((resolve) => { release = resolve; });
    const arrived = new Promise((resolve) => { entered = resolve; });
    const writeMetadata = store._writeMetadata.bind(store);
    const pause = jest.spyOn(store, "_writeMetadata").mockImplementation(async (...args) => {
      entered(); await gate; return writeMetadata(...args);
    });
    const older = store.write("u1", "opponent-ordered", date, { oppBuildLog: olderLog });
    await arrived;
    const concurrent = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
    try {
      await concurrent.write("u1", "opponent-ordered", date, { oppBuildLog: newerLog });
      await concurrent.write("u1", "opponent-ordered", date, { apmCurve: { has_data: false } });
    } finally { release(); await older; pause.mockRestore(); }
    const metadata = await collection.findOne({ userId: "u1", gameId: "opponent-ordered" });
    expect(metadata.opponentListDetail).toEqual({ v: 1, opponentBuildOrder: { v: 1, available } });
    expect(metadata.storedIn).toBe("r2");
    expect((await store.read("u1", "opponent-ordered")).oppBuildLog).toEqual(newerLog);
    expect(await store.read("u1", "opponent-ordered")).not.toHaveProperty("opponentListDetail");
  });

  test("a stale R2 summary CAS cannot overwrite opponent facts published after its successful HEAD", async () => {
    const date = new Date();
    await store.write("u1", "opponent-cas", date, { oppBuildLog: [] });
    let release, entered, paused = false;
    const gate = new Promise((resolve) => { release = resolve; });
    const arrived = new Promise((resolve) => { entered = resolve; });
    const updateOne = collection.updateOne.bind(collection);
    const pause = jest.spyOn(collection, "updateOne").mockImplementation(async (filter, update, options) => {
      if (!paused && update.$set?.opponentListDetail?.opponentBuildOrder?.available === true) {
        paused = true; entered(); await gate;
      }
      return updateOne(filter, update, options);
    });
    const older = store.write("u1", "opponent-cas", date, { oppBuildLog: ["[0:00] Hatchery"] });
    await arrived;
    const concurrent = new R2DetailsStore({ client: s3, bucket: "test-bucket", prefix: "details", gameDetailsCollection: collection });
    try { await concurrent.write("u1", "opponent-cas", date, { oppBuildLog: [] }); }
    finally { release(); await older; pause.mockRestore(); }
    expect((await collection.findOne({ userId: "u1", gameId: "opponent-cas" })).opponentListDetail)
      .toEqual({ v: 1, opponentBuildOrder: { v: 1, available: false } });
    expect((await store.read("u1", "opponent-cas")).oppBuildLog).toEqual([]);
  });

  test("R2 metadata is explicitly last known indexing when a later PUT succeeds but metadata fails", async () => {
    const date = new Date();
    await store.write("u1", "opponent-unknown", date, { oppBuildLog: ["[0:00] Hatchery"] });
    const fail = jest.spyOn(collection, "updateOne").mockRejectedValueOnce(new Error("metadata unavailable"));
    await expect(store.write("u1", "opponent-unknown", date, { oppBuildLog: [] })).rejects.toThrow("metadata unavailable");
    fail.mockRestore();
    expect((await store.read("u1", "opponent-unknown")).oppBuildLog).toEqual([]);
    expect((await collection.findOne({ userId: "u1", gameId: "opponent-unknown" })).opponentListDetail)
      .toEqual({ v: 1, opponentBuildOrder: { v: 1, available: true } });
  });

  test.each([
    [[], ["[0:00] Hatchery"], false],
    [["[0:00] Hatchery"], [], true],
  ])("first Mongo-to-R2 cutover metadata failure cannot claim current availability: %j -> %j", async (oldLog, newLog, oldAvailable) => {
    const date = new Date();
    const gameId = "first-cutover";
    const mongoStore = new MongoDetailsStore({ gameDetails: collection });
    await mongoStore.write("u1", gameId, date, { oppBuildLog: oldLog });
    const fail = jest.spyOn(collection, "updateOne").mockRejectedValueOnce(new Error("metadata unavailable"));
    try { await expect(store.write("u1", gameId, date, { oppBuildLog: newLog })).rejects.toThrow("metadata unavailable"); }
    finally { fail.mockRestore(); }
    const metadata = await collection.findOne({ userId: "u1", gameId });
    expect(metadata.storedIn).toBeUndefined();
    expect(metadata.opponentListDetail.opponentBuildOrder).toEqual({ v: 1, available: oldAvailable });
    expect((await store.read("u1", gameId)).oppBuildLog).toEqual(newLog);
    const active = new GameDetailsService(store);
    const games = mongoClient.db("test_gd_r2").collection(COLLECTIONS.GAMES);
    await games.deleteMany({});
    await games.insertOne({ userId: "u1", gameId, date, opponent: { pulseId: "one" } });
    const rows = [{ pulseId: "one" }];
    const reads = jest.spyOn(s3, "send");
    try {
      await overlayListDetails(games, "u1", gamesMatchStage("u1", {}), rows, active.store.kind === "mongo");
      expect(rows[0].opponentBuildOrderAvailability).toBe("unknown");
      expect(rows[0].latestOppBuildOrder).toEqual(oldAvailable ? { gameId, date: date.toISOString() } : null);
      expect(reads).not.toHaveBeenCalled();
    } finally { reads.mockRestore(); await games.deleteMany({}); }
  });

  test("historical R2 backfill projects the real source arrays and leaves the heavy object untouched", async () => {
    const blob = { ...SAMPLE_BLOB, macroBreakdown: {
      stats_events: [{ time: 300, food_workers: 40, army_value: 3000 }],
      opp_stats_events: [{ time: 300, food_workers: 50, army_value: 2000 }],
      bases: [], player_stats: { me: { mmr: 4500 }, opponent: { mmr: 4400 } },
      unit_timeline: [{ doNotReturn: true }],
    } };
    await store.write("u1", "old-r2", new Date(), blob);
    await collection.updateOne({ gameId: "old-r2" }, { $unset: { trendsExplorerDetail: "", trendsExplorerRevision: "" } });
    const originalObject = s3.objects.get(store.keyFor("u1", "old-r2"));
    const details = new GameDetailsService(store);
    const { TrendsExplorerBackfill } = require("../src/services/trendsExplorerBackfill");
    const backfill = new TrendsExplorerBackfill({ db: { gameDetails: collection }, gameDetails: details });
    expect(await backfill.runBatch()).toMatchObject({ updated: 1, failed: 0 });
    const saved = await collection.findOne({ gameId: "old-r2" });
    expect(saved.trendsExplorerDetail.ratings).toEqual({ myMmr: 4500, opponentMmr: 4400 });
    expect(saved.trendsExplorerDetail.leads.snapshots[0].workers).toEqual([40, 50]);
    expect(s3.objects.get(store.keyFor("u1", "old-r2"))).toBe(originalObject);
    expect(await details.findOne("u1", "old-r2", { fields: ["macroBreakdown.stats_events"] })).toEqual({
      macroBreakdown: { stats_events: blob.macroBreakdown.stats_events },
    });
    await backfill.stop();
  });

  test("failed unchanged-object validation never stamps successful metadata", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await collection.deleteOne({ userId: "u1", gameId: "g1" });
    s3.headError = new Error("R2 temporarily unavailable");

    await expect(
      store.write("u1", "g1", date, SAMPLE_BLOB),
    ).rejects.toThrow("R2 temporarily unavailable");

    expect(s3.putCalls).toBe(1);
    expect(await collection.findOne({ userId: "u1", gameId: "g1" })).toBeNull();
  });

  test("concurrent writes from separate instances retry without losing fields", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    const secondInstance = new R2DetailsStore({
      client: s3,
      bucket: "test-bucket",
      prefix: "details",
      gameDetailsCollection: collection,
    });

    await Promise.all([
      store.write("u1", "g1", date, { buildLog: ["first"] }),
      secondInstance.write("u1", "g1", date, {
        apmCurve: { has_data: true },
      }),
    ]);

    expect(await store.read("u1", "g1")).toEqual({
      buildLog: ["first"],
      apmCurve: { has_data: true },
    });
    expect(s3.preconditionFailures).toBeGreaterThan(0);
  });

  test("R2 retries a stale tracker merge against the newly committed engine recording", async () => {
    const date = new Date();
    await store.write("u1", "race-upgrade", date, { mapPlayback: TRACKER_PLAYBACK });
    const send = s3.send.bind(s3);
    let insertedUpgrade = false;
    s3.send = async command => {
      if (command.constructor.name === "PutObjectCommand" && !insertedUpgrade) {
        insertedUpgrade = true;
        // Another instance commits after this writer's GET but before PUT.
        await send(new (require("@aws-sdk/client-s3").PutObjectCommand)({
          Bucket: "test-bucket", Key: store.keyFor("u1", "race-upgrade"),
          Body: await gzip(Buffer.from(JSON.stringify({ mapPlayback: RECORDED_PLAYBACK }))),
        }));
      }
      return send(command);
    };
    await store.write("u1", "race-upgrade", date, { mapPlayback: TRACKER_PLAYBACK, apmCurve: { updated: true } });
    expect(s3.preconditionFailures).toBe(1);
    expect(await store.read("u1", "race-upgrade")).toMatchObject({ mapPlayback: RECORDED_PLAYBACK, apmCurve: { updated: true } });
  });

  test("write removes legacy heavy fields from the Mongo metadata row", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await collection.updateOne(
      { userId: "u1", gameId: "g1" },
      { $set: { buildLog: ["legacy duplicate"], mapPlayback: { ticks: [] } } },
    );

    await store.write("u1", "g1", date, { apmCurve: { has_data: false } });

    const meta = await collection.findOne({ userId: "u1", gameId: "g1" });
    expect(meta).not.toHaveProperty("buildLog");
    expect(meta).not.toHaveProperty("mapPlayback");
  });

  test("exhausted conditional conflicts never stamp Mongo metadata", async () => {
    s3.forcedConflicts = 10;
    await expect(
      store.write("u1", "conflicted", new Date(), { buildLog: ["x"] }),
    ).rejects.toMatchObject({ name: "PreconditionFailed" });
    expect(
      await collection.findOne({ userId: "u1", gameId: "conflicted" }),
    ).toBeNull();
  });

  test("read returns null on NoSuchKey instead of throwing", async () => {
    expect(await store.read("u1", "missing")).toBeNull();
  });

  test("readMany fans out parallel GETs and skips missing keys", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, { buildLog: ["a"] });
    await store.write("u1", "g3", date, { buildLog: ["c"] });
    const out = await store.readMany("u1", ["g1", "g2", "g3"]);
    expect(out.size).toBe(2);
    expect(out.get("g1").buildLog).toEqual(["a"]);
    expect(out.get("g3").buildLog).toEqual(["c"]);
  });

  test("opt-in strict bulk read omits only corrupt objects and keeps valid siblings", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "valid", date, { buildLog: ["[0:17] Pylon"] });
    const corruptGzipKey = store.keyFor("u1", "corrupt-gzip");
    s3.objects.set(corruptGzipKey, {
      body: Buffer.from("not-gzip"),
      etag: '"corrupt-etag"',
      ContentEncoding: "gzip",
    });
    const corruptJsonKey = store.keyFor("u1", "corrupt-json");
    s3.objects.set(corruptJsonKey, {
      body: await gzip(Buffer.from("{not-json", "utf8")),
      etag: '"corrupt-json-etag"',
      ContentEncoding: "gzip",
    });

    const tolerant = await store.readMany(
      "u1",
      ["valid", "corrupt-gzip", "corrupt-json"],
      {
        fields: ["buildLog"],
        strict: true,
        tolerateCorruptObjects: true,
      },
    );
    expect(tolerant.get("valid").buildLog).toEqual(["[0:17] Pylon"]);
    expect(tolerant.has("corrupt-gzip")).toBe(false);
    expect(tolerant.has("corrupt-json")).toBe(false);

    await expect(store.readMany("u1", ["corrupt-gzip"], {
      fields: ["buildLog"],
      strict: true,
    })).rejects.toMatchObject({ code: "game_details_object_corrupt" });
  });

  test("corruption tolerance never swallows transient object-store failures", async () => {
    const transient = new Error("R2 unavailable");
    transient.name = "ServiceUnavailable";
    transient.$metadata = { httpStatusCode: 503 };
    s3.getErrors.set(store.keyFor("u1", "transient"), transient);

    await expect(store.readMany("u1", ["transient"], {
      strict: true,
      tolerateCorruptObjects: true,
    })).rejects.toBe(transient);
  });

  test("single replay reads distinguish missing objects from storage failures", async () => {
    const details = new GameDetailsService(store);
    await store.write("u1", "valid", new Date(), SAMPLE_BLOB);
    expect(await details.findOne("u1", "valid", { fields: ["buildLog"] }))
      .toEqual({ buildLog: SAMPLE_BLOB.buildLog });
    expect(await details.findOne("u1", "missing")).toBeNull();
    expect(await details.findOne("other-user", "valid")).toBeNull();

    for (const [name, status] of [["AccessDenied", 403], ["ServiceUnavailable", 503], ["RequestTimeout", 504]]) {
      const error = Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
      s3.getErrors.set(store.keyFor("u1", "failed"), error);
      await expect(details.findOne("u1", "failed", { fields: ["macroBreakdown"] }))
        .rejects.toBe(error);
    }
    s3.objects.set(store.keyFor("u1", "corrupt"), { body: Buffer.from("not-gzip"), etag: '"corrupt"' });
    await expect(details.findOne("u1", "corrupt"))
      .rejects.toMatchObject({ code: "game_details_object_corrupt" });
    expect(details.bulkReadCapacitySnapshot()).toMatchObject({ active: 0, queued: 0 });
  });

  test("concurrent bulk readers share the global two-object memory ceiling", async () => {
    let active = 0;
    let maxActive = 0;
    store.read = jest.fn(async (_userId, gameId) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return { buildLog: [gameId] };
    });

    await Promise.all([
      store.readMany("u1", Array.from({ length: 12 }, (_, i) => `a-${i}`), {
        concurrency: 8,
      }),
      store.readMany("u2", Array.from({ length: 12 }, (_, i) => `b-${i}`), {
        concurrency: 8,
      }),
    ]);

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(store.read).toHaveBeenCalledTimes(24);
  });

  test("bounds queued object reads while the two active slots are stalled", async () => {
    const activeReleases = await Promise.all(
      Array.from({ length: 2 }, () => store._acquireBulkReadSlot()),
    );
    const waitingControllers = Array.from({ length: 32 }, () => new AbortController());
    const waiters = waitingControllers.map((controller) =>
      store._acquireBulkReadSlot(controller.signal).catch((err) => err),
    );
    expect(store._bulkReadWaiters).toHaveLength(32);
    await expect(store._acquireBulkReadSlot()).rejects.toMatchObject({
      code: "game_details_busy",
      status: 503,
      retryAfterMs: 1000,
    });

    for (const controller of waitingControllers) controller.abort();
    for (const release of activeReleases) release();
    await Promise.all(waiters);
    expect(store._bulkReadWaiters).toHaveLength(0);
    expect(store._bulkReadActive).toBe(0);
  });

  test("R2 writes share the decoded-object lane with reads", async () => {
    const held = await Promise.all([
      store._acquireBulkReadSlot(),
      store._acquireBulkReadSlot(),
    ]);
    let completed = false;
    const pendingWrite = store.write(
      "u-write",
      "g-write",
      new Date("2026-05-04T12:00:00Z"),
      SAMPLE_BLOB,
    ).then(() => { completed = true; });

    await new Promise((resolve) => setImmediate(resolve));
    expect(completed).toBe(false);
    expect(store._bulkReadWaiters).toHaveLength(1);

    held[0]();
    await pendingWrite;
    expect(store._bulkReadActive).toBe(1);
    held[1]();
    expect(store._bulkReadActive).toBe(0);
  });

  test("delete removes the object + its Mongo metadata row", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await store.delete("u1", "g1");
    expect(s3.objects.size).toBe(0);
    expect(await collection.findOne({ userId: "u1", gameId: "g1" })).toBeNull();
  });

  test("deleteAllForUser deletes only that user's prefix", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await store.write("u1", "g2", date, SAMPLE_BLOB);
    await store.write("u2", "g3", date, SAMPLE_BLOB);
    await store.deleteAllForUser("u1");
    expect(s3.objects.size).toBe(1);
    expect([...s3.objects.keys()][0]).toMatch(/^details\/u2\//);
    expect(await collection.countDocuments({ userId: "u1" })).toBe(0);
    expect(await collection.countDocuments({ userId: "u2" })).toBe(1);
  });

  test("bulk-delete errors preserve Mongo metadata so cleanup stays retryable", async () => {
    const date = new Date("2026-05-04T12:00:00Z");
    await store.write("u1", "g1", date, SAMPLE_BLOB);
    await store.write("u1", "g2", date, SAMPLE_BLOB);
    const failedKey = store.keyFor("u1", "g2");
    s3.deleteErrors = [{ Key: failedKey, Code: "AccessDenied" }];

    await expect(store.deleteAllForUser("u1")).rejects.toMatchObject({
      code: "game_details_object_delete_failed",
      objects: [{ Key: failedKey, Code: "AccessDenied" }],
    });

    expect(s3.objects.has(failedKey)).toBe(true);
    expect(await collection.countDocuments({ userId: "u1" })).toBe(2);

    // Once the object-store failure clears, the retained metadata lets a
    // retry finish the remaining prefix and only then remove the index rows.
    s3.deleteErrors = [];
    await store.deleteAllForUser("u1");
    expect(s3.objects.size).toBe(0);
    expect(await collection.countDocuments({ userId: "u1" })).toBe(0);
  });
});

describe("buildStoreFromConfig", () => {
  test("defaults to MongoDetailsStore when gameDetailsStore is unset", () => {
    const fakeDb = { gameDetails: {} };
    const store = buildStoreFromConfig({ db: fakeDb, config: {} });
    expect(store.kind).toBe(STORE_KINDS.MONGO);
  });

  test("rejects gameDetailsStore=r2 without R2 credentials", () => {
    const fakeDb = { gameDetails: {} };
    expect(() =>
      buildStoreFromConfig({
        db: fakeDb,
        config: { gameDetailsStore: STORE_KINDS.R2, r2: null },
      }),
    ).toThrow(/R2_/);
  });
});
