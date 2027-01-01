// @ts-nocheck
"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService } = require("../src/services/opponentIdentityMatcher");
const { PlayerIdentitiesService } = require("../src/services/playerIdentities");
const { targetNameHistory, annotateCandidates } = require("../src/services/opponentIdentityNames");
const { OWNER, BARCODE, contributions, owned, moveControlGroup, withPace, pastName, link, approval, clear } =
  require("./helpers/identityGameplayFixtures");
const { storedRecord } = require("./helpers/pulseCharacterRows");

// Made-up characters. In the link records below SIBLING is on the barcode's
// Battle.net account, PRO shares its pro profile from another account,
// REVIEWED is its approved identity and STRANGER has no link to it.
const TARGET = "1-S2-1-7301001";
const SIBLING = "2-S2-1-7301002";
const STRANGER = "1-S2-1-7301003";
const PRO = "1-S2-1-7301004";
const REVIEWED = "3-S2-1-7301005";
const RACES = ["P", "p", "Protoss", "PROTOSS", "protoss"];
const now = () => new Date(0);
let server;
let db;
let matcher;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  db = await connect({ uri: server.getUri(), dbName: "identity_linked_by_test", awaitBackgroundIndexes: true });
});

afterAll(async () => {
  if (db) await db.close();
  if (server) await server.stop();
});

beforeEach(async () => {
  await clear(db);
  matcher = service();
});

afterEach(() => { jest.restoreAllMocks(); });

function service(options = {}) {
  return new OpponentIdentityMatcherService(db, { playerIdentities: new PlayerIdentitiesService(db), now, ...options });
}

/** The stranger plays exactly like the barcode. Every linked character plays differently. */
async function pool(extra = []) {
  await owned(db, TARGET);
  await db.games.insertMany([
    ...contributions(STRANGER, "Marrowby"),
    ...contributions(SIBLING, "Quillon").map(row => moveControlGroup(row, 7)),
    ...contributions(PRO, "Tessaly").map(row => moveControlGroup(row, 8)),
    ...contributions(REVIEWED, "Hollin").map(row => moveControlGroup(row, 9)),
    ...extra,
  ]);
  // Build the index first, so every request compares the same pool.
  await matcher.community.entries(RACES);
}

async function linkRecords() {
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101", "501"), link(SIBLING, "9101"), link(PRO, "9102", "501")]);
  await db.playerIdentities.insertOne(approval(TARGET, REVIEWED));
}

const search = () => matcher.findCandidates(OWNER, TARGET);
const unlinked = result => result.candidates.map(({ linkedBy: _linkedBy, ...candidate }) => candidate);
const ranking = result => result.candidates.map(row =>
  [row.pulseId, row.rank, row.rankScore, row.patternMatch, row.likelihood, row.confidence]);
const marks = result => Object.fromEntries(result.candidates.filter(row => "linkedBy" in row)
  .map(row => [row.pulseId, row.linkedBy]));
const linkLines = info => info.mock.calls.filter(([, event]) => event === "opponent_identity_link_rank");
const removal = (targetId, resolution = "remove", at = 100) =>
  ({ targetType: "opponent", targetId, resolvedAt: new Date(at), resolution });
/** What a dossier can say about the barcode from names and links alone. */
const names = () => targetNameHistory(db, { pulseId: TARGET, displayNameSample: BARCODE }, new PlayerIdentitiesService(db));

test("link records change no order, score, confidence or assessment: linkedBy is the only addition", async () => {
  // The barcode was once seen under the sibling's name. That keeps the name
  // notes equal in both runs, so linkedBy is the only thing that can differ.
  await pool([pastName(TARGET, "Quillon", 51)]);
  const before = await search();
  expect(before.candidates).toHaveLength(4);
  expect(marks(before)).toEqual({});
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  const after = await search();
  expect(marks(after)).toEqual({ [SIBLING]: "account" });
  expect(unlinked(after)).toEqual(before.candidates);
  expect(ranking(after)).toEqual(ranking(before));
  expect(after.assessment).toEqual(before.assessment);
  expect(after.scope).toEqual(before.scope);
  expect(after.unknownLikelihood).toBe(before.unknownLikelihood);
  // A link does not promote anyone: the stranger still leads on gameplay.
  expect(after.candidates[0].pulseId).toBe(STRANGER);
  // The same link records with no directory to read them: nothing is marked.
  const plain = new OpponentIdentityMatcherService(db, { now });
  await plain.community.entries(RACES);
  expect((await plain.findCandidates(OWNER, TARGET)).candidates).toEqual(before.candidates);
});

