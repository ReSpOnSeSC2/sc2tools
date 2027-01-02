// @ts-nocheck
"use strict";

const { createHash } = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService } = require("../src/services/opponentIdentityMatcher");
const { PlayerIdentitiesService } = require("../src/services/playerIdentities");
const { fromGames } = require("../src/services/communityFingerprints");
const { screenDistance, screenVector } = require("../src/services/opponentFingerprintScreen");
const { sanitizePlaySignature } = require("../src/validation/playSignature");

const OWNER = "private-owner";
const TARGET = "1-S2-1-921001";
const CANDIDATE = "1-S2-1-921002";
const OTHER = "2-S2-1-921003";
const NAME = "ExampleOpponent";
const BARCODE = "lIlIllIl";
let server;
let db;
let matcher;

// Constructed replay summaries for integration testing. Gameplay terms can
// appear in aggregate evidence. Private markers must stay off the wire.
function signature() {
  return {
    version: 3, windowSec: 600,
    controlGroups: {
      activeSeconds: 600, events: 210, recallIntervals: [60, 50, 30, 25, 20, 14],
      slots: [{ slot: 2, set: 9, add: 1, recall: 200, doubleTap: 20, firstUseSec: 5,
        stealSet: 1, stealAdd: 0, clear: 0, recallIntervals: [60, 50, 30, 25, 20, 14] }],
      commandFollowup: [{ slot: 2, commands: 70, rapidRepeat: 2, queued: 8,
        abilities: [{ name: "TrainProbe", count: 60 }] }],
      membershipCoverage: { assignments: 10, decodedAssignments: 10, selectionErrors: 0 },
      unitAssignments: [{ slot: 2, assignments: 10, unitTypes: [{ name: "Nexus", count: 10 }],
        firstAssignment: { atSec: 5, action: "set", units: [{ name: "Nexus", count: 1 }] } }],
      openingSequence: [{ slot: 2, action: "set", atSec: 5, units: [{ name: "Nexus", count: 1 }] }],
    },
    actions: {
      activeSeconds: 600, events: 1420, cameraMoves: 400, commands: 600,
      selectionChanges: 210, repeatCommands: 110, queuedCommands: 20,
      actionIntervals: [200, 150, 120, 110, 100, 129], cameraIntervals: [80, 75, 70, 30, 50, 94],
      pace: { apm: 176, source: "sc2", spm: 21 },
      targetCommands: { none: 100, point: 300, unit: 90, data: 0 },
      targeting: { point: 360, unit: 100, updates: 70, intervals: [110, 100, 90, 80, 40, 39],
        burstDistances: [50, 50, 40, 30, 20, 20] },
      abilityUsage: [{ name: "TrainProbe", count: 60 }],
    },
    build: { milestones: [{ name: "Pylon", atSec: 55 }] },
  };
}

function game(pulseId, i, userId = `private-contributor-${i}`) {
  const gameId = `private-replay-${pulseId}-${userId}-${i}`;
  return {
    userId, gameId, date: new Date(Date.UTC(2026, 5, 1, 0, i)),
    replayFile: { sha256: createHash("sha256").update(gameId).digest("hex") },
    playerCount: 2, matchFormat: "1v1", durationSec: 600, myRace: "Zerg", map: "private-map",
    notes: "private-game-note", replayUrl: "private-link", myMmr: 5678,
    opponent: { pulseId, race: "Protoss", displayName: pulseId === TARGET ? BARCODE : NAME,
      pulseCharacterId: pulseId.split("-").at(-1), mmr: 5432, notes: "private-opponent-note",
      playSignature: signature() },
  };
}

function contributions(id = CANDIDATE, count = 5) {
  return Array.from({ length: count }, (_, i) => game(id, i));
}

function moveControlGroup(row, slot) {
  const controls = row.opponent.playSignature.controlGroups;
  controls.slots[0].slot = slot;
  controls.unitAssignments[0].slot = slot;
  controls.commandFollowup[0].slot = slot;
  controls.openingSequence[0].slot = slot;
}

// A database game can contain the uploader's own replay signature. The
// opposite player is deliberately a different race and cannot supply it.
function uploader(id, i) {
  const row = game("1-S2-1-921099", i);
  row.myToonHandle = id;
  row.myDisplayName = id === TARGET ? BARCODE : "ObservedUploader";
  row.myRace = "Protoss";
  row.myPlaySignature = signature();
  row.opponent.race = "Terran";
  row.opponent.displayName = "DifferentPlayer";
  return row;
}

function expectNoPrivateRecords(result, rows) {
  const wire = JSON.stringify(result);
  expect(wire).not.toMatch(/private-|DifferentPlayer|":(5432|5678)(?:,|})/);
  expect(wire).not.toMatch(/"(?:playSignature|myPlaySignature|openingExamples|openingSequence|replayFile|sha256|playSignatureSha256|gameId|userId|notes|replayUrl|myToonHandle)":/);
  for (const row of rows) {
    const hash = row.replayFile?.sha256 || row.playSignatureSha256;
    if (hash) expect(wire).not.toContain(hash);
  }
}

async function owned(id = TARGET, count = 4) {
  await db.opponents.insertOne({ userId: OWNER, pulseId: id, pulseCharacterId: id.split("-").at(-1),
    displayNameSample: id === TARGET ? BARCODE : "KnownLocally", race: "Protoss", gameCount: count });
  if (count) await db.games.insertMany(Array.from({ length: count }, (_, i) => game(id, i, OWNER)));
}

const search = () => matcher.findCandidates(OWNER, TARGET);

beforeAll(async () => {
  expect(sanitizePlaySignature(signature())).toEqual(signature());
  server = await MongoMemoryServer.create();
  // Both observation streams use named MongoDB hints from their first query.
  db = await connect({ uri: server.getUri(), dbName: "community_fingerprint_test", awaitBackgroundIndexes: true });
});

afterAll(async () => {
  if (db) await db.close();
  if (server) await server.stop();
});

beforeEach(async () => {
  await Promise.all([db.opponents, db.games, db.communityReports, db.pulseCharacterLinks,
    db.playerIdentities, db.pulseAccounts].map(collection => collection.deleteMany({})));
  matcher = new OpponentIdentityMatcherService(db);
});

afterEach(() => { jest.restoreAllMocks(); });

test.each(["opponent", "uploader"])("uses historical %s MMR from the full index only to separate gameplay ties", async side => {
  await owned();
  const staleId = "1-S2-1-921004";
  const stale = contributions(staleId, 3);
  const near = Array.from({ length: 28 }, (_, i) => side === "uploader" ? uploader(CANDIDATE, i) : game(CANDIDATE, i));
  // All gameplay is identical. The matching month is older than the
  // 24-game detail window and must survive compression on a warm search.
  for (const row of stale) {
    row.opponent.displayName = "Earlier";
    row.date.setUTCFullYear(2020);
    row.opponent.mmrSource = "replay";
    row.isLadderGame = true;
  }
  near.forEach((row, i) => {
    row.isLadderGame = true;
    if (i >= 4) row.date.setUTCFullYear(2028);
    if (side === "uploader") {
      row.myMmrSource = "replay";
      row.myMmr = 5432;
    } else {
      row.opponent.displayName = "Recent";
      row.opponent.mmrSource = "replay";
    }
  });
  await db.games.insertMany([...stale, ...near]);
  // Compare both rankings against the same ready index. On a busy runner
  // a cold scan can exceed the 750 ms request budget and return retry guidance.
  // The index-building and polling tests below cover that path separately.
  await matcher.community.entries(["P", "p", "Protoss", "PROTOSS", "protoss"]);
  const control = await search();
  expect(control.scope.community.status).toBe("searched");
  expect(control.candidates).toHaveLength(2);
  expect(control.candidates.every(row => row.contextBonus === undefined)).toBe(true);
  await db.games.updateMany({ userId: OWNER }, { $set: { isLadderGame: true, "opponent.mmrSource": "replay" } });
  const result = await search();
  const [first, second] = result.candidates;
  expect(first).toMatchObject({ pulseId: CANDIDATE, contextBonus: 0.01, rank: 1 });
  expect(second.pulseId).toBe(staleId);
  expect(second.contextBonus).toBeUndefined();
  expect(first.rankScore - second.rankScore).toBeCloseTo(0.01);
  expect(result.assessment.gap).toBe(0.01);
  expect(result.assessment.status).not.toBe("lead");
  for (const before of control.candidates) {
    const after = result.candidates.find(row => row.pulseId === before.pulseId);
    expect(after.likelihood).toBe(before.likelihood);
    expect(after.patternMatch).toBe(before.patternMatch);
  }
  expectNoPrivateRecords(result, [...stale, ...near]);
  expect(JSON.stringify(result)).not.toMatch(/"(?:periods|gameplayRank|myMmr|mmrSource|day|month)":/);
});

test.each(["opponent", "uploader"])("matches a singleton %s observation only for a caller who owns the target", async side => {
  await owned(TARGET, 1);
  const row = side === "opponent" ? game(CANDIDATE, 10) : uploader(CANDIDATE, 10);
  await db.games.insertOne(row);
  // Another owner's private dossier cannot supply the result's name or notes.
  await db.opponents.insertOne({ userId: row.userId, pulseId: CANDIDATE, notes: "private-dossier-note",
    displayNameSample: "private-display-name", revealedName: "private-reveal" });
  await expect(matcher.findCandidates("unrelated", TARGET)).resolves.toBeNull();
  await expect(matcher.findCandidates(OWNER, CANDIDATE)).resolves.toBeNull();
  const result = await search();
  expect(result).toMatchObject({
    status: "ready", calibrated: false,
    target: { pulseId: TARGET, games: 1, communityGames: 0 },
    scope: { source: "replay_history_and_community", searchedOpponents: 0,
      community: { status: "searched", compared: 1, profiles: expect.any(Number), games: expect.any(Number) } },
  });
  expect(result.scope.community.profiles).toBeGreaterThanOrEqual(1);
  expect(result.scope.community.games).toBeGreaterThanOrEqual(1);
  expect(result.assessment.status).not.toBe("lead");
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    source: "community", name: side === "opponent" ? NAME : "ObservedUploader",
    pulseId: CANDIDATE, race: "Protoss", rank: 1, confidence: "low",
    sample: { targetGames: 1, candidateGames: 1, databaseGames: 1 },
    evidence: { controlGroups: { targetSamples: 1, candidateSamples: 1 }, actions: { candidateSamples: 1 } },
  });
  expect(result.candidates[0].mmr ?? null).toBeNull();
  expectNoPrivateRecords(result, [row]);
});

