// @ts-nocheck
"use strict";

/**
 * The player search: a barcode is found under its own id and names, and not
 * under another player's any more, and a player whose name had been lost has
 * it back.
 *
 * The player search copies names and ids from the opponents' rows, and reads
 * a row again only once its player is met again. So when SC2Pulse says whose
 * a handle is, or hides an account whose name was known, the search is put
 * right with the row.
 *
 * Invariants:
 *   - the handle stays in the search, under its own id, the names it was met
 *     under, those of its channel entries and the nickname SC2Pulse gives
 *   - the player whose name and id the others are is still found by them
 *   - only SC2Pulse's word takes anything away, never an uploaded id
 *   - a nickname that SC2Pulse took back leads to nobody, whoever heard it
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentsService } = require("../src/services/opponents");
const { PlayerIdentityDirectory } = require("../src/services/playerIdentityDirectory");

const BARCODE = "IIIIIIIIIIII";
const HANDLE = "2-S2-1-5550001";
const PROS_HANDLE = "2-S2-1-5550002";
const NAME = "Ember Fall";

let mongo;
let db;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "player_search_withdrawn_test" });
});
afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});
afterEach(() => jest.restoreAllMocks());
beforeEach(async () => {
  for (const name of ["opponents", "games", "playerChannels", "playerIdentityDirectory", "pulseAccounts"]) await db[name].deleteMany({});
  const row = { userId: "u1", race: "T", region: "EU", revealedName: NAME, pulseCharacterId: "9002", lastSeen: new Date("2026-12-01") };
  await db.opponents.insertMany([
    { ...row, pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: BARCODE },
    { ...row, userId: "u2", pulseId: PROS_HANDLE, toonHandle: PROS_HANDLE, displayNameSample: "Quillmark" },
  ]);
});

/** The service once SC2Pulse gives the barcode's handle this id and name, and this answer about ratings. */
function serviceWith(answer, rated = null) {
  const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  const asked = async () => rated;
  return new OpponentsService(db, Buffer.alloc(32, 1), {
    logger: silent, pulseMmr: { getCurrentMmr: asked, getCurrentMmrForAny: asked, getCurrentMmrByToon: asked },
    pulseResolver: { confirm: async () => new Map([[HANDLE, answer]]), resolve: async () => null },
  });
}
/** A row with the other player's id and name was deleted with its game, and the player was met again since. */
const meetAnew = () => db.opponents.updateOne({ userId: "u1" }, { $unset: { revealedName: "", pulseCharacterId: "" } });
const WAYS = [["the daily pass", (service) => service.backfillRevealedNames("u1")], ["Retry", (service) => service.retryPulseResolution("u1", HANDLE)]];

const PRO = [PROS_HANDLE, NAME, "9002"];
const entryKey = { key: `toon:${HANDLE}` };
/** An entry as the release before this one left it when a row without a name came by. */
const loseName = () => db.playerIdentityDirectory.updateOne(entryKey, { $set: { displayName: "Unnamed player" }, $addToSet: { searchNames: { $each: ["unnamed player", "unnamed", "player"] } } });

/** What the ratings that all players share say of the handle. The lookup by handle writes it each time (pulseDirectory.js). */
const share = (displayNameSample, pulseCharacterId = "9001", updatedAt = new Date()) => db.pulseAccounts.insertOne({ toonHandle: HANDLE, pulseCharacterId, displayNameSample, updatedAt });

/** Who the search offers for a term, as [handle, name, id]. */
const offered = async (term) => (await new PlayerIdentityDirectory(db).search(term)).items.map((item) => [item.toonHandle, item.displayName, item.pulseCharacterId]);