test("an account link is marked account, a pro profile or an approved identity player, a stranger nothing", async () => {
  await pool();
  const before = await search();
  await linkRecords();
  const after = await search();
  expect(marks(after)).toEqual({ [SIBLING]: "account", [PRO]: "player", [REVIEWED]: "player" });
  expect(after.candidates.find(row => row.pulseId === STRANGER)).not.toHaveProperty("linkedBy");
  expect(after.target).not.toHaveProperty("linkedBy");
  // The earlier name notes may gain entries. Gameplay results may not move.
  expect(ranking(after)).toEqual(ranking(before));
  expect(after.assessment).toEqual(before.assessment);
  expect(after.scope).toEqual(before.scope);
  expect(JSON.stringify(after)).not.toMatch(/accountId|proId|sourceKeys|targetKeys|groupKey|private-/);
});

test("the barcode's own link neither removes the linked character nor marks the barcode", async () => {
  const cid = handle => handle.split("-").at(-1);
  const getLinks = jest.fn(async () => ({ links: new Map([
    [cid(TARGET), { accountId: "9101" }], [cid(SIBLING), { accountId: "9101" }],
  ]) }));
  await pool([pastName(TARGET, "Quillon", 51)]);
  const before = await search();
  matcher = service({ pulseLinks: { getLinks } });
  await matcher.community.entries(RACES);
  // Only the barcode's own record is cached, so there is nobody to mark yet.
  await db.pulseCharacterLinks.insertOne(link(TARGET, "9101"));
  const own = await search();
  expect(getLinks).toHaveBeenCalled();
  expect(own.candidates).toEqual(before.candidates);
  await db.pulseCharacterLinks.insertOne(link(SIBLING, "9101"));
  const after = await search();
  expect(marks(after)).toEqual({ [SIBLING]: "account" });
  expect(unlinked(after)).toEqual(before.candidates);
  expect(after.assessment).toEqual(before.assessment);
  expect(after.candidates.map(row => row.pulseId)).not.toContain(TARGET);
  expect(after.target).not.toHaveProperty("linkedBy");
  expect(JSON.stringify(after.target)).not.toContain(SIBLING);
});

test("a removed profile and a pace-excluded profile are never marked, and the log counts them as absent", async () => {
  const FAST = "1-S2-1-7301006";
  const info = jest.fn();
  matcher = service({ logger: { info } });
  await pool(contributions(FAST, "Deverel").map(row => withPace(row, 400)));
  // The removed profile shares the barcode's pro profile from an account of its own.
  await db.pulseCharacterLinks.insertMany([
    link(TARGET, "9101", "501"), link(SIBLING, "9103", "501"), link(FAST, "9101"), link(PRO, "9102", "501"),
  ]);
  await db.communityReports.insertOne(removal(SIBLING));
  const result = await search();
  expect(result.candidates.map(row => row.pulseId).sort()).toEqual([PRO, REVIEWED, STRANGER].sort());
  expect(marks(result)).toEqual({ [PRO]: "player" });
  expect(result.scope.community).toMatchObject({ paceExcluded: 1, compared: 3 });
  for (const handle of [SIBLING, FAST]) expect(JSON.stringify(result)).not.toContain(handle);
  // One character is on the barcode's account. It was neither compared nor shown.
  expect(linkLines(info)).toEqual([[{
    pool: 3, scored: 3, shown: 3,
    accountLinks: 1, accountPoolRank: null, accountScored: 0, accountRank: null,
    playerLinks: 1, playerPoolRank: expect.any(Number), playerScored: 1,
    playerRank: result.candidates.find(row => row.pulseId === PRO).rank,
  }, "opponent_identity_link_rank"]]);
});

test("a character under a removal decision cannot carry a link even if it reaches the list", async () => {
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  const directory = new PlayerIdentitiesService(db);
  const handles = new Map([[SIBLING, [SIBLING]]]);
  const marked = async () => {
    const top = [{ pulseId: SIBLING, name: "Quillon", rank: 1 }];
    const history = await targetNameHistory(db, { pulseId: TARGET, displayNameSample: BARCODE }, directory);
    await annotateCandidates(db, {}, top, handles, history);
    return top[0].linkedBy;
  };
  const decision = { targetType: "opponent", targetId: SIBLING };
  await db.communityReports.insertOne({ ...decision, resolvedAt: new Date(100), resolution: "remove" });
  expect(await marked()).toBeUndefined();
  await db.communityReports.insertOne({ ...decision, resolvedAt: new Date(200), resolution: "dismiss" });
  expect(await marked()).toBe("account");
});