test("pools observations from both perspectives and repeated games from one uploader", async () => {
  await owned();
  const rows = [game(CANDIDATE, 1), game(CANDIDATE, 2), uploader(CANDIDATE, 3)];
  rows[1].userId = rows[0].userId;
  rows[1].opponent.race = "P";
  rows[2].myRace = "protoss";
  await db.games.insertMany(rows);
  const result = await search();
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    source: "community", pulseId: CANDIDATE,
    sample: { candidateGames: 3, databaseGames: 3 },
    evidence: { controlGroups: { candidateSamples: 3 }, actions: { candidateSamples: 3 } },
  });
  expectNoPrivateRecords(result, rows);
});

test("excludes hidden, removed, resumed, team and other-race observations on either side", async () => {
  await owned();
  const invalid = [
    { _deleted: true }, { _deletionPending: true }, { excluded: true },
    { isResumedFromReplay: true }, { matchFormat: "2v2" }, { playerCount: 4 },
  ].flatMap((extra, i) => [
    { ...game(CANDIDATE, 10 + i), ...extra },
    { ...uploader(OTHER, 20 + i), ...extra },
  ]);
  const incompatible = game(CANDIDATE, 31);
  const v2 = incompatible.opponent.playSignature;
  v2.version = 2;
  delete v2.controlGroups.membershipCoverage;
  delete v2.controlGroups.unitAssignments;
  delete v2.controlGroups.openingSequence;
  delete v2.actions.pace;
  delete v2.actions.targeting;
  expect(sanitizePlaySignature(v2)).toEqual(v2);
  const terran = game(CANDIDATE, 32);
  terran.opponent.race = "Terran";
  const zerg = uploader(OTHER, 33);
  zerg.myRace = "Zerg";
  await db.games.insertMany([...invalid, incompatible, terran, zerg]);
  expect(await search()).toMatchObject({ status: "no_candidates", candidates: [], scope: { community: { compared: 0 } } });
});

// A valid, measurable action histogram can come from a player who left
// almost immediately. Both replay perspectives must apply the same cutoff.
function sparseGame(row, activity = "none") {
  const seconds = activity === "none" ? 61 : 22;
  const selections = activity === "ten inputs" ? 5 : 1;
  const s = {
    version: 3, windowSec: seconds,
    actions: {
      activeSeconds: seconds, events: 5 + selections, commands: 5, selectionChanges: selections,
      cameraMoves: 0, repeatCommands: 0, queuedCommands: 0, actionIntervals: [1, 1, 1, 1, selections, 0],
    },
  };
  if (activity === "group") {
    s.actions.events++;
    s.controlGroups = { activeSeconds: seconds, events: 1,
      slots: [{ slot: 3, set: 1, add: 0, recall: 0, doubleTap: 0 }] };
  }
  if (activity === "bookmark" || !row.myPlaySignature) {
    const saves = Number(activity === "bookmark");
    s.camera = {
      activeSeconds: seconds, events: saves, positionUpdates: 0, saves, returns: 0,
      slots: saves ? [{ slot: 0, firstSaveSec: 2, saves, returns: 0 }] : [], saveOrder: saves ? [0] : [],
      phases: [{ startSec: 0, endSec: seconds, saves, returns: 0 }],
    };
  }
  expect(sanitizePlaySignature(s)).toEqual(s);
  row.durationSec = seconds;
  if (row.myPlaySignature) row.myPlaySignature = s;
  else row.opponent.playSignature = s;
  return row;
}

test.each(["local", "opponent", "uploader"])("a 61-second, six-input %s barcode needs more game activity", async side => {
  const local = side === "local";
  if (local) {
    await owned(TARGET, 0);
    await owned(CANDIDATE, 1);
    matcher = new OpponentIdentityMatcherService({ games: db.games, opponents: db.opponents });
  } else {
    await db.games.insertOne(game(CANDIDATE, 2));
  }
  const target = sparseGame(side === "uploader" ? uploader(TARGET, 1) : game(TARGET, 1, local ? OWNER : undefined));
  await db.games.insertOne(target);
  const result = local ? await search() : await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(result).toMatchObject({
    status: "insufficient_data", insufficiency: { code: "insufficient_activity" }, candidates: [],
  });
  expect(result.insufficiency.message).not.toMatch(/re[ -]?sync|reprocess|reupload/i);
  expect(result).not.toHaveProperty("identity");
  for (const value of [NAME, "KnownLocally", "ObservedUploader", CANDIDATE]) {
    expect(JSON.stringify(result)).not.toContain(value);
  }
  expectNoPrivateRecords(result, [target]);
});

test("mixed histories count only active games and never return inactive-only local or community candidates", async () => {
  await owned(TARGET, 1);
  await owned(CANDIDATE, 1);
  await owned(OTHER, 0);
  // Only the caller's active observation can supply the displayed rating.
  await db.games.updateOne({ userId: OWNER, "opponent.pulseId": CANDIDATE }, { $set: { "opponent.mmr": 4567 } });
  const rows = [
    game(TARGET, 2), uploader(CANDIDATE, 3),
    sparseGame(game(TARGET, 4, OWNER)), sparseGame(uploader(TARGET, 5)),
    sparseGame(game(CANDIDATE, 6, OWNER)), sparseGame(game(CANDIDATE, 7)),
    sparseGame(game(OTHER, 8, OWNER)), sparseGame(uploader(OTHER, 9)),
    // Inactive games cannot crowd the real observation out of the newest 24.
    ...Array.from({ length: 25 }, (_, i) => sparseGame(uploader(CANDIDATE, 10 + i))),
  ];
  await db.games.insertMany(rows);
  const result = await search();
  expect(result).toMatchObject({
    status: "ready", target: { actionGames: 2, communityGames: 1 },
    scope: { community: { targetGames: 2, profiles: 1, compared: 1, games: 2 } },
    candidates: [{ pulseId: CANDIDATE, mmr: 4567, sample: { targetGames: 2, candidateGames: 2, databaseGames: 1 },
      evidence: { actions: { targetSamples: 2, candidateSamples: 2 } } }],
  });
  expect(JSON.stringify(result)).not.toContain(OTHER);
  expectNoPrivateRecords(result, rows);
});

test("the activity cutoff leaves older signatures and unmeasured command counts alone", async () => {
  const legacy = sparseGame(uploader(CANDIDATE, 1));
  legacy.myPlaySignature.version = 2;
  const cameraOnly = sparseGame(game(OTHER, 2));
  delete cameraOnly.opponent.playSignature.actions;
  Object.assign(cameraOnly.opponent.playSignature.camera, { events: 2, positionUpdates: 2 });
  for (const s of [legacy.myPlaySignature, cameraOnly.opponent.playSignature]) {
    expect(sanitizePlaySignature(s)).toEqual(s);
  }
  await db.games.insertMany([legacy, cameraOnly, sparseGame(game(TARGET, 3))]);
  const entries = await matcher.community.entries(["P", "Protoss"]);
  expect(entries.map(row => row.pulseId).sort()).toEqual([CANDIDATE, OTHER].sort());
});

test.each(["ten inputs", "group", "bookmark"])("a short game remains usable with %s", async activity => {
  const rows = [sparseGame(uploader(TARGET, 1), activity), sparseGame(game(CANDIDATE, 2), activity)];
  await db.games.insertMany(rows);
  const result = await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(result).toMatchObject({ status: "ready", candidates: [{ pulseId: CANDIDATE,
    sample: { targetGames: 1, candidateGames: 1 } }] });
  expect(result.assessment.status).not.toBe("lead");
});

test("a short replay with useful inputs remains eligible without becoming a confident lead", async () => {
  await owned(TARGET, 1);
  const row = game(CANDIDATE, 10);
  row.durationSec = 110;
  row.opponent.playSignature.controlGroups.activeSeconds = 110;
  row.opponent.playSignature.actions.activeSeconds = 110;
  await db.games.insertOne(row);
  const result = await search();
  expect(result.candidates[0]).toMatchObject({ pulseId: CANDIDATE, confidence: "low", sample: { candidateGames: 1 } });
  expect(result.assessment.status).not.toBe("lead");
});

function withPace(row, apm, source = "sc2", activeSeconds = 600) {
  const { actions } = row.myPlaySignature || row.opponent.playSignature;
  actions.activeSeconds = activeSeconds;
  if (apm == null) delete actions.pace;
  else actions.pace = { ...actions.pace, apm, source };
  return row;
}

test.each(["local", "community", "combined"])("the %s search excludes a 200 APM gap in either direction but keeps 199", async mode => {
  const faster = "1-S2-1-921004";
  const justFaster = "1-S2-1-921005";
  await owned(TARGET, 0);
  if (mode !== "community") {
    for (const id of [CANDIDATE, OTHER, faster, justFaster]) await owned(id, 0);
  }
  if (mode === "local") matcher = new OpponentIdentityMatcherService({ games: db.games, opponents: db.opponents });
  const reference = (id, i) => mode === "community" ? uploader(id, i) : game(id, i, OWNER);
  await db.games.insertMany([
    withPace(game(TARGET, 1, OWNER), 401, "sc2", 120),
    withPace(reference(CANDIDATE, 2), 201, "sc2", 120),
    withPace(reference(faster, 3), 601),
    withPace(reference(OTHER, 4), 202), withPace(reference(justFaster, 5), 600),
  ]);
  const result = await search();
  const expected = [OTHER, justFaster].sort();
  expect(result.apmGapLimit).toBe(200);
  expect(result.candidates.map(c => c.pulseId).sort()).toEqual(expected);
  if (matcher.community) {
    expect(result.scope.community).toMatchObject({ profiles: 4, games: 4, paceExcluded: 2, compared: 2 });
    const reports = await matcher.community.search(["P", "Protoss"], TARGET, []);
    expect(reports.candidates.map(c => c.pulseId).sort()).toEqual(expected);
  }
});

