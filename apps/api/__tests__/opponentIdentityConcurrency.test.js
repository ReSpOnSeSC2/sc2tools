"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService } = require("../src/services/opponentIdentityMatcher");
const { PlayerIdentitiesService } = require("../src/services/playerIdentities");
const { candidateLinkKeys } = require("../src/services/opponentCandidateLinks");
const { targetNameHistory, annotateCandidates } = require("../src/services/opponentIdentityNames");
const { regionalPair } = require("../src/services/opponentRegionalPair");

jest.mock("../src/services/opponentIdentityNames", () => {
  const names = jest.requireActual("../src/services/opponentIdentityNames");
  return { ...names, targetNameHistory: jest.fn(names.targetNameHistory), annotateCandidates: jest.fn(names.annotateCandidates) };
});
jest.mock("../src/services/opponentRegionalPair", () => ({
  regionalPair: jest.fn(jest.requireActual("../src/services/opponentRegionalPair").regionalPair),
}));

const OWNER = "private-owner", TARGET = "1-S2-1-81001", A = "1-S2-1-81002", B = "2-S2-1-81003";
/** @type {MongoMemoryServer} */ let mongo;
/** @type {import("../src/db/connect").DbContext} */ let db;

/** @param {string} pulseId */
function game(pulseId) {
  return {
    userId: pulseId === TARGET ? OWNER : "private-uploader", gameId: "private-game-" + pulseId,
    date: new Date(), matchFormat: "1v1", playerCount: 2, myRace: "Terran",
    opponent: { pulseId, race: "Protoss", displayName: pulseId === TARGET ? "FormerName" : pulseId === A ? "ExampleName" : "examplename",
      playSignature: { version: 3, windowSec: 600,
        controlGroups: { activeSeconds: 600, events: 210,
          slots: [{ slot: 2, set: 9, add: 1, recall: 200, firstUseSec: 5, recallIntervals: [60, 50, 30, 25, 20, 14] }] },
        actions: { activeSeconds: 600, events: 1420, cameraMoves: 400, commands: 600, selectionChanges: 210,
          repeatCommands: 110, queuedCommands: 20, actionIntervals: [200, 150, 120, 110, 100, 129],
          cameraIntervals: [80, 75, 70, 30, 50, 94], pace: { apm: 176, source: "sc2", spm: 21 } },
      } },
  };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "identity_concurrency_test", awaitBackgroundIndexes: true });
});
afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([db.games, db.opponents, db.pulseAccounts, db.playerIdentities, db.pulseCharacterLinks]
    .map(collection => collection.deleteMany({})));
  await db.opponents.insertOne({ userId: OWNER, pulseId: TARGET, displayNameSample: "lIlIllIl",
    race: "Zerg", gameCount: 1 });
  await db.games.insertMany([TARGET, A, B].map(game));
});
afterEach(() => { jest.restoreAllMocks(); });

// A serial implementation cannot enter both branches. The timeout is
// only a deadlock guard, never a measurement of how fast MongoDB runs.
function rendezvous() {
  let arrivals = 0;
  let release = () => {};
  /** @type {Promise<void>} */
  const both = new Promise(resolve => { release = resolve; });
  return async () => {
    if (++arrivals === 2) release();
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("independent query did not start")), 3000);
    });
    try { await Promise.race([both, deadline]); }
    finally { clearTimeout(timer); }
  };
}