test.each([
  ["an older link row", () => link(SIBLING, "9101")],
  ["the account record", () => storedRecord(TARGET, { others: [SIBLING] })],
])("a removal on the barcode's own account leaves no name and no mark: known from %s", async (_source, row) => {
  await pool([pastName(TARGET, "Brindle", 51)]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101", "501"), link(PRO, "9102", "501")]);
  const { toonHandle, ...rest } = row();
  await db.pulseCharacterLinks.updateOne({ pulseCharacterId: rest.pulseCharacterId },
    { $set: toonHandle ? { toonHandle, ...rest } : rest }, { upsert: true });
  const before = await search();
  expect(before.target.otherNames).toMatchObject([{ name: "Brindle" }]);
  expect(marks(before)).toMatchObject({ [PRO]: "player" });
  await db.communityReports.insertOne(removal(SIBLING));
  const after = await search();
  expect(after.target.otherNames).toEqual([]);
  expect(after.target).not.toHaveProperty("associatedNames");
  expect(marks(after)).toEqual({});
  // The comparison itself goes on, without the removed profile.
  expect(after.candidates.map(row => row.pulseId).sort()).toEqual([PRO, REVIEWED, STRANGER].sort());
  await db.communityReports.insertOne(removal(SIBLING, "dismiss", 200));
  expect((await search()).target).toEqual(before.target);
});

test("a removal on a linked account leaves out everyone on it, and only them", async () => {
  const OTHER_ON_PRO = "5-S2-1-7301009";
  await db.games.insertMany([pastName(SIBLING, "Quillon", 1), pastName(PRO, "Tessaly", 2), pastName(OTHER_ON_PRO, "Wexcombe", 3)]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101", "501"), link(SIBLING, "9101"),
    link(PRO, "9102", "501"), link(OTHER_ON_PRO, "9102", "501")]);
  const shown = async () => (await names()).associatedNames.map(row => row.name).sort();
  expect(await shown()).toEqual(["Quillon", "Tessaly", "Wexcombe"]);
  await db.communityReports.insertOne(removal(OTHER_ON_PRO));
  expect(await shown()).toEqual(["Quillon"]);
});