test("an entirely pace-excluded community pool explains the 200 APM limit", async () => {
  await owned(TARGET, 0);
  await db.games.insertMany([
    withPace(game(TARGET, 1, OWNER), 401),
    withPace(game(CANDIDATE, 2), 201), withPace(uploader(OTHER, 3), 601),
  ]);
  expect(await search()).toMatchObject({
    status: "no_candidates", candidates: [], apmGapLimit: 200,
    insufficiency: { code: "incompatible_apm", message: expect.stringContaining("200 APM") },
    scope: { community: { paceExcluded: 2, compared: 0 } },
  });
});

test("missing APM, unlike sources and 119 seconds of measured play cannot exclude a candidate", async () => {
  await owned(TARGET, 0);
  const rows = [withPace(game(CANDIDATE, 2), null), withPace(game(OTHER, 3), 201, "events"),
    withPace(game("1-S2-1-921004", 4), 201, "sc2", 119)];
  await db.games.insertMany([withPace(game(TARGET, 1, OWNER), 401), ...rows]);
  expect((await search()).candidates.map(c => c.pulseId).sort()).toEqual(rows.map(g => g.opponent.pulseId).sort());
});

test("APM exclusion requires disagreement across every shared source, including estimates", async () => {
  await owned(TARGET, 0);
  // Pooling both sources would give the target and excluded candidate the same median.
  await db.games.insertMany([
    withPace(game(TARGET, 1, OWNER), 401), withPace(uploader(TARGET, 2), 201, "events"),
    withPace(game(CANDIDATE, 3), 201), withPace(uploader(CANDIDATE, 4), 401, "events"),
    withPace(game(OTHER, 5), 201), withPace(uploader(OTHER, 6), 400, "events"),
  ]);
  expect((await search()).candidates.map(c => c.pulseId)).toEqual([OTHER]);
});

test("source medians override a single recent APM outlier in either direction", async () => {
  await owned(TARGET, 0);
  await db.games.insertMany([
    withPace(game(TARGET, 1, OWNER), 401),
    ...[201, 201, 401].map((apm, i) => withPace(game(CANDIDATE, 2 + i), apm)),
    ...[401, 401, 201].map((apm, i) => withPace(game(OTHER, 5 + i), apm)),
  ]);
  expect((await search()).candidates.map(c => c.pulseId)).toEqual([OTHER]);
});

test.each(["gameId", "archived hash", "unarchived hash", "participants and timestamp"])("counts the same game once across perspectives by %s", async kind => {
  await owned();
  const observed = game(CANDIDATE, 7);
  const uploaded = uploader(CANDIDATE, 8);
  if (kind === "gameId") uploaded.gameId = observed.gameId;
  if (kind === "participants and timestamp") {
    observed.myToonHandle = uploaded.opponent.pulseId;
    observed.date = uploaded.date;
  }
  if (kind === "archived hash") uploaded.replayFile.sha256 = observed.replayFile.sha256.toUpperCase();
  if (kind === "unarchived hash") {
    uploaded.playSignatureSha256 = observed.replayFile.sha256;
    delete uploaded.replayFile;
  }
  await db.games.insertMany([observed, uploaded]);
  const result = await search();
  expect(result.candidates).toHaveLength(1);
  expect(result.scope.community.games).toBe(1);
  expect(result.candidates[0]).toMatchObject({ pulseId: CANDIDATE, sample: { candidateGames: 1, databaseGames: 1 } });
  expectNoPrivateRecords(result, [observed, uploaded]);
});

test("the other participant of a target replay cannot become a match using that same replay", async () => {
  await owned(TARGET, 1);
  const shared = uploader(CANDIDATE, 10);
  shared.replayFile.sha256 = game(TARGET, 0, OWNER).replayFile.sha256;
  await db.games.insertOne(shared);
  expect(await search()).toMatchObject({ status: "no_candidates", candidates: [] });
});

test("never suggests the caller's own character even with unrelated games in a mirror matchup", async () => {
  await owned(TARGET, 1);
  await db.games.updateOne({ userId: OWNER }, { $set: {
    myRace: "Protoss", myToonHandle: CANDIDATE, myPlaySignature: signature(), myDisplayName: "MyCharacter",
  } });
  await db.games.insertMany([...contributions(), ...contributions(OTHER)]);
  const result = await search();
  expect(result.scope.community.profiles).toBe(1);
  expect(result.candidates.map(c => c.pulseId)).toEqual([OTHER]);
});

test.each(["opponent", "uploader"])("excludes direct opponents from older %s games before the sample cap", async side => {
  await owned(TARGET, 1);
  await owned(CANDIDATE, 2);
  const old = side === "uploader" ? uploader(TARGET, 7) : game(TARGET, 7);
  if (side === "uploader") Object.assign(old.opponent, { pulseId: CANDIDATE, displayName: NAME, race: "Protoss" });
  else Object.assign(old, { myRace: "Protoss", myToonHandle: CANDIDATE });
  const newer = Array.from({ length: 26 }, (_, i) => side === "uploader" ? uploader(TARGET, i + 30) : game(TARGET, i + 30));
  await db.games.insertMany([old, ...newer, ...contributions(), ...contributions(OTHER)]);
  const result = await search();
  expect(result.candidates.map(c => c.pulseId)).toEqual([OTHER]);
  expect(JSON.stringify(result)).not.toContain("faced");
});

test("a named singleton can be compared but an unreadable barcode cannot supply a name", async () => {
  await owned();
  const anonymous = game(OTHER, 10);
  anonymous.opponent.displayName = "ΙⅠＩｌ";
  await db.games.insertMany([anonymous, game(CANDIDATE, 11)]);
  const result = await search();
  expect(result.candidates.map(row => row.pulseId)).toEqual([CANDIDATE]);
});

test("keeps unrelated toons with the same displayed name separate", async () => {
  await owned(TARGET, 1);
  await db.games.insertMany([game(CANDIDATE, 1), game(OTHER, 2)]);
  const result = await search();
  expect(result.candidates.map(row => row.pulseId).sort()).toEqual([CANDIDATE, OTHER].sort());
  expect(result.assessment.status).toBe("ambiguous");
  expect(result.assessment.regionalPair).toBeUndefined();
});

const PTR = "98-S2-1-921008";
async function regionalGames() {
  function layout(id, i, name) {
    const row = timedAssignmentGame(id, i, [1, 2, 3], [7.5, 7.679, 7.813], [7, 0, 1, 2, 5, 6]);
    row.opponent.displayName = name;
    if (id === PTR) delete row.opponent.pulseCharacterId;
    return row;
  }

  await owned(TARGET, 0);
  const rows = [layout(TARGET, 1, BARCODE), layout(TARGET, 2, BARCODE), layout(PTR, 3, "Example"),
    layout(OTHER, 4, "EXAMPLE"), layout(OTHER, 5, "EXAMPLE"), ...contributions()];
  await db.games.insertMany(rows);
  return rows;
}

describe("regional profiles in the site-wide comparison", () => {
  test("compares the top pair directly, showing the next gap without changing either profile's rank", async () => {
    const rows = await regionalGames();
    const result = await search();
    expect(result.candidates.slice(0, 2).map(c => c.region).sort()).toEqual(["EU", "PTR"]);
    expect(result.candidates[2].pulseId).toBe(CANDIDATE);
    expect(result.assessment).toMatchObject({ status: "ambiguous", regionalPair: {
      unitType: "Probe", slots: [1, 2, 3], nextRank: 3,
    } });
    expect(result.assessment.regionalPair.nextGap)
      .toBeCloseTo(result.candidates[0].rankScore - result.candidates[2].rankScore);
    expect(result.assessment.gap).toBeCloseTo(result.candidates[0].rankScore - result.candidates[1].rankScore);
    const two = await matcher.findCandidates(OWNER, TARGET, { limit: 2 });
    expect(two.assessment.regionalPair).toEqual({ unitType: "Probe", slots: [1, 2, 3] });
    expectNoPrivateRecords(result, rows);
    await db.games.updateMany({ "opponent.pulseId": PTR }, { $set: { "opponent.displayName": "Unrelated" } });
    const control = await search();
    expect(control.assessment.regionalPair).toBeUndefined();
    const ranks = found => found.candidates.map(c => [c.pulseId, c.rankScore, c.likelihood, c.confidence]);
    expect(ranks(result)).toEqual(ranks(control));
    expect(result.unknownLikelihood).toBe(control.unknownLikelihood);
  });

  test.each([PTR, OTHER])("a head-to-head match in either seat vetoes a regional suggestion (%s)", async self => {
    await regionalGames();
    const direct = pastName(self === PTR ? OTHER : PTR, "Example", 57);
    direct.myToonHandle = self;
    await db.games.insertOne(direct);
    const result = await search();
    expect(result.candidates).toHaveLength(3);
    expect(result.assessment.regionalPair).toBeUndefined();
  });

  test("a failed head-to-head check cannot suggest a regional pair or break the comparison", async () => {
    await regionalGames();
    jest.spyOn(db.games, "findOne").mockRejectedValueOnce(new Error("pair lookup unavailable"));
    const result = await search();
    expect(result.candidates).toHaveLength(3);
    expect(result.assessment.regionalPair).toBeUndefined();
    expect(result.assessment.status).toBe("ambiguous");
  });

  test("different registered players with identical assignments and names stay separate", async () => {
    await regionalGames();
    await db.pulseCharacterLinks.insertMany([
      { pulseCharacterId: "921003", accountId: "1", proId: "51", toonHandle: OTHER },
      { pulseCharacterId: "921008", accountId: "2", proId: "52", toonHandle: PTR },
    ]);
    matcher = new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db) });
    const result = await search();
    expect(result.candidates).toHaveLength(3);
    expect(result.assessment.regionalPair).toBeUndefined();
  });

});

