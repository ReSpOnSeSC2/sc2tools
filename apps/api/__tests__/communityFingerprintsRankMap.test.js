// @ts-nocheck
"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService } = require("../src/services/opponentIdentityMatcher");
const { liveRivals } = require("../src/services/fingerprintFinalists");
const { OWNER, BARCODE, contributions, owned, moveControlGroup, clear } = require("./helpers/identityGameplayFixtures");

// Made-up characters: a barcode, one profile that plays just like it and
// two that play differently.
const TARGET = "1-S2-1-7401001";
const STRONG = "1-S2-1-7401002";
const WEAK = "1-S2-1-7401003";
const WEAKER = "2-S2-1-7401004";
const RACES = ["P", "p", "Protoss", "PROTOSS", "protoss"];
let server;
let db;
let matcher;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  db = await connect({ uri: server.getUri(), dbName: "fingerprint_rank_map_test", awaitBackgroundIndexes: true });
});

afterAll(async () => {
  if (db) await db.close();
  if (server) await server.stop();
});

beforeEach(async () => {
  await clear(db);
  matcher = new OpponentIdentityMatcherService(db, { now: () => new Date(0) });
});

afterEach(() => { jest.restoreAllMocks(); });

const search = () => matcher.findCandidates(OWNER, TARGET);
const firstPass = () => matcher.community.search(RACES, TARGET, []);
const ids = rows => rows.map(row => row.pulseId).sort();

/** Another control group, other rhythms: far from the barcode on every habit. */
function differentHabits(row, slot) {
  moveControlGroup(row, slot);
  const { actions, controlGroups } = row.opponent.playSignature;
  actions.actionIntervals = [10, 20, 30, 400, 500, 900];
  actions.cameraIntervals = [300, 10, 10, 10, 10, 400];
  controlGroups.recallIntervals = [1, 2, 3, 200, 300, 400];
  controlGroups.slots[0].recallIntervals = [1, 2, 3, 200, 300, 400];
  return row;
}

async function pool() {
  await owned(db, TARGET);
  await db.games.insertMany([
    ...contributions(STRONG, "Verrick"),
    ...contributions(WEAK, "Oswin").map(row => differentHabits(row, 7)),
    ...contributions(WEAKER, "Brannoch").map(row => differentHabits(row, 8)),
  ]);
  // Build the index first, so every later request compares the same pool.
  await matcher.community.entries(RACES);
}

function decision(resolution, at) {
  return { targetType: "opponent", targetId: STRONG, resolvedAt: new Date(at), resolution };
}

test("a profile removed by moderation leaves the rank map, the compared count and the verdict", async () => {
  await pool();
  const before = await search();
  expect(before.candidates[0]).toMatchObject({ pulseId: STRONG, rank: 1 });
  expect(before).toMatchObject({ assessment: { matchQuality: "close" },
    scope: { community: { profiles: 3, compared: 3, detailed: 3 } } });
  const full = await firstPass();
  expect([...full.ranks.keys()].sort()).toEqual([STRONG, WEAK, WEAKER].sort());
  expect(full.ranks.get(STRONG)).toBeGreaterThanOrEqual(0.5);

  await db.communityReports.insertOne(decision("remove", 100));
  const after = await search();
  expect(ids(after.candidates)).toEqual([WEAK, WEAKER].sort());
  // The pool still holds three profiles. Only two of them were compared.
  expect(after.scope.community).toMatchObject({ profiles: 3, compared: 2, detailed: 2 });
  expect(after.assessment).toMatchObject({ status: "insufficient", gap: null, matchQuality: "unlikely" });
  expect(after.candidates.every(row => row.rankScore < 0.5 && row.confidence === "low")).toBe(true);
  const pruned = await firstPass();
  expect([...pruned.ranks.keys()].sort()).toEqual([WEAK, WEAKER].sort());
  expect(pruned.bonuses.has(STRONG)).toBe(false);
  for (const id of [WEAK, WEAKER]) expect(pruned.ranks.get(id)).toBe(full.ranks.get(id));
});

test("the removal is local to one request, so a later dismissal brings the profile back", async () => {
  await pool();
  await db.communityReports.insertOne(decision("remove", 100));
  expect((await search()).scope.community.compared).toBe(2);
  await db.communityReports.insertOne(decision("dismiss", 200));
  const restored = await search();
  expect(restored.candidates[0]).toMatchObject({ pulseId: STRONG, rank: 1 });
  expect(restored).toMatchObject({ assessment: { matchQuality: "close" }, scope: { community: { compared: 3 } } });
  expect((await firstPass()).ranks.has(STRONG)).toBe(true);
});