describe.each(WAYS)("after %s", (_way, run) => {
  test.each([
    ["the barcode is found as itself", "9001", ["iiii", HANDLE, "9001"]],
    ["the barcode has none where SC2Pulse has nobody with the handle", "", ["iiii", HANDLE]],
  ])("another player's name and id lead to that player alone, and %s", async (_what, id, terms) => {
    for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([[HANDLE, NAME, "9002"], PRO]);
    await run(serviceWith({ id, revealedName: "" }));
    for (const term of ["ember", "fall", NAME, "9002"]) expect(await offered(term)).toEqual([PRO]);
    for (const term of terms) expect(await offered(term)).toEqual([[HANDLE, BARCODE, id || null]]);
  });

  test("a name that SC2Pulse changed is replaced, with the words both have", async () => {
    await offered("ember");
    await run(serviceWith({ id: "9002", revealedName: "Ember Tide" }));
    expect(await offered("ember")).toEqual([[HANDLE, "Ember Tide", "9002"], PRO]);
    expect(await offered("fall")).toEqual([PRO]);
    for (const term of ["tide", "Ember Tide"]) expect(await offered(term)).toEqual([[HANDLE, "Ember Tide", "9002"]]);
  });

  test.each([["that had another player's", {}], ["that had none yet", { pulseCharacterId: "9001", revealedName: "" }]])("a barcode %s is found by the nickname of its own id", async (_which, row) => {
    await db.opponents.updateOne({ userId: "u1" }, { $set: row });
    await offered("ember");
    await run(serviceWith({ id: "9001", revealedName: "Nova Tide" }));
    await share(BARCODE);
    for (const term of ["nova", "tide", "iiii", "9001", HANDLE]) expect(await offered(term)).toEqual([[HANDLE, "Nova Tide", "9001"]]);
    expect(await offered("ember")).toEqual([PRO]);
  });

  test.each([
    ["in somebody's game", () => db.games.insertOne({ userId: "u3", gameId: "g0", date: new Date("2026-10-01"), opponent: { pulseId: HANDLE, displayName: "Ember" } })],
    ["as the shared ratings know", () => share("Ember", "9001", new Date("2026-10-01"))],
  ])("a name it was met under before, %s, stays, also where the other player has the same word", async (_where, meet) => {
    await meet();
    await offered("ember");
    await run(serviceWith({ id: "9001", revealedName: "" }));
    expect(await offered("ember")).toEqual([[HANDLE, BARCODE, "9001"], PRO]);
    expect(await offered("fall")).toEqual([PRO]);
  });

  test.each([
    ["an admin's entry", { source: "admin", identityKeys: [`toon:${HANDLE}`], displayName: NAME }],
    ["the player's own approved entry", { source: "self", identityKeys: [`toon:${HANDLE}`], approvedIdentityKeys: [`toon:${HANDLE}`], displayName: "Other", approvedDisplayName: NAME }],
  ])("a name from %s stays", async (_from, entry) => {
    await db.playerChannels.insertOne({ id: "entry", channels: {}, updatedAt: new Date("2026-12-01"), ...entry });
    await offered("ember");
    await run(serviceWith({ id: "9001", revealedName: "" }));
    expect(await offered("ember")).toEqual(expect.arrayContaining([expect.arrayContaining([HANDLE, NAME])]));
  });

  test.each([
    ["was removed", { source: "admin", displayName: NAME, removed: true }],
    ["waits for its approval", { source: "self", displayName: NAME, approvedDisplayName: NAME, approvedIdentityKeys: [] }],
  ])("a name from a channel entry that %s does not keep it", async (_state, entry) => {
    await db.playerChannels.insertOne({ id: "entry", channels: {}, identityKeys: [`toon:${HANDLE}`], ...entry });
    await offered("ember");
    await run(serviceWith({ id: "9001", revealedName: "" }));
    expect(await offered("ember")).toEqual([PRO]);
  });
});

describe.each(WAYS)("a readable player, who is not looked up by the handle, after %s", (_way, run) => {
  const hides = () => serviceWith(null, { mmr: 4000, region: "EU", revealedName: "" });
  beforeEach(() => db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Nimbus" } }));

  test("is found by a nickname that SC2Pulse gives since", async () => {
    await db.opponents.updateOne({ userId: "u1" }, { $set: { revealedName: "" } });
    await offered("ember");
    await run(serviceWith(null, { mmr: 4000, region: "EU", revealedName: "Nova Tide" }));
    for (const term of ["nova", "nimbus", "9002"]) expect(await offered(term)).toContainEqual([HANDLE, "Nova Tide", "9002"]);
  });

  test("is not found any more under a name that SC2Pulse withholds by now", async () => {
    await offered("ember");
    await run(hides());
    expect(await offered("ember")).toEqual([PRO]);
    expect(await offered("nimbus")).toEqual([[HANDLE, "Nimbus", "9002"]]);
  });

  test("keeps the id and the name that another player's row has for the handle", async () => {
    const found = [[HANDLE, "Nova Tide", "9003"]];
    await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: "Nimbus", revealedName: "Nova Tide", pulseCharacterId: "9003", lastSeen: new Date("2026-12-02") });
    for (const term of ["nova", "9003"]) expect(await offered(term)).toEqual(found);
    await run(hides());
    for (const term of ["nova", "9003"]) expect(await offered(term)).toEqual(found);
    expect(await offered("9002")).toEqual([...found, PRO]);
    expect(await offered("ember")).toEqual([PRO]);
  });
});