describe("verified regional identities", () => {
  test("an active reviewed link counts once and a revoked link no longer suppresses the second profile", async () => {
    await regionalGames();
    matcher = new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db) });
    await db.playerIdentities.insertOne({ active: true, sourceKeys: ["toon:" + PTR], targetKeys: ["toon:" + OTHER],
      groupKey: "identity:toon:" + OTHER, target: { toonHandle: OTHER, displayName: "Example" } });
    const result = await search();
    expect(result.scope.community.compared).toBe(3);
    expect(result.candidates).toHaveLength(2);
    const [first, next] = result.candidates;
    expect(first.linkedRegions.slice().sort()).toEqual(["EU", "PTR"]);
    expect(first.linkedRegions[0]).toBe(first.region);
    expect(first.sample.candidateGames).toBe(first.region === "PTR" ? 1 : 2);
    expect(next.pulseId).toBe(CANDIDATE);
    expect(result.assessment.gap).toBeCloseTo(first.rankScore - next.rankScore);
    expect(result.assessment.regionalPair).toBeUndefined();
    await db.playerIdentities.updateOne({ active: true }, { $set: { active: false } });
    expect((await search()).candidates).toHaveLength(3);
  });

  test("an uploader without a Pulse ID shares one place via its cached account and keeps a local link", async () => {
    await owned();
    await owned(CANDIDATE, 2);
    await db.games.insertMany([uploader(OTHER, 21), uploader(OTHER, 22), uploader(OTHER, 23)]);
    await db.pulseCharacterLinks.insertMany([
      { pulseCharacterId: "921002", accountId: "73", proId: "961", toonHandle: CANDIDATE },
      { pulseCharacterId: "921003", accountId: "73", toonHandle: OTHER },
    ]);
    matcher = new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db) });
    const result = await search();
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ pulseId: CANDIDATE, source: "history",
      linkedRegions: expect.arrayContaining(["NA", "EU"]), associatedNames: expect.arrayContaining(["ObservedUploader"]) });
    expect(result.assessment.gap).toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/proId|accountId|groupKey/);
  });
});

test("a previously named reference remains eligible beyond the recent sample", async () => {
  await owned();
  const rows = contributions(CANDIDATE, 30);
  for (const row of rows.slice(1)) row.opponent.displayName = BARCODE;
  await db.games.insertMany(rows);
  const found = await search();
  expect(found.candidates[0]).toMatchObject({ pulseId: CANDIDATE, name: NAME });
});

const aliases = () => matcher.findCandidates(OWNER, TARGET, { aliases: true });

function namedSignature() {
  const value = signature();
  value.controlGroups.phases = [{ startSec: 0, endSec: 120, events: 40, slots: [{ slot: 2, set: 2, recall: 38 }] }];
  value.actions.phases = [{ startSec: 0, endSec: 120, commands: 120, selectionChanges: 40, cameraMoves: 80, controlGroups: 40 }];
  return value;
}

function namedReference(count = 5) {
  return contributions(CANDIDATE, count).map(row => {
    row.opponent.playSignature = namedSignature();
    return row;
  });
}

async function namedHistory(count = 5) {
  await owned(TARGET, count);
  await db.opponents.updateOne({ userId: OWNER, pulseId: TARGET }, { $set: { displayNameSample: "CurrentName" } });
  await db.games.updateMany({ userId: OWNER }, { $set: {
    "opponent.displayName": "CurrentName", "opponent.playSignature": namedSignature(),
  } });
}

describe("opt-in alias search for a named opponent", () => {
  test("compares gameplay despite a readable replay name and excludes self, direct opponents, other races and a 200 APM gap", async () => {
    await namedHistory();
    const before = await db.opponents.find({}).toArray();
    await db.games.updateOne({ userId: OWNER }, { $set: {
      myToonHandle: OTHER, myDisplayName: "FacedPlayer", myRace: "Protoss", myPlaySignature: signature(),
    } });
    const anotherRace = contributions("1-S2-1-921004");
    for (const row of anotherRace) row.opponent.race = "Terran";
    const tooFast = contributions("1-S2-1-921005").map(row => withPace(row, 376));
    const rows = [...namedReference(), ...contributions(OTHER), ...anotherRace, ...tooFast];
    await db.games.insertMany(rows);
    await expect(matcher.findCandidates("unrelated", TARGET, { aliases: true })).resolves.toBeNull();
    expect(await search()).toMatchObject({ status: "not_eligible", candidates: [] });
    const result = await aliases();
    expect(result).toMatchObject({
      status: "ready", mode: "aliases", apmGapLimit: 200,
      eligibility: { eligible: true, isBarcode: false },
      target: { pulseId: TARGET, games: 5 },
      scope: { community: { profiles: 2, compared: 1, paceExcluded: 1 } },
      candidates: [{
        pulseId: CANDIDATE, name: NAME, race: "Protoss",
        sample: { targetGames: 5, candidateGames: 5 },
        evidence: { controlGroups: { targetSamples: 5, candidateSamples: 5 }, actions: { targetSamples: 5, candidateSamples: 5 } },
      }],
    });
    expect(result.identity).toBeUndefined();
    expectNoPrivateRecords(result, rows);
    expect(await db.opponents.find({}).toArray()).toEqual(before);
  });

  test("lists two prior sightings of another name on the exact character separately from suggestions", async () => {
    await namedHistory();
    await db.games.updateMany({ userId: OWNER, date: { $lt: game(TARGET, 2, OWNER).date } },
      { $set: { "opponent.displayName": "EarlierName" } });
    await db.games.insertMany(namedReference());
    const result = await aliases();
    expect(result).toMatchObject({ status: "ready", mode: "aliases", candidates: [{ pulseId: CANDIDATE }] });
    expect(result.target.otherNames).toEqual([{ name: "EarlierName", games: 2,
      firstSeen: game(TARGET, 0).date.toISOString(), lastSeen: game(TARGET, 1).date.toISOString() }]);
    expect(result.identity).toBeUndefined();
  });
});

describe("evidence required for possible aliases", () => {
  test.each([[1, 5], [5, 3]])("withholds even perfect gameplay similarity with only %i target and %i reference games", async (target, reference) => {
    await namedHistory(target);
    await db.games.insertMany(namedReference(reference));
    expect(await aliases()).toMatchObject({
      status: "no_candidates", insufficiency: { code: "no_close_alias" }, candidates: [],
    });
    const compare = jest.fn();
    matcher = new OpponentIdentityMatcherService(db, { archivedLayout: { compare } });
    expect(await matcher.findCandidates(OWNER, TARGET, { aliases: true, layoutFor: CANDIDATE })).toBeNull();
    expect(compare).not.toHaveBeenCalled();
  });

  test("requires repeated matching unit assignments even when group button use agrees", async () => {
    await namedHistory();
    const rows = namedReference();
    for (const row of rows.slice(1)) {
      const controls = row.opponent.playSignature.controlGroups;
      controls.unitAssignments[0].unitTypes[0].name = "Gateway";
      controls.unitAssignments[0].firstAssignment.units[0].name = "Gateway";
      controls.openingSequence[0].units[0].name = "Gateway";
    }
    await db.games.insertMany(rows);
    expect(await aliases()).toMatchObject({ status: "no_candidates", candidates: [], insufficiency: { code: "no_close_alias" } });
  });

  test("retains recorded names when no close match exists and drops conflicting replay copies", async () => {
    await namedHistory();
    const duplicate = game(TARGET, 10);
    duplicate.opponent.displayName = "Conflicting";
    duplicate.replayFile = game(TARGET, 0, OWNER).replayFile;
    await db.games.insertOne(duplicate);
    await db.games.updateOne({ gameId: game(TARGET, 1, OWNER).gameId }, { $set: { "opponent.displayName": "[Clan] Former" } });
    await db.games.insertMany(namedReference().map((row, i) => {
      row.opponent.displayName = i === 4 ? "Former" : "former";
      return row;
    }));
    expect(await aliases()).toMatchObject({
      status: "no_candidates", candidates: [], target: { otherNames: [{ name: "Former", games: 1 }] },
    });
  });
});

describe("alias search eligibility", () => {
  test.each([
    { displayNameSample: "" }, { displayNameSample: "   " }, { displayNameSample: "ΙⅠＩｌ" },
    { displayNameSample: "Unknown" }, { displayNameSample: "CurrentName", revealedName: "AlreadyKnown" },
  ])("rejects a missing, unreadable or revealed target (%j)", async fields => {
    await owned();
    await db.opponents.updateOne({ userId: OWNER, pulseId: TARGET }, { $set: fields });
    expect(await aliases()).toMatchObject({ status: "not_eligible", eligibility: { eligible: false }, candidates: [] });
  });

  test("skips an already resolved player before searching the replay pool", async () => {
    await namedHistory();
    const resolveMany = jest.fn(async () => [{ groupKey: "pro:1" }]);
    matcher = new OpponentIdentityMatcherService(db, { playerIdentities: { resolveMany } });
    const scan = jest.spyOn(matcher.community, "search");
    expect(await aliases()).toMatchObject({ status: "not_eligible", eligibility: { eligible: false }, candidates: [] });
    expect(resolveMany).toHaveBeenCalledWith([expect.objectContaining({ pulseId: TARGET })]);
    expect(scan).not.toHaveBeenCalled();
  });

  test("an ordinary barcode stays searchable without alias mode", async () => {
    await owned();
    await db.games.insertMany(contributions());
    expect(await aliases()).toMatchObject({ status: "not_eligible", candidates: [] });
    expect(await search()).toMatchObject({
      status: "ready", eligibility: { eligible: true, isBarcode: true }, candidates: [{ pulseId: CANDIDATE }],
    });
  });
});

function pastName(toon, name, minute) {
  const row = game(toon, minute);
  row.opponent.displayName = name;
  row.opponent.race = "Terran";
  delete row.opponent.playSignature;
  return row;
}

test("one name and then multiple previous names annotate the gameplay results without moving any ranks", async () => {
  await owned();
  const other = contributions(OTHER);
  for (const row of other) row.opponent.displayName = NAME + "Suffix";
  await db.games.insertMany([...contributions(), ...other]);
  const before = await search();
  const gameplay = result => result.candidates.map(({ nameMatches: _matches, associatedNames: _names, ...candidate }) => candidate);
  expect(before.candidates).toHaveLength(2);
  await db.games.insertOne(pastName(TARGET, "FirstName", 51));
  const single = await search();
  expect(single).toMatchObject({ status: "ready", target: { otherNames: [{ name: "FirstName", games: 1 }] } });
  expect(single.identity).toBeUndefined();
  expect(gameplay(single)).toEqual(gameplay(before));
  const rows = [pastName(TARGET, "[Clan] exampleOpponent", 52), pastName(CANDIDATE, "FIRSTNAME", 53)];
  await db.games.insertMany(rows);
  const result = await search();
  expect(result.target.otherNames).toEqual([
    { name: "exampleOpponent", games: 1, firstSeen: rows[0].date.toISOString(), lastSeen: rows[0].date.toISOString() },
    { name: "FirstName", games: 1, firstSeen: game(TARGET, 51).date.toISOString(), lastSeen: game(TARGET, 51).date.toISOString() },
  ]);
  expect(result.candidates.find(c => c.pulseId === CANDIDATE)).toMatchObject({
    associatedNames: ["FIRSTNAME"], nameMatches: [
      { name: "exampleOpponent", source: "character" }, { name: "FirstName", source: "character" },
    ],
  });
  expect(result.candidates.find(c => c.pulseId === OTHER).nameMatches).toBeUndefined();
  expect(gameplay(result)).toEqual(gameplay(before));
  expect(result.assessment).toEqual(before.assessment);
  expectNoPrivateRecords(result, rows);
});