test("gameplay overlaps target history and both final checks overlap without changing the ranked answer", async () => {
  const directory = new PlayerIdentitiesService(db);
  const info = jest.fn();
  const matcher = new OpponentIdentityMatcherService(db, { playerIdentities: directory, logger: { info },
    now: () => new Date(0) });
  const baseline = await matcher.findCandidates(OWNER, TARGET);
  expect(baseline).toMatchObject({ status: "ready", target: { raceCode: "P",
    otherNames: [expect.objectContaining({ name: "FormerName" })] }, assessment: { status: "ambiguous" } });
  info.mockClear();
  const started = rendezvous(), finishing = rendezvous();
  const names = jest.requireActual("../src/services/opponentIdentityNames");
  const pairs = jest.requireActual("../src/services/opponentRegionalPair");
  jest.mocked(targetNameHistory).mockImplementationOnce(async (...args) => {
    await started();
    return names.targetNameHistory(...args);
  });
  const search = matcher._communitySearch.bind(matcher);
  jest.spyOn(matcher, "_communitySearch").mockImplementationOnce(async (...args) => {
    await started();
    const result = await search(...args);
    if (result && "timings" in result) Object.assign(result.timings, { debug: OWNER, profile: TARGET });
    return result;
  });
  jest.mocked(annotateCandidates).mockImplementationOnce(async (...args) => {
    await finishing();
    return names.annotateCandidates(...args);
  });
  jest.mocked(regionalPair).mockImplementationOnce(async (...args) => {
    await finishing();
    return pairs.regionalPair(...args);
  });
  const expanded = jest.spyOn(directory, "expandedKeys");
  const result = await matcher.findCandidates(OWNER, TARGET);
  expect(result).toEqual(baseline);
  expect(expanded.mock.calls.map(([rows]) => rows.map(row => row.pulseId).sort())).toEqual([[TARGET], [A, B]]);
  expect(info).toHaveBeenCalledTimes(1);
  const ms = expect.any(Number);
  expect(info).toHaveBeenCalledWith({ eligibilityMs: ms, ownerGamesMs: ms, nameHistoryMs: ms,
    directoryMs: ms, scoringMs: ms, annotationsMs: ms, totalMs: ms,
    community: { targetMs: ms, indexMs: ms, screenMs: ms, sampleMs: ms, verifyMs: ms,
      compiled: 0, decoded: 0, reused: 1 } }, "opponent_fingerprint_timing");
  expect(JSON.stringify(result)).not.toMatch(/timings|ownerGamesMs|screenMs|lookup|private-/);
});

test("no speculative history, comparison or timing for unowned, revealed or already approved targets", async () => {
  const info = jest.fn(), directory = new PlayerIdentitiesService(db);
  const matcher = new OpponentIdentityMatcherService(db, { playerIdentities: directory, logger: { info } });
  const games = jest.spyOn(matcher, "_targetGames"), search = jest.spyOn(matcher, "_communitySearch");
  await expect(matcher.findCandidates("unrelated", TARGET)).resolves.toBeNull();
  await db.opponents.updateOne({}, { $set: { revealedName: "Verified" } });
  await expect(matcher.findCandidates(OWNER, TARGET)).resolves.toMatchObject({ status: "not_eligible" });
  await db.opponents.updateOne({}, { $unset: { revealedName: "" }, $set: { displayNameSample: "Readable" } });
  await db.playerIdentities.insertOne({ active: true, sourceKeys: ["toon:" + TARGET], targetKeys: ["toon:" + A],
    groupKey: "identity:toon:" + A, target: { toonHandle: A, displayName: "Known" } });
  await expect(matcher.findCandidates(OWNER, TARGET, { aliases: true })).resolves.toMatchObject({ status: "not_eligible" });
  for (const task of [targetNameHistory, games, search, info]) expect(task).not.toHaveBeenCalled();
});

test("a failed approval lookup retains exact-key conflicts and each request checks both caches again", async () => {
  const directory = new PlayerIdentitiesService(db);
  const docs = [{ pulseId: A, pulseCharacterId: "21" }, { pulseId: B, pulseCharacterId: "22" }];
  await db.pulseAccounts.insertOne({ toonHandle: A, pulseCharacterId: "99" });
  await db.pulseCharacterLinks.insertMany(docs.map(doc => ({
    toonHandle: doc.pulseId, pulseCharacterId: doc.pulseCharacterId, accountId: "12",
  })));
  const expanded = jest.spyOn(directory, "expandedKeys");
  jest.spyOn(db.playerIdentities, "find").mockImplementationOnce(() => { throw new Error("unavailable"); });
  expect(await candidateLinkKeys(directory, docs, new Map())).toEqual(new Map([[A, "pulse:" + A], [B, "acct:12"]]));
  expect(expanded).toHaveBeenCalledTimes(1);
  await db.pulseAccounts.deleteMany({});
  expect(await candidateLinkKeys(directory, docs, new Map())).toEqual(new Map([[A, "acct:12"], [B, "acct:12"]]));
  expect(expanded).toHaveBeenCalledTimes(2);
});