describe.each(WAYS)("whatever happens around %s", (_way, run) => {
  test.each([["withholds by now", "", BARCODE], ["changed since", "Ember Tide", "Ember Tide"]])("a nickname that SC2Pulse %s goes, though only another player's row still has it", async (_what, revealedName, shown) => {
    await db.opponents.updateOne({ userId: "u1" }, { $set: { revealedName: "" } });
    await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: BARCODE, revealedName: NAME, pulseCharacterId: "9002", lastSeen: new Date("2026-12-02") });
    expect(await offered("fall")).toEqual([[HANDLE, NAME, "9002"], PRO]);
    await run(serviceWith({ id: "9002", revealedName }));
    expect(await offered("fall")).toEqual([PRO]);
    expect(await offered("iiii")).toEqual([[HANDLE, shown, "9002"]]);
  });

  test("a search at the very moment the row is written does not bring the name back", async () => {
    await db.opponents.updateOne({ userId: "u1" }, { $set: { lastSeen: new Date() } });
    await offered("ember");
    const write = db.opponents.updateOne.bind(db.opponents);
    const writes = jest.spyOn(db.opponents, "updateOne").mockImplementation(async (...args) => {
      await new PlayerIdentityDirectory(db).refresh();
      return write(...args);
    });
    await run(serviceWith({ id: "9002", revealedName: "" }));
    expect(writes).toHaveBeenCalled();
    jest.restoreAllMocks();
    expect(await offered("ember")).toEqual([PRO]);
  });

  test.each(["9001", "9002"])("the row is put right also when the search cannot be written, which the next check makes up for (the id is %s)", async (id) => {
    await offered("ember");
    jest.spyOn(db.playerIdentityDirectory, "bulkWrite").mockRejectedValueOnce(new Error("timed out"));
    await run(serviceWith({ id, revealedName: "" }));
    expect(await db.opponents.findOne({ userId: "u1" })).toMatchObject({ pulseCharacterId: id, revealedName: "" });
    expect(await offered("ember")).toHaveLength(2);
    await serviceWith({ id, revealedName: "" }).backfillRevealedNames("u1", { force: true });
    expect(await offered("ember")).toEqual([PRO]);
    expect(await offered("iiii")).toEqual([[HANDLE, BARCODE, id]]);
  });

  test("the in-game name of a profile somebody pasted stays, and the nickname beside it goes", async () => {
    await new PlayerIdentityDirectory(db).record({ toonHandle: HANDLE, pulseCharacterId: "9001", displayName: "Old Star", pastedName: "Old Star" });
    await offered("ember");
    await run(serviceWith({ id: "9001", revealedName: "" }));
    for (const term of ["old", "star", "iiii"]) expect(await offered(term)).toEqual([[HANDLE, BARCODE, "9001"]]);
    expect(await offered("ember")).toEqual([PRO]);
  });
});

test("a nickname that went with one \"nobody\" from SC2Pulse is back with its next answer", async () => {
  await offered("ember");
  await serviceWith({ id: "", revealedName: "" }).backfillRevealedNames("u1");
  for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([PRO]);
  await serviceWith({ id: "9002", revealedName: NAME }).backfillPulseCharacterId("u1", { force: true });
  for (const term of ["ember", "fall", "9002"]) expect(await offered(term)).toEqual([[HANDLE, NAME, "9002"], PRO]);
});