test("preserves the exact history while showing independent account, player and approved links", async () => {
  await owned();
  const linked = "1-S2-1-921006";
  const reviewed = "1-S2-1-921007";
  const ambiguous = "1-S2-1-921008";
  const removed = "1-S2-1-921009";
  const rows = [pastName(TARGET, "Exact", 11), pastName(OTHER, "Exact", 12),
    pastName(OTHER, "Sibling", 13), pastName(linked, "SecondAccount", 14),
    pastName(reviewed, "Reviewed", 15), pastName(ambiguous, "Disputed", 16),
    pastName(removed, "Moderated", 17), pastName(CANDIDATE, "Sibling", 18), pastName(linked, "Sibling", 19),
    ...contributions()];
  await db.games.insertMany(rows);
  const link = (toonHandle, accountId, proId) => ({
    toonHandle, pulseCharacterId: toonHandle.split("-").at(-1), accountId, proId, fetchedAt: new Date(),
  });
  await db.pulseCharacterLinks.insertMany([
    link(TARGET, "701", "101"), link(OTHER, "701", null), link(linked, "702", "101"),
    link(ambiguous, "701", null), link(removed, "703", "101"),
  ]);
  await db.pulseAccounts.insertOne({ toonHandle: ambiguous, pulseCharacterId: "555" });
  await db.communityReports.insertOne({ targetId: removed, targetType: "opponent", resolvedAt: new Date(), resolution: "remove" });
  await db.playerIdentities.insertOne({ active: true, sourceKeys: ["toon:" + TARGET], targetKeys: ["toon:" + reviewed],
    groupKey: "identity:toon:" + reviewed, target: { toonHandle: reviewed, displayName: "private-dossier" } });
  matcher = new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db) });
  const result = await search();
  expect(result.target.otherNames).toMatchObject([{ name: "Exact", games: 1 }]);
  expect(result.target.associatedNames).toMatchObject([
    { name: "Reviewed", games: 1, source: "player" },
    { name: "SecondAccount", games: 1, source: "player" },
    { name: "Sibling", games: 1, source: "account", firstSeen: rows[2].date.toISOString(), lastSeen: rows[2].date.toISOString() },
  ]);
  expect(result.candidates[0]).toMatchObject({ associatedNames: ["Sibling"],
    nameMatches: [{ name: "Sibling", source: "account" }] });
  expect(JSON.stringify(result)).not.toMatch(/accountId|proId|Disputed|Moderated|sourceKeys|targetKeys/);
  expectNoPrivateRecords(result, rows);
});

test("an uncorroborated dossier label cannot manufacture a shared replay name", async () => {
  await owned();
  await owned(CANDIDATE);
  await db.games.insertOne(pastName(TARGET, "KnownLocally", 51));
  const result = await search();
  expect(result.candidates[0]).toMatchObject({ name: "KnownLocally", associatedNames: [NAME] });
  expect(result.candidates[0].nameMatches).toBeUndefined();
});

test("includes older cached account links and rechecks active approvals on every lookup", async () => {
  await owned();
  const anchor = "1-S2-1-921007";
  const source = "1-S2-1-921008";
  await db.games.insertMany([pastName(OTHER, "FromCache", 11), pastName(source, "AlsoReviewed", 12)]);
  await db.pulseCharacterLinks.insertMany([
    { pulseCharacterId: "921001", accountId: "701", toonHandle: TARGET },
    { pulseCharacterId: "921003", accountId: "701" },
  ]);
  await db.pulseAccounts.insertOne({ pulseCharacterId: "921003", toonHandle: OTHER });
  await db.playerIdentities.insertMany([TARGET, source].map(toon => ({
    active: true, sourceKeys: ["toon:" + toon], targetKeys: ["toon:" + anchor],
    groupKey: "identity:toon:" + anchor, target: { toonHandle: anchor }, source: { toonHandle: toon },
  })));
  matcher = new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db) });
  expect((await search()).target.associatedNames).toMatchObject([
    { name: "AlsoReviewed", source: "player" }, { name: "FromCache", source: "account" },
  ]);
  await db.playerIdentities.updateOne({ sourceKeys: "toon:" + source }, { $set: { active: false } });
  expect((await search()).target.associatedNames).toMatchObject([{ name: "FromCache", source: "account" }]);
});

test("a failed associated lookup preserves exact names and independent gameplay", async () => {
  await owned();
  await db.games.insertMany([pastName(TARGET, NAME, 51), ...contributions()]);
  const directory = new PlayerIdentitiesService(db);
  jest.spyOn(directory, "resolveMany").mockRejectedValue(new Error("temporary failure"));
  matcher = new OpponentIdentityMatcherService(db, { playerIdentities: directory });
  expect(await search()).toMatchObject({ status: "ready", target: { nameHistoryIncomplete: true,
    otherNames: [{ name: NAME }] }, candidates: [{ nameMatches: [{ name: NAME, source: "character" }] }] });
});

test("returns prior names without any usable gameplay, even if the race is unknown", async () => {
  await owned(TARGET, 0);
  await db.opponents.updateOne({ userId: OWNER }, { $unset: { race: "" } });
  await db.games.insertOne(pastName(TARGET, "Previous", 50));
  expect(await search()).toMatchObject({ status: "insufficient_data", candidates: [],
    target: { otherNames: [{ name: "Previous" }] }, insufficiency: { code: "race_missing" } });
});

test("an old readable dossier name cannot block the current live barcode", async () => {
  await owned();
  await db.opponents.updateOne({ userId: OWNER }, { $set: { displayNameSample: "Previous" } });
  await db.games.insertMany([pastName(TARGET, "Previous", 50), ...contributions()]);
  const live = await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(live).toMatchObject({ status: "ready", target: { name: BARCODE, otherNames: [{ name: "Previous" }] },
    candidates: [{ name: NAME }] });
});

test("full, recent and fallback fingerprints group timed builds by the race faced from either side", async () => {
  const vsZerg = game(CANDIDATE, 1);
  const vsTerran = uploader(CANDIDATE, 2);
  const mirror = game(CANDIDATE, 3);
  mirror.myRace = "Protoss";
  const rows = [vsZerg, vsTerran, mirror];
  for (const row of rows) {
    const sig = row.myPlaySignature || row.opponent.playSignature;
    sig.build.milestones = [
      { name: "Pylon", atSec: 20 }, { name: "Gateway", atSec: 45 },
      { name: "Assimilator", atSec: 55 }, { name: "CyberneticsCore", atSec: 85 },
      { name: "Nexus", atSec: 105 }, { name: "Adept", atSec: 145 },
    ];
    expect(sanitizePlaySignature(sig)).toEqual(sig);
  }
  await db.games.insertMany(rows);
  const races = ["P", "Protoss"];
  const [entry] = await matcher.community.build(races);
  const [profile] = await matcher.community.profiles(races, [CANDIDATE]);
  for (const p of [entry.fingerprint, fromGames(profile.games)]) {
    expect(p.style.buildGames).toBe(3);
    for (const race of ["P", "T", "Z"]) expect(p.style.matchups.get(race)?.buildGames).toBe(1);
  }
  expect(entry.recent).toHaveLength(3);
  for (const [i, race] of ["P", "T", "Z"].entries()) {
    expect(entry.recent[i].style.matchups.get(race)?.buildGames).toBe(1);
  }
});

test("expired profiles recheck both seats, reuse unchanged rows and match a fresh index", async () => {
  const races = ["P", "Protoss"];
  const removed = "1-S2-1-921004", added = "1-S2-1-921005";
  const invalid = game(OTHER, 8);
  invalid.opponent.playSignature = { version: 3, build: invalid.opponent.playSignature.build };
  await db.games.insertMany([game(TARGET, 1), uploader(TARGET, 2), game(CANDIDATE, 3),
    game(OTHER, 4), invalid, game(removed, 5)]);
  const { community } = matcher;
  const expire = () => { community.index.races.get("P").expires = Date.now() - 1; };
  const initial = await community.entries(races);
  expect(initial.find(row => row.pulseId === OTHER).games).toBe(1);
  const stream = jest.spyOn(community, "streamFingerprints");
  expire();
  const same = await community.entries(races);
  expect(stream).not.toHaveBeenCalled();
  initial.forEach((entry, i) => expect(same[i]).toBe(entry));

  // Same game IDs, dates, signature versions and update timestamps. Even
  // subsecond corrections on either side must invalidate the right profile.
  await db.games.updateOne({ myToonHandle: TARGET }, { $set: { "myPlaySignature.actions.pace.apm": 176.25 } });
  await db.games.updateOne({ "opponent.pulseId": CANDIDATE }, { $set: {
    "opponent.playSignature.controlGroups.openingSequence.0.atSec": 5.125,
  } });
  await db.games.updateOne({ "opponent.pulseId": removed }, { $set: { excluded: true } });
  await db.games.insertOne(game(added, 6));
  expire();
  const updated = await community.entries(races);
  expect(stream).toHaveBeenCalledTimes(1);
  expect(stream.mock.calls[0][1].sort()).toEqual([TARGET, CANDIDATE, added].sort());
  expect(updated.find(row => row.pulseId === OTHER)).toBe(initial.find(row => row.pulseId === OTHER));
  expect(updated.some(row => row.pulseId === removed)).toBe(false);
  const fresh = await new OpponentIdentityMatcherService(db).community.entries(races);
  const unpack = rows => rows.map(row => [row.pulseId, row.stamp, row.revision, row.games, row.read(row.survey())]);
  expect(unpack(updated)).toEqual(unpack(fresh));
  expire();
  await community.entries(races);
  expect(stream).toHaveBeenCalledTimes(1);
});