test.each([
  ["hidden", { excluded: true }],
  ["left without a readable name", { "opponent.displayName": BARCODE }],
])("a profile that is %s since the index was built leaves the rank map", async (_, change) => {
  await pool();
  expect((await search()).scope.community.compared).toBe(3);
  await db.games.updateMany({ "opponent.pulseId": STRONG }, { $set: change });
  const result = await firstPass();
  // The index was built earlier and still lists the profile.
  expect(result.profiles).toBe(3);
  expect(ids(result.candidates)).toEqual([WEAK, WEAKER].sort());
  expect([...result.ranks.keys()].sort()).toEqual([WEAK, WEAKER].sort());
  const after = await search();
  expect(after.scope.community).toMatchObject({ profiles: 3, compared: 2 });
  expect(after.assessment.matchQuality).toBe("unlikely");
});

test("a stand-in word on the newest games does not hide the last name a profile really carried", async () => {
  const SPACED = "\u3000Player\u00a02\u2003";
  const named = (name, minute) => contributions(STRONG, name, 1).map(row =>
    ({ ...row, gameId: row.gameId + name + minute, date: new Date(Date.UTC(2026, 5, 2, 0, minute)) }));
  // More unnamed games than the recent sample holds, so only the fallback can find the name.
  await db.games.insertMany([...contributions(STRONG, "Verrick"),
    ...Array.from({ length: 30 }, (_, i) => named(["Player 2", "Unknown", BARCODE, "???", SPACED][i % 5], i)).flat()]);
  const [profile] = await matcher.community.profiles(RACES, [STRONG]);
  expect(profile.name).toBe("Verrick");
});

test("a finalist needs a readable name and a verified history, and a failed one loses both of its scores", () => {
  const ranks = new Map([["named", 0.9], ["unnamed", 0.8], ["unverified", 0.7], ["removed", 0.6], ["distant", 0.1]]);
  const bonuses = new Map([["named", 0.05], ["unnamed", 0.04], ["unverified", 0.03], ["removed", 0.02], ["distant", 0.01]]);
  const candidates = [{ pulseId: "named", name: "Verrick" }, { pulseId: "unnamed", name: null },
    { pulseId: "unverified", name: "Oswin" }];
  const histories = new Map([["named", {}], ["unnamed", {}]]);
  const kept = liveRivals(candidates, histories, ["named", "unnamed", "unverified", "removed"], [ranks, bonuses]);
  expect(kept).toEqual([candidates[0]]);
  // "removed" never became a candidate. "distant" was outside the shortlist and had no live check.
  expect([...ranks]).toEqual([["named", 0.9], ["distant", 0.1]]);
  expect([...bonuses]).toEqual([["named", 0.05], ["distant", 0.01]]);
});

test("a profile outside the shortlist had no live check, so it keeps its score and still counts as compared", async () => {
  await pool();
  const compare = matcher.community.compare.bind(matcher.community);
  jest.spyOn(matcher.community, "compare").mockImplementation(async (...args) => {
    const screen = await compare(...args);
    return { ...screen, shortlist: screen.shortlist.filter(id => id !== WEAKER) };
  });
  const result = await firstPass();
  expect(ids(result.candidates)).toEqual([STRONG, WEAK].sort());
  expect([...result.ranks.keys()].sort()).toEqual([STRONG, WEAK, WEAKER].sort());
  expect((await search()).scope.community).toMatchObject({ profiles: 3, compared: 3 });
});

describe("a match by assignment timing", () => {
  /** The first pass found STRONG that way. */
  async function found() {
    await pool();
    const compare = matcher.community.compare.bind(matcher.community);
    jest.spyOn(matcher.community, "compare").mockImplementation(async (...args) =>
      ({ ...await compare(...args), matched: { id: STRONG, evidence: "made-up evidence" } }));
  }

  test("counts while its profile is a finalist", async () => {
    await found();
    const { timing, histories } = await firstPass();
    expect(timing.evidence).toBe("made-up evidence");
    expect(timing.profile).toBe(histories.get(STRONG));
  });

  test.each([
    ["was removed after a report", () => db.communityReports.insertOne(decision("remove", 100))],
    ["has no readable name any more", () => db.games.updateMany({ "opponent.pulseId": STRONG }, { $set: { "opponent.displayName": BARCODE } })],
    ["has other games than the ones compared", () => db.games.updateMany({ "opponent.pulseId": STRONG }, { $set: { updatedAt: new Date() } })],
  ])("is dropped when that profile %s", async (_what, change) => {
    await found();
    await change();
    expect((await firstPass()).timing).toBeNull();
  });
});

test("profiles that pass every live check keep their place and their scores", async () => {
  await pool();
  const [first, second] = [await firstPass(), await firstPass()];
  expect([...second.ranks]).toEqual([...first.ranks]);
  expect(ids(second.candidates)).toEqual([STRONG, WEAK, WEAKER].sort());
  expect((await search()).scope.community).toMatchObject({ profiles: 3, compared: 3 });
});