describe.each(WAYS)("when the row was rebuilt and does not say the name any more, after %s", (_way, run) => {
  const rebuilt = () => db.opponents.updateOne({ userId: "u1" }, { $unset: { revealedName: "" } });
  const leadToTheProAlone = async (terms) => {
    for (const term of terms) expect(await offered(term)).toEqual([[PROS_HANDLE, NAME, "9002"]]);
    expect(await offered("iiii")).toEqual([[HANDLE, BARCODE, "9001"]]);
  };

  test("it goes from the search too", async () => {
    await offered("ember");
    await rebuilt();
    await run(serviceWith({ id: "9001", revealedName: "" }));
    await leadToTheProAlone(["ember", "9002"]);
  });

  test("it goes also when the id is the row's own, and SC2Pulse withholds the name since", async () => {
    await offered("ember");
    await rebuilt();
    await run(serviceWith({ id: "9002", revealedName: "" }));
    for (const term of ["ember", "fall"]) expect(await offered(term)).toEqual([PRO]);
    expect(await offered("iiii")).toEqual([[HANDLE, BARCODE, "9002"]]);
  });

  test("its words go also when the search shows the barcode again, because another user met it since", async () => {
    await offered("ember");
    await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: BARCODE, pulseCharacterId: "9001", lastSeen: new Date() });
    expect(await offered("ember")).toEqual([[HANDLE, BARCODE, "9001"], [PROS_HANDLE, NAME, "9002"]]);
    await rebuilt();
    await run(serviceWith({ id: "9001", revealedName: "" }));
    await leadToTheProAlone(["ember", "fall", "9002"]);
  });

  test.each([
    ["another user met the player under it", async () => {
      await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: "Nimbus", lastSeen: new Date("2026-12-02") });
      return "Nimbus";
    }],
    ["SC2Pulse gives it with the new id as well", async () => NAME],
  ])("the name the search shows stays when %s", async (_why, arrange) => {
    const name = await arrange();
    await offered(name);
    await rebuilt();
    await run(serviceWith({ id: "9001", revealedName: name === NAME ? NAME : "" }));
    expect(await offered(name)).toContainEqual([HANDLE, name, "9001"]);
  });
});

describe("when an upload brings another id", () => {
  const game = { pulseId: HANDLE, toonHandle: HANDLE, displayName: BARCODE, race: "T", gameId: "g1", result: "Victory", pulseLookupAttempted: false };
  const upload = (method, userId, pulseCharacterId, playedAt) => serviceWith(null)[method](userId, { ...game, pulseCharacterId, playedAt });

  test.each(["recordGame", "refreshMetadata"])("the search stays as it is until SC2Pulse has said whose the handle is (%s)", async (method) => {
    await offered("ember");
    // An older game than the one the search knows, so that it does not read the row again by itself.
    await upload(method, "u1", "9001", new Date("2026-11-30"));
    for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([[HANDLE, NAME, "9002"], PRO]);
    await serviceWith({ id: "9001", revealedName: "" }).backfillRevealedNames("u1");
    for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([PRO]);
    for (const term of ["iiii", HANDLE, "9001"]) expect(await offered(term)).toEqual([[HANDLE, BARCODE, "9001"]]);
  });

  test("and somebody else's first game against the player takes neither the right id nor the right name away", async () => {
    const right = { id: "9001", revealedName: "Nova Tide" };
    await offered("ember");
    await serviceWith(right).backfillRevealedNames("u1");
    await upload("recordGame", "u3", "9002", new Date());
    for (const term of ["nova", "9001"]) expect(await offered(term)).toEqual([expect.arrayContaining([HANDLE])]);
    await serviceWith(right).backfillRevealedNames("u3");
    for (const term of ["nova", "9001"]) expect(await offered(term)).toEqual([[HANDLE, "Nova Tide", "9001"]]);
    expect(await offered("9002")).toEqual([PRO]);
  });
});

test.each([["has another one", "9001"], ["has nobody with the handle", ""]])("the sweep takes out what a row left that is gone by now, when SC2Pulse %s", async (_what, id) => {
  await offered("ember");
  await meetAnew();
  await serviceWith({ id, revealedName: "" }).backfillPulseCharacterId("u1");
  for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([[PROS_HANDLE, NAME, "9002"]]);
  for (const term of ["iiii", HANDLE]) expect(await offered(term)).toEqual([[HANDLE, BARCODE, id || null]]);
});