test("a failed recheck never exposes an expired ranking or retries during backoff", async () => {
  await owned();
  await db.games.insertMany(contributions());
  expect((await search()).candidates[0].name).toBe(NAME);
  matcher.community.index.races.get("P").expires = Date.now() - 1;
  const recheck = jest.spyOn(matcher.community, "sourceStamps").mockRejectedValueOnce(new Error("interrupted"));
  for (let i = 0; i < 2; i++) {
    const response = await search();
    expect(response).toMatchObject({ candidates: [], scope: { community: { reason: "failed" } } });
    expect(response.scope.community.preparation).toBeUndefined();
    expect(JSON.stringify(response)).not.toContain(NAME);
  }
  expect(recheck).toHaveBeenCalledTimes(1);
});

test("a warm lookup reuses unchanged histories and refreshes a new verified copy just once", async () => {
  const { perspectiveTag } = require("../src/services/archivedGroupLayout");
  await owned();
  const older = game(CANDIDATE, 3);
  await db.games.insertOne(older);
  await search();
  const stream = jest.spyOn(matcher.community, "streamFingerprints");
  await search();
  expect(stream).toHaveBeenCalledTimes(1);
  expect(stream.mock.calls[0][1]).toEqual([TARGET]);
  const duplicate = uploader(CANDIDATE, 5);
  duplicate.replayFile = older.replayFile;
  duplicate.myFullGroupLayout = {
    version: 1, sha256: older.replayFile.sha256, perspective: perspectiveTag(CANDIDATE, "Protoss"),
    activeSeconds: 1100, truncated: false, changes: [{ slot: 4, atSec: 660, types: ["Zealot"], action: "set" }],
  };
  await db.games.insertOne(duplicate);
  const result = await search();
  expect(result.candidates[0].evidence.controlGroups.layoutHabits).toMatchObject({
    candidateSamples: 1, candidateTimelineGames: 1,
  });
});

test("scores assignments for every same-race profile before fetching recent reports", async () => {
  await owned(TARGET, 1);
  const actual = "1-S2-1-999999"; // sorts after every decoy on the old, tied screen
  const decoys = Array.from({ length: 90 }, (_, i) => {
    const row = game("1-S2-1-" + (930000 + i), 3 + i);
    const groups = row.opponent.playSignature.controlGroups;
    groups.unitAssignments[0].unitTypes[0].name = "Gateway";
    groups.unitAssignments[0].firstAssignment.units[0].name = "Gateway";
    groups.openingSequence[0].units[0].name = "Gateway";
    return row;
  });
  const correct = game(actual, 100);
  expect(screenDistance(screenVector(correct.opponent.playSignature),
    screenVector(decoys[0].opponent.playSignature))).toBe(0);
  await db.games.insertMany([...decoys, correct]);
  const result = await search();
  expect(result.methodologyVersion).toBe("behavior_match_v9");
  expect(result.scope.community).toMatchObject({ targetGames: 1, profiles: 91, compared: 91, detailed: 64 });
  expect(result.candidates[0].pulseId).toBe(actual);
  expect(result.candidates[0].evidence.controlGroups.layoutHabits).toMatchObject({
    wholeHistory: true, targetSamples: 1, candidateSamples: 1, rows: [{ unitType: "Nexus" }],
  });
  expectNoPrivateRecords(result, [correct]);
});

function timedAssignmentGame(id, index, slots, times, cameraOrder) {
  const { perspectiveTag } = require("../src/services/archivedGroupLayout");
  const row = game(id, index);
  moveControlGroup(row, id === CANDIDATE ? 8 : 5);
  const s = row.opponent.playSignature, groups = s.controlGroups;
  for (const [i, slot] of slots.entries()) {
    const units = [{ name: "Probe", count: 1 }];
    const step = { action: "set", atSec: times[i], units };
    groups.slots.push({ slot, set: 1, add: 0, recall: 0, doubleTap: 0, firstUseSec: Math.round(times[i]),
      stealSet: 0, stealAdd: 0, clear: 0 });
    groups.unitAssignments.push({ slot, assignments: 1, unitTypes: units, firstAssignment: step });
    groups.openingSequence.push({ slot, ...step });
  }
  groups.events += 3;
  s.actions.events += 3;
  groups.membershipCoverage = { assignments: 13, decodedAssignments: 13, selectionErrors: 0 };
  s.camera = {
    activeSeconds: 600, events: 406, positionUpdates: 400, saves: 6, returns: 0, saveOrder: cameraOrder,
    slots: cameraOrder.map((slot, i) => ({ slot, saves: 1, returns: 0, firstSaveSec: 10 + i })),
    phases: [{ startSec: 0, endSec: 120, saves: 6, returns: 0 }],
  };
  const changes = groups.openingSequence.map(({ slot, atSec, action, units }) =>
    ({ slot, atSec, action, types: [units[0].name] }));
  row.opponent.fullGroupLayout = {
    version: 1, routineVersion: 1, sha256: row.replayFile.sha256, perspective: perspectiveTag(id, "Protoss"),
    activeSeconds: 600, truncated: false, changes,
    opening: changes.map(({ slot, atSec }) => [Math.round(atSec * 22.4), 10 + slot]),
    sharedGroups: [2, 3].map(n => ({ type: "Probe", slots: slots.slice(0, n).sort((a, b) => a - b), atSec: times[n - 1] })),
  };
  return row;
}

test("verified same-unit timing can recover a match below the 64 reports without declaring a lead", async () => {
  await owned(TARGET, 0);
  const targetOrder = [7, 0, 1, 2, 5, 6], candidateOrder = [4, 0, 1, 2, 5, 6];
  const target = timedAssignmentGame(TARGET, 1, [1, 2, 3], [7.5, 7.679, 7.813], targetOrder);
  const match = timedAssignmentGame(CANDIDATE, 2, [6, 9, 5], [8.75, 8.929, 9.063], candidateOrder);
  // Every rival matches the exact slot numbers and saves, but takes longer
  // to set the groups. Only the distant candidate reproduces both intervals.
  const rivals = Array.from({ length: 101 }, (_, i) =>
    timedAssignmentGame("1-S2-1-" + (930000 + i), 3 + i, [1, 2, 3], [7.5, 7.902, 8.259], targetOrder));
  for (const row of [target, match, rivals[0]]) {
    expect(sanitizePlaySignature(row.opponent.playSignature)).toEqual(row.opponent.playSignature);
  }
  await db.games.insertMany([target, match, ...rivals]);
  const lookup = jest.spyOn(matcher.community, "search");
  const result = await search();
  const { ranks } = await lookup.mock.results[0].value;
  expect([...ranks.values()].filter(score => score > ranks.get(CANDIDATE))).toHaveLength(101);
  expect(result.scope.community).toMatchObject({ profiles: 102, compared: 102 });
  expect(result.candidates[0]).toMatchObject({
    pulseId: CANDIDATE, rank: 1, assignmentTimingPriority: true,
    evidence: { assignmentTiming: {
      unitType: "Probe", profiles: 1, compared: 102,
      target: { slots: [1, 2, 3], gapsMs: [179, 134], cameraOrder: targetOrder, games: 1 },
      candidate: { slots: [6, 9, 5], gapsMs: [179, 134], cameraOrder: candidateOrder, games: 1 },
    } },
  });
  expect(result.assessment.status).toBe("ambiguous");
  expectNoPrivateRecords(result, [target, match]);

  // The shortlist is warm. A revised archive no longer confirms the triple.
  await db.games.updateOne({ "opponent.pulseId": CANDIDATE }, { $set: {
    updatedAt: new Date(), "opponent.fullGroupLayout.sharedGroups": match.opponent.fullGroupLayout.sharedGroups.slice(0, 1),
  } });
  const revised = await search();
  expect(revised.candidates[0].pulseId).not.toBe(CANDIDATE);
  expect(revised.candidates.some(c => c.assignmentTimingPriority || c.evidence.assignmentTiming)).toBe(false);
});

test("timed builds break a mechanics tie across perspectives without rescuing a pace exclusion", async () => {
  await owned(TARGET, 0);
  const query = game(TARGET, 1);
  const match = uploader(OTHER, 2);
  const rival = game(CANDIDATE, 3);
  const fast = game("1-S2-1-921012", 4);
  const steps = names => names.map((name, i) => ({ name, atSec: 20 + i * 30 }));
  const opening = steps(["Pylon", "Gateway", "Assimilator", "Nexus", "CyberneticsCore"]);
  match.opponent.race = "Zerg";
  query.opponent.playSignature.build.milestones = opening;
  match.myPlaySignature.build.milestones = opening;
  fast.opponent.playSignature.build.milestones = opening;
  fast.opponent.playSignature.actions.pace.apm += 200;
  rival.opponent.playSignature.build.milestones = steps(["Forge", "PhotonCannon", "Stargate", "Oracle"]);
  await db.games.insertMany([query, match, rival, fast]);
  const firstPass = await matcher.community.search(["P", "Protoss"], TARGET, []);
  expect(firstPass.ranks.get(OTHER)).toBe(firstPass.ranks.get(CANDIDATE));
  expect(firstPass.ranks.has(fast.opponent.pulseId)).toBe(false);
  const result = await search();
  expect(result.rankingSignals).toBe(true);
  expect(result.candidates.map(row => row.pulseId)).toEqual([OTHER, CANDIDATE]);
  const [winner, second] = result.candidates;
  expect(winner.rankScore).toBeGreaterThan(second.rankScore);
  expect(winner.evidence.openingStyle).toMatchObject({ build: 1, facingRaces: ["Z"], targetGames: 1, candidateGames: 1 });
  expect(second.evidence.openingStyle.build).toBe(0);
  expect(result.assessment.status).not.toBe("lead");
  expect(JSON.stringify(result)).not.toMatch(/mechanicsRank|recentRank/);
  expectNoPrivateRecords(result, [query, match, rival, fast]);
});