test.each([
  ["the barcode's own account", "9101", []],
  ["a linked account", "9102", ["Quillon"]],
])("when SC2Pulse withholds %s, nobody on it is named through a link", async (_which, accountId, expected) => {
  await db.games.insertMany([pastName(TARGET, "Brindle", 1), pastName(SIBLING, "Quillon", 2), pastName(PRO, "Tessaly", 3)]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101", "501"), link(SIBLING, "9101"), link(PRO, "9102", "501")]);
  expect((await names()).associatedNames.map(row => row.name).sort()).toEqual(["Quillon", "Tessaly"]);
  // One row of the account says so, and it holds for the whole account.
  await db.pulseCharacterLinks.updateOne({ accountId, pulseCharacterId: { $ne: TARGET.split("-").at(-1) } },
    { $set: { identity: { accountId, accountTag: "hidden", at: new Date(), withheldAt: new Date() } } });
  const history = await names();
  expect((history.associatedNames || []).map(row => row.name)).toEqual(expected);
  // A name from the barcode's own replays is not something SC2Pulse said.
  expect(history.otherNames).toMatchObject([{ name: "Brindle" }]);
  expect(history).not.toHaveProperty("nameHistoryIncomplete");
});

test("when the account cannot be checked, no earlier and no linked name is shown", async () => {
  await db.games.insertMany([pastName(TARGET, "Brindle", 1), pastName(SIBLING, "Quillon", 2)]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  jest.spyOn(db.pulseCharacterLinks, "find").mockImplementation(() => { throw new Error("timed out"); });
  expect(await names()).toEqual({ otherNames: [], nameHistoryIncomplete: true });
});

test("when the linked characters cannot be read, the barcode's own earlier names are shown and called incomplete", async () => {
  await db.games.insertMany([pastName(TARGET, "Brindle", 1), pastName(SIBLING, "Quillon", 2)]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  jest.spyOn(PlayerIdentitiesService.prototype, "expandedKeys").mockRejectedValue(new Error("timed out"));
  expect(await names()).toEqual({ otherNames: [expect.objectContaining({ name: "Brindle" })], nameHistoryIncomplete: true });
});

describe("the other names of a suggested profile", () => {
  const OTHER_ON_STRANGER = "5-S2-1-7301010";
  const namesOf = (result) => Object.fromEntries(result.candidates.map(row => [row.pulseId, row.associatedNames]));

  /** The stranger and the sibling were each seen under an older name; the barcode once carried the stranger's. */
  async function namedPool() {
    await pool([pastName(STRANGER, "Brambleton", 51), pastName(SIBLING, "Oakhurst", 52), pastName(TARGET, "Brambleton", 53)]);
    await db.pulseCharacterLinks.insertMany([link(TARGET, "9104", "502"), link(STRANGER, "9105", "502"), link(OTHER_ON_STRANGER, "9105")]);
    const before = await search();
    expect(namesOf(before)).toMatchObject({ [STRANGER]: ["Brambleton"], [SIBLING]: ["Oakhurst"] });
    const stranger = before.candidates.find(row => row.pulseId === STRANGER);
    expect(stranger).toMatchObject({ linkedBy: "player",
      nameMatches: [{ name: "Marrowby", source: "player" }, { name: "Brambleton", source: "character" }] });
    return before;
  }

  test("are left out when a character of its account was removed, and it keeps its place", async () => {
    const before = await namedPool();
    await db.communityReports.insertOne(removal(OTHER_ON_STRANGER));
    const after = await search();
    expect(ranking(after)).toEqual(ranking(before));
    const stranger = after.candidates.find(row => row.pulseId === STRANGER);
    for (const field of ["associatedNames", "nameMatches", "linkedBy"]) expect(stranger).not.toHaveProperty(field);
    expect(namesOf(after)[SIBLING]).toEqual(["Oakhurst"]);
    expect(after.target).not.toHaveProperty("nameHistoryIncomplete");
  });

  test("are left out for every profile when their accounts cannot be checked, and the answer says so", async () => {
    const before = await namedPool();
    const find = db.pulseCharacterLinks.find.bind(db.pulseCharacterLinks);
    jest.spyOn(db.pulseCharacterLinks, "find").mockImplementation((filter, options) => {
      // Only the check of the suggested profiles fails.
      if (options?.projection?.["identity.kin"] && JSON.stringify(filter).includes(SIBLING)) throw new Error("timed out");
      return find(filter, options);
    });
    const after = await search();
    expect(ranking(after)).toEqual(ranking(before));
    for (const row of after.candidates) {
      for (const field of ["associatedNames", "nameMatches", "linkedBy"]) expect(row).not.toHaveProperty(field);
    }
    expect(after.target.nameHistoryIncomplete).toBe(true);
  });
});

test("a suggested profile on an account that SC2Pulse withholds has only the names of the character it shows", async () => {
  await db.games.insertMany([pastName(SIBLING, "Quillon", 1), pastName(PRO, "Tessaly", 2)]);
  await db.pulseCharacterLinks.insertMany([link(SIBLING, "9101"), link(PRO, "9101")]);
  const namesBeside = async () => {
    const top = [{ pulseId: SIBLING, name: "Oakhurst", rank: 1 }];
    await annotateCandidates(db, {}, top, new Map([[SIBLING, [SIBLING, PRO]]]), null, { directory: new PlayerIdentitiesService(db) });
    return top[0].associatedNames;
  };
  expect(await namesBeside()).toEqual(["Tessaly", "Quillon"]);
  await db.pulseCharacterLinks.updateOne({ toonHandle: PRO }, { $set: { withheldAt: new Date() } });
  expect(await namesBeside()).toEqual(["Quillon"]);
});

test("an opponent's own earlier name is never suggested as somebody else, also while a removal hides it", async () => {
  await owned(db, TARGET, "Corwyn", 5);
  await db.games.insertMany([pastName(TARGET, "Marrowby", 51), ...contributions(STRANGER, "Marrowby"), ...contributions(PRO, "Tessaly")]);
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  await matcher.community.entries(RACES);
  const suggested = async () => {
    const result = await matcher.findCandidates(OWNER, TARGET, { aliases: true });
    return [result.target.otherNames.map(row => row.name), result.candidates.map(row => row.pulseId)];
  };
  expect(await suggested()).toEqual([["Marrowby"], [PRO]]);
  await db.communityReports.insertOne(removal(SIBLING));
  expect(await suggested()).toEqual([[], [PRO]]);
});

test("only the shown character can claim the account and the linked handles never travel with the history", async () => {
  const SECOND_SIBLING = "3-S2-1-7301007";
  const SHOWN = "1-S2-1-7301008";
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101", "501"), link(SIBLING, "9101"),
    link(SECOND_SIBLING, "9101"), link(PRO, "9102", "501")]);
  const history = await targetNameHistory(db, { pulseId: TARGET, displayNameSample: BARCODE }, new PlayerIdentitiesService(db));
  // The last profile shows a character with no link of its own. Another
  // character of that same profile is on the barcode's account.
  const handles = new Map([[SIBLING, [SIBLING]], [PRO, [PRO]], [STRANGER, [STRANGER]], [SHOWN, [SHOWN, SECOND_SIBLING]]]);
  const marked = async (...context) => {
    const top = [...handles.keys()].map((pulseId, i) => ({ pulseId, name: "Profile" + i, rank: i + 1 }));
    await annotateCandidates(db, {}, top, handles, ...context);
    return top.map(row => row.linkedBy);
  };
  const none = [undefined, undefined, undefined, undefined];
  expect(await marked(history)).toEqual(["account", "player", undefined, "player"]);
  expect(await marked()).toEqual(none);
  expect(await marked(null)).toEqual(none);
  // A copy of the history, like the one in the response, carries no links.
  expect(await marked({ ...history })).toEqual(none);
  expect(Object.keys(history).sort()).toEqual(["associatedNames", "otherNames"]);
  expect(JSON.stringify(history)).not.toContain("-S2-");
});

test("the link log is one line of counts and places, and is silent when the barcode has no link", async () => {
  const info = jest.fn();
  matcher = service({ logger: { info } });
  await pool();
  await search();
  expect(info.mock.calls.map(([, event]) => event)).toEqual(["opponent_fingerprint_timing"]);
  await linkRecords();
  const result = await search();
  const rank = kind => result.candidates.find(row => row.linkedBy === kind).rank;
  expect(linkLines(info)).toEqual([[{
    pool: 4, scored: 4, shown: 4,
    accountLinks: 1, accountPoolRank: 3, accountScored: 1, accountRank: rank("account"),
    playerLinks: 2, playerPoolRank: 2, playerScored: 2, playerRank: rank("player"),
  }, "opponent_identity_link_rank"]]);
  const [[line]] = linkLines(info);
  expect(Object.values(line).every(value => value === null || Number.isInteger(value))).toBe(true);
  expect(JSON.stringify(linkLines(info))).not.toMatch(/-S2-|Quillon|Tessaly|Hollin|Marrowby|private-|lIl/);
});

test("the log's pool is every compared profile, not only the five that are shown", async () => {
  const info = jest.fn();
  matcher = service({ logger: { info } });
  await pool([
    ...contributions("1-S2-1-7301011", "Fenwhistle").map(row => moveControlGroup(row, 5)),
    ...contributions("1-S2-1-7301012", "Dromley").map(row => moveControlGroup(row, 6)),
  ]);
  await linkRecords();
  const result = await search();
  expect(result.candidates).toHaveLength(5);
  expect(linkLines(info)).toHaveLength(1);
  expect(linkLines(info)[0][0]).toMatchObject({ pool: 6, shown: 5 });
});

test("possible aliases of a named opponent are never marked: the label speaks about a barcode", async () => {
  const info = jest.fn();
  matcher = service({ logger: { info } });
  await owned(db, TARGET, "Corwyn", 5);
  await db.games.insertMany(contributions(SIBLING, "Quillon"));
  await db.pulseCharacterLinks.insertMany([link(TARGET, "9101"), link(SIBLING, "9101")]);
  await matcher.community.entries(RACES);
  const result = await matcher.findCandidates(OWNER, TARGET, { aliases: true });
  expect(result).toMatchObject({ status: "ready", mode: "aliases", candidates: [{ pulseId: SIBLING }] });
  // The link records were read: the sibling's name is listed for the account.
  expect(result.target.associatedNames).toMatchObject([{ name: "Quillon", source: "account" }]);
  expect(marks(result)).toEqual({});
  expect(linkLines(info)).toEqual([]);
});

test("a log sink that fails cannot change the answer", async () => {
  await pool();
  await linkRecords();
  const quiet = await search();
  matcher = service({ logger: { info: () => { throw new Error("sink unavailable"); } } });
  await matcher.community.entries(RACES);
  expect(await search()).toEqual(quiet);
});