test("a handle that had no id is found by its own once the sweep has it", async () => {
  await meetAnew();
  expect(await offered("iiii")).toEqual([[HANDLE, BARCODE, null]]);
  await serviceWith({ id: "9001", revealedName: "" }).backfillPulseCharacterId("u1");
  expect(await offered("9001")).toEqual([[HANDLE, BARCODE, "9001"]]);
});

describe.each(["recordGame", "refreshMetadata"])("a game that comes with the id the row has (%s)", (method) => {
  test.each([
    ["withholds by now", "", BARCODE, []],
    ["changed since", "Ember Tide", "Ember Tide", [[HANDLE, "Ember Tide", "9002"]]],
  ])("takes away a nickname that SC2Pulse %s, though every later check finds the row without it", async (_what, revealedName, shown, tide) => {
    const game = { pulseId: HANDLE, toonHandle: HANDLE, displayName: BARCODE, race: "T", gameId: "g1", result: "Victory", pulseCharacterId: "9002", playedAt: new Date("2026-11-30") };
    await offered("ember");
    await serviceWith(null, { mmr: 4000, region: "EU", revealedName })[method]("u1", game);
    expect(await offered("fall")).toEqual([PRO]);
    expect(await offered("tide")).toEqual(tide);
    expect(await offered("iiii")).toEqual([[HANDLE, shown, "9002"]]);
  });
});

test("an entry that had lost its name has it back from the newest meeting, when it is looked for", async () => {
  await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: "Older", lastSeen: new Date("2026-11-01") });
  await db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Star Player", revealedName: "" } });
  await offered("star");
  await loseName();
  const found = [[HANDLE, "Star Player", "9002"]];
  expect(await offered("unnamed")).toEqual(found);
  expect(await offered("unnamed")).toEqual([]);
  // A word that is in the name too still finds it.
  for (const term of ["star", "player"]) expect(await offered(term)).toEqual(found);
  await loseName();
  expect(await new PlayerIdentityDirectory(db).get(entryKey.key)).toMatchObject({ toonHandle: HANDLE, displayName: "Star Player" });
  // Nobody's row has a name for it: then there is none to give.
  await db.playerIdentityDirectory.insertOne({ key: "toon:2-S2-1-5550009", toonHandle: "2-S2-1-5550009", searchNames: ["unnamed"], displayName: "Unnamed player" });
  expect(await offered("unnamed")).toEqual([["2-S2-1-5550009", "Unnamed player", null]]);
});

test.each([
  ["the player is met again", () => db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Star", revealedName: "", lastSeen: new Date() } })],
  ["the shared ratings name the player", () => share("Star", "9002")],
  ["a channel entry names the player", () => db.playerChannels.insertOne({ id: "entry", channels: {}, source: "admin", identityKeys: [entryKey.key], displayName: "Star", updatedAt: new Date() })],
])("the words that stood in for a name go once %s", async (_when, name) => {
  await offered("iiii");
  await loseName();
  await name();
  expect(await offered("star")).toEqual([[HANDLE, "Star", "9002"]]);
  for (const term of ["unnamed", "player"]) expect(await offered(term)).toEqual([]);
});

test("a player whom only the shared ratings know is found under the name they have", async () => {
  await db.opponents.deleteMany({});
  await share("Star");
  expect(await offered("star")).toEqual([[HANDLE, "Star", "9001"]]);
});

test.each([
  ["it has one, beside the words of a lost one", NAME, NAME],
  ["it has none", "Unnamed player", BARCODE],
])("what the shared ratings say of a player fills in only a name that was lost (%s)", async (_what, displayName, shown) => {
  await offered("ember");
  await loseName();
  await db.playerIdentityDirectory.updateOne(entryKey, { $set: { displayName } });
  await share(BARCODE, "9002");
  expect(await offered("iiii")).toEqual([[HANDLE, shown, "9002"]]);
  expect(await offered("unnamed")).toEqual([]);
});

test("nothing is written, and no games are read for other names, when the row keeps its name and id", async () => {
  await offered("ember");
  const calls = [jest.spyOn(db.playerIdentityDirectory, "bulkWrite"), jest.spyOn(db.games, "distinct")];
  await serviceWith({ id: "9002", revealedName: NAME }).backfillRevealedNames("u1");
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});