test("a verified late reassignment affects the full search across perspectives, including games outside recent reports", async () => {
  const { perspectiveTag } = require("../src/services/archivedGroupLayout");
  await owned(TARGET, 0);
  const history = contributions(TARGET, 30);
  const hit = uploader(CANDIDATE, 60);
  const stale = game(OTHER, 61);
  const timeline = (row, toon) => ({
    version: 1, sha256: row.replayFile.sha256, perspective: perspectiveTag(toon, "Protoss"),
    activeSeconds: 1100, truncated: false,
    changes: [
      { slot: 7, atSec: 18, types: ["Probe"], action: "set" },
      { slot: 7, atSec: 745, types: ["Zealot"], action: "set" },
    ],
  });
  history[0].opponent.fullGroupLayout = timeline(history[0], TARGET);
  history[0].opponent.fullGroupLayout.hotkeyPreset = "custom";
  hit.myFullGroupLayout = timeline(hit, CANDIDATE);
  hit.myFullGroupLayout.hotkeyPreset = "gridLeft";
  stale.opponent.fullGroupLayout = timeline(stale, CANDIDATE); // wrong perspective
  await db.games.insertMany([...history, hit, stale]);
  const result = await search();
  expect(result.scope.community).toMatchObject({ targetGames: 30, fullTimelineGames: 1, compared: 2 });
  const layout = result.candidates[0].evidence.controlGroups.layoutHabits;
  expect(result.candidates[0].pulseId).toEqual(CANDIDATE);
  expect(layout).toMatchObject({ targetSamples: 30, candidateTimelineGames: 1 });
  expect(result.candidates[0].routineBonus).toBeGreaterThan(0);
  expect(result.candidates[0].evidence.hotkeyProfiles).toEqual({
    target: { custom: 1, default: 0, usDefault: 0, gridLeft: 0 },
    candidate: { custom: 0, default: 0, usDefault: 0, gridLeft: 1 },
  });
  expect(layout.routines).toContainEqual(expect.objectContaining({
    kind: "switch", steps: [{ type: "Probe", slot: 7 }, { type: "Zealot", slot: 7 }],
    target: { games: 1, samples: 1, atSec: 745 }, candidate: { games: 1, samples: 1, atSec: 745 },
    compared: 1, profiles: 1,
  }));
  expect(layout.rows.find(r => r.unitType === "Zealot").slots[0]).toMatchObject({
    slot: 7, targetFirstSec: 745, candidateFirstSec: 745, targetGames: 1, candidateGames: 1,
  });
  expect(result.candidates[1].evidence.controlGroups.layoutHabits.candidateTimelineGames).toBe(0);
  expect(JSON.stringify(result)).not.toMatch(/"fullGroupLayout"|"perspective"|"myFullGroupLayout"/);
  expectNoPrivateRecords(result, [hit, stale]);
});

test("a short opening can rank a match across the entire race without exposing the trace or declaring a lead", async () => {
  const { perspectiveTag } = require("../src/services/archivedGroupLayout");
  await owned(TARGET, 0);
  const query = game(TARGET, 1);
  const matching = game(CANDIDATE, 2);
  const rivals = Array.from({ length: 73 }, (_, i) => game("1-S2-1-" + (10000 + i), i + 3));
  for (const row of [query, matching, ...rivals]) {
    const p = row.opponent;
    const similar = row === matching || row === query;
    p.fullGroupLayout = {
      version: 1, sha256: row.replayFile.sha256, perspective: perspectiveTag(p.pulseId, p.race),
      activeSeconds: row === query ? 11 : 600, truncated: false,
      changes: [{ slot: 2, atSec: 5, types: ["Nexus"], action: "set" }],
      opening: (similar ? [58, 61, 59, 12, 2, 63] : [59, 59, 2, 63, 61, 60]).map((code, i) => [i * 22, code]),
      cameraPairs: [12, 1, ...Array(34).fill(0)],
    };
  }
  await db.games.insertMany([query, ...rivals, matching]);
  const result = await search();
  expect(result.scope.community).toMatchObject({ openingSeconds: 11, compared: 74 });
  expect(result.candidates[0].pulseId).toBe(CANDIDATE);
  expect(result.assessment.status).toBe("insufficient");
  expect(result.candidates[0].confidence).toBe("low");
  expect(JSON.stringify(result)).not.toMatch(/"cameraPairs"|"shortOpening"|"fullGroupLayout"|\[0,58\]/);
});

test("an older singleton can win a database search larger than the shortlist", async () => {
  await owned(TARGET, 1);
  const exact = game(CANDIDATE, 1);
  exact.date = new Date("2019-02-01T00:00:00Z");
  const others = Array.from({ length: 72 }, (_, i) => {
    const row = game(`1-S2-1-${930000 + i}`, 10 + i);
    row.opponent.displayName = `Other${i}`;
    moveControlGroup(row, 8);
    return row;
  });
  await db.games.insertMany([exact, ...others]);
  const result = await search();
  expect(result.scope.community.profiles).toBeGreaterThanOrEqual(73);
  expect(result.scope.community.games).toBeGreaterThanOrEqual(73);
  expect(result.candidates[0]).toMatchObject({ pulseId: CANDIDATE, source: "community", rank: 1 });
  expectNoPrivateRecords(result, [exact, ...others]);
});

test("all 701 unique games from one uploader influence the screen before detailed reranking", async () => {
  await owned(TARGET, 1);
  const rows = Array.from({ length: 701 }, (_, i) => {
    const row = game(CANDIDATE, i, "private-single-uploader");
    if (i < 650) moveControlGroup(row, 8);
    return row;
  });
  await db.games.insertMany(rows);
  const result = await search();
  expect(result.scope.community).toMatchObject({ status: "searched", profiles: 1, games: 701, compared: 1 });
  const entry = (await matcher.community.entries(["P", "Protoss"])).find(e => e.pulseId === CANDIDATE);
  expect(entry).toMatchObject({ pulseId: CANDIDATE, games: 701 });
  // The oldest 650 games use a different slot from the last 51. This
  // verifies that the actual vector includes them, beyond checking a count.
  const old = screenVector(rows[0].opponent.playSignature);
  const recent = screenVector(rows.at(-1).opponent.playSignature);
  expect(screenDistance(entry.vector, old)).toBeCloseTo(screenDistance(old, recent) * 51 / 701, 6);
  expect(result.candidates[0]).toMatchObject({ pulseId: CANDIDATE, sample: { candidateGames: 24 } });
  expectNoPrivateRecords(result, [rows[0], rows.at(-1)]);
});

test("older barcode games also affect the shortlist without making unnamed profiles candidates", async () => {
  const history = contributions(TARGET, 100);
  for (const row of history.slice(-25)) moveControlGroup(row, 8);
  const rivals = Array.from({ length: 70 }, (_, i) => {
    const row = game(`1-S2-1-${930000 + i}`, i);
    moveControlGroup(row, 8);
    return row;
  });
  await db.games.insertMany([...history, ...rivals, game(CANDIDATE, 1)]);
  const result = await matcher.community.search(["P", "Protoss"], TARGET, []);
  expect(result.profiles).toBe(71);
  expect(result.candidates).toHaveLength(64);
  expect(result.candidates.some(row => row.pulseId === CANDIDATE)).toBe(true);
  expect(result.pooled).toHaveLength(24);
  expect(result.pooled.every(g => g.opponent.playSignature.controlGroups.slots[0].slot === 8)).toBe(true);
});

test("rechecks the stored name and visibility of a finalist with a warm index", async () => {
  await owned();
  await db.games.insertOne(game(CANDIDATE, 1));
  expect((await search()).candidates[0]).toMatchObject({ name: NAME });
  const filter = { "opponent.pulseId": CANDIDATE };
  await db.games.updateOne(filter, { $set: { "opponent.displayName": "UpdatedName" } });
  expect((await search()).candidates[0].name).toBe("UpdatedName");
  await db.games.updateOne(filter, { $set: { excluded: true } });
  expect(await search()).toMatchObject({ status: "no_candidates", candidates: [] });
});

test("rechecks moderation for the barcode and each finalist even with a warm index", async () => {
  await owned();
  await db.games.insertMany(contributions());
  expect((await search()).candidates).toHaveLength(1);
  const report = { targetType: "opponent", targetId: CANDIDATE };
  await db.communityReports.insertOne({ ...report, resolvedAt: new Date(100), resolution: "remove" });
  expect((await search()).candidates).toHaveLength(0);
  await db.communityReports.insertOne({ ...report, resolvedAt: new Date(200), resolution: "dismiss" });
  expect((await search()).candidates).toHaveLength(1);
  await db.communityReports.insertOne({ ...report, targetId: TARGET, resolvedAt: new Date(300), resolution: "remove" });
  expect(await search()).toMatchObject({ candidates: [], scope: { source: "your_replay_history" } });
});

test("pools target observations from both sides once per game and counts only additional games", async () => {
  await owned(TARGET, 1);
  const duplicate = uploader(TARGET, 10);
  duplicate.playSignatureSha256 = game(TARGET, 0, OWNER).replayFile.sha256;
  delete duplicate.replayFile;
  const rows = [game(TARGET, 7), uploader(TARGET, 8), duplicate, game(CANDIDATE, 12)];
  await db.games.insertMany(rows);
  const result = await search();
  expect(result.target).toMatchObject({ pulseId: TARGET, communityGames: 2 });
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0].sample).toMatchObject({ targetGames: 3, databaseTargetGames: 2, candidateGames: 1 });
  expectNoPrivateRecords(result, rows);
});

test("a reprocessed copy supplies missing evidence without inflating the replay count", async () => {
  await owned(TARGET, 1);
  await db.games.updateOne({ userId: OWNER }, { $unset: { "opponent.playSignature": "" } });
  const duplicate = uploader(TARGET, 10);
  duplicate.playSignatureSha256 = game(TARGET, 0, OWNER).replayFile.sha256;
  delete duplicate.replayFile;
  await db.games.insertMany([duplicate, ...contributions()]);
  const result = await search();
  expect(result.target).toMatchObject({ games: 1, communityGames: 0, signatureVersion: 3 });
  expect(result.candidates[0].sample).toMatchObject({ targetGames: 1, targetEvidenceGames: 1 });
  expectNoPrivateRecords(result, [duplicate]);
});

test("a first local meeting can use pooled same-race target evidence with no local signature", async () => {
  await owned(TARGET, 1);
  await db.games.updateOne({ userId: OWNER }, { $unset: { "opponent.playSignature": "", "opponent.strategy": "" } });
  const unrelated = contributions(TARGET).map((_, i) => game(TARGET, 50 + i));
  for (const row of unrelated) row.opponent.race = "Terran";
  await db.games.insertMany([...contributions(TARGET), ...unrelated, ...contributions()]);
  const result = await search();
  expect(result).toMatchObject({ status: "ready", target: { communityGames: 5 } });
  expect(result.candidates[0]).toMatchObject({
    pulseId: CANDIDATE, source: "community", sample: { targetEvidenceGames: 5 },
  });
  expect(JSON.stringify(result)).not.toContain("private-");
});

function liveMatch() {
  return { gameKey: "current-game", phase: "match_in_progress", user: { race: "Z" },
    players: [{ type: "user" }, { type: "user" }],
    opponent: { name: BARCODE, race: "Protoss", toonHandle: TARGET } };
}

test("a new live opponent with an exact handle can use other players' prior games", async () => {
  const rows = [...contributions(TARGET), ...contributions()];
  await db.games.insertMany(rows);
  expect(await search()).toBeNull();
  const result = await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(result).toMatchObject({
    status: "ready", target: { games: 0, communityGames: 5, matchup: "PvZ" },
    candidates: [{ name: NAME, sample: { databaseGames: 5, databaseTargetGames: 5 } }],
  });
  expectNoPrivateRecords(result, rows);
  expect(await db.opponents.countDocuments({})).toBe(0);
});

test("current race overrides the most recent local encounter on another race", async () => {
  await owned(TARGET, 1);
  await db.games.updateOne({ userId: OWNER }, { $set: { "opponent.race": "Zerg" } });
  await db.games.insertMany([...contributions(TARGET), ...contributions()]);
  const result = await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(result.target).toMatchObject({ games: 0, communityGames: 5, matchup: "PvZ" });
});

test("rejects stale, observer, synthetic, team, name-only and unrelated live matches", async () => {
  const current = liveMatch();
  for (const change of [
    { isObserver: true }, { isReplay: true }, { synthetic: true }, { phase: "menu" }, { gameKey: "" },
    { players: [...current.players, { type: "user" }] }, { players: [{ type: "user" }, { type: "computer" }] },
    ...[{ toonHandle: null }, { toonHandle: OTHER }, { name: "Known" }, { race: "Random" }, { revealedName: "Known" }]
      .map(fields => ({ opponent: { ...current.opponent, ...fields } })),
  ]) {
    expect(await matcher.findCandidates(OWNER, TARGET, { live: { ...current, ...change } })).toBeNull();
  }
});

test("Pulse lookup must agree with a unique replay character, spelling, region and race", async () => {
  const profile = { pulse_character_id: 921001, battle_tag: BARCODE + "#123", region: "US", confidence: 1 };
  const lookup = (change = {}) => matcher.findCandidates(OWNER, "pulse-921001", {
    live: { ...liveMatch(), opponent: { name: BARCODE, race: "P", profile: { ...profile, ...change } } },
  });
  expect(await lookup()).toBeNull();
  await db.games.insertMany([...contributions(TARGET), ...contributions()]);
  expect(await lookup()).toMatchObject({ status: "ready",
    target: { pulseId: TARGET, communityGames: 5, livePulseCharacterId: "921001" } });
  for (const invalid of [{ confidence: 0.5 }, { battle_tag: "IIIIII#456" }, { region: "KR" },
    { top_race: "Terran" }, { pulse_character_id: 921002 }]) expect(await lookup(invalid)).toBeNull();
  const conflict = game(OTHER, 15);
  conflict.opponent.displayName = BARCODE;
  conflict.opponent.pulseCharacterId = "921001";
  await db.games.insertOne(conflict);
  expect(await lookup()).toBeNull();
});

test("works without disk spill options on Atlas Flex", async () => {
  await owned();
  await db.games.insertMany(contributions());
  const find = jest.spyOn(db.games, "find");
  const aggregate = jest.spyOn(db.games, "aggregate");
  expect((await search()).scope.community.status).toBe("searched");
  expect(aggregate).toHaveBeenCalled();
  for (const [, options] of [...find.mock.calls, ...aggregate.mock.calls]) {
    expect(options || {}).not.toHaveProperty("allowDiskUse");
  }
});

test("concurrent lookups share one cohort scan without sharing caller-specific answers", async () => {
  await owned();
  await db.games.insertMany(contributions());
  const build = jest.spyOn(matcher.community, "build");
  const results = await Promise.all([search(), search(), matcher.findCandidates("stranger", TARGET)]);
  expect(build).toHaveBeenCalledTimes(1);
  expect(results[0].candidates[0].name).toBe(NAME);
  expect(results[1].candidates[0].name).toBe(NAME);
  expect(results[2]).toBeNull();
});

test("combines known opponents with the rest of the database without duplicating local games", async () => {
  await owned();
  await owned(CANDIDATE, 3);
  const personalScan = jest.spyOn(matcher, "_candidateGames");
  await db.opponents.insertMany(Array.from({ length: 510 }, (_, i) => ({
    userId: OWNER, pulseId: "1-S2-1-" + (800000 + i), displayNameSample: "Newer" + i, lastSeen: new Date(),
  })));
  await db.games.insertMany([...contributions(), game(TARGET, 11), uploader(TARGET, 12)]);
  const result = await search();
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    source: "history", name: "KnownLocally", pulseId: CANDIDATE,
    sample: { targetGames: 6, databaseTargetGames: 2, candidateGames: 8, databaseGames: 5 },
  });
  expect(result.candidates[0]).not.toHaveProperty("communitySupport");
  expect(result.candidates[0].evidence.actions.dimensions.length).toBeGreaterThan(0);
  expect(result.scope).toMatchObject({ searchedOpponents: 1, searchedGames: 3, truncated: false, community: { status: "searched" } });
  expect(personalScan).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain('"owned"');
});

test.each([false, true])("a link to the barcode neither filters nor promotes a different toon, owned=%s", async known => {
  const alias = "3-S2-1-921004";
  const getLinks = jest.fn(async () => ({ links: new Map([
    ["921001", { accountId: "a" }], ["921004", { accountId: "a" }],
    ["921002", { proId: "b" }], ["921003", { proId: "b" }],
  ]) }));
  matcher = new OpponentIdentityMatcherService(db, { pulseLinks: { getLinks } });
  await owned();
  if (known) await owned(CANDIDATE, 1);
  const linked = contributions(alias);
  linked.forEach(row => moveControlGroup(row, 7));
  await db.games.insertMany([...contributions(), ...contributions(OTHER), ...linked]);
  const result = await search();
  expect(getLinks).toHaveBeenCalled();
  expect(result.candidates).toHaveLength(2);
  expect(result.candidates[1].pulseId).toBe(alias);
  expect([CANDIDATE, OTHER]).toContain(result.candidates[0].pulseId);
  if (known) expect(result.candidates[0]).toMatchObject({ source: "history", pulseId: CANDIDATE });
});

test("a failed community scan never ranks personal history alone and recovers after backoff", async () => {
  const logger = { warn: jest.fn() };
  matcher = new OpponentIdentityMatcherService(db, { logger });
  await owned();
  await owned(OTHER);
  await db.games.insertMany(contributions());
  const build = jest.spyOn(matcher.community, "build").mockRejectedValueOnce(new Error("private-query"));
  const personalScan = jest.spyOn(matcher, "_candidateDocuments");
  const result = await search();
  expect(result).toMatchObject({ status: "insufficient_data", candidates: [],
    insufficiency: { code: "database_unavailable" },
    scope: { community: { status: "unavailable", reason: "failed", retryAfterMs: 30000 } } });
  expect(result.assessment).toBeUndefined();
  expect(personalScan).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledWith({ race: "P" }, "opponent_fingerprint_community_unavailable");
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("private-");
  expect((await search()).scope.community.status).toBe("unavailable");
  expect(build).toHaveBeenCalledTimes(1);
  const afterBackoff = Date.now() + 31_000;
  jest.spyOn(Date, "now").mockReturnValue(afterBackoff);
  expect((await search()).candidates.map(c => c.pulseId)).toContain(CANDIDATE);
  expect(build).toHaveBeenCalledTimes(2);
});

test("polls report shared progress without rereading the entire target until the search is ready", async () => {
  await owned();
  await db.games.insertMany(contributions());
  const { community } = matcher;
  const profiles = jest.spyOn(community, "profiles");
  const real = community.build.bind(community);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const build = jest.spyOn(community, "build").mockImplementationOnce(async races => {
    community.index.reserve(races[0], 10);
    await gate;
    return real(races);
  });
  try {
    for (let i = 0; i < 2; i++) {
      const waiting = await search();
      expect(waiting).toMatchObject({ candidates: [], scope: { community: { reason: "index_building",
        retryAfterMs: 5000, preparation: { stage: "building", profiles: 1 } } } });
      expect(waiting.assessment).toBeUndefined();
      expect(profiles).toHaveBeenCalledTimes(1);
    }
  } finally {
    release();
  }
  const done = await search();
  expect(done.candidates[0].name).toBe(NAME);
  expect(done.scope.community.status).toBe("searched");
  expect(done.scope.community.preparation).toBeUndefined();
  expect(build).toHaveBeenCalledTimes(1);
});

test("a cold index returns retry guidance without a partial ranking or a warning", async () => {
  const logger = { warn: jest.fn() };
  matcher = new OpponentIdentityMatcherService(db, { logger });
  await owned();
  await owned(OTHER);
  const build = jest.spyOn(matcher.community, "readyEntries").mockRejectedValueOnce(new Error("fingerprint_index_building"));
  const result = await search();
  expect(result).toMatchObject({ status: "insufficient_data", candidates: [],
    scope: { community: { status: "unavailable", reason: "index_building", retryAfterMs: 5000 } } });
  expect(result.assessment).toBeUndefined();
  expect(logger.warn).not.toHaveBeenCalled();
  expect((await search()).scope.community.status).toBe("searched");
  expect(build).toHaveBeenCalledTimes(2);
});

test("placeholder names and tagged barcodes cannot supply a named reference", async () => {
  await owned();
  const rows = ["Player123", "[Clan]IlIlIlIllI", "Unknown", "Anon"].map((name, i) => {
    const row = game("2-S2-1-" + (4000 + i), i);
    row.opponent.displayName = name;
    return row;
  });
  await db.games.insertMany([...rows, game(CANDIDATE, 1)]);
  const result = await search();
  expect(result.scope.community).toMatchObject({ profiles: 1, compared: 1 });
  expect(result.candidates.map(c => c.pulseId)).toEqual([CANDIDATE]);
});
