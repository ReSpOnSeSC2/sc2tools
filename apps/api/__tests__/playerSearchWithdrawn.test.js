// @ts-nocheck
"use strict";

/**
 * The player search: a barcode is not found under another player's name or
 * id any more, and a player whose name had been lost has it back.
 *
 * The player search copies names and ids from the opponents' rows, and reads
 * a row again only once its player is met again. So when the check by exact
 * handle finds that a row had another player's id and name, or SC2Pulse
 * hides an account whose name was known, they go from the search with it.
 * So they do when an upload brings another id.
 *
 * Invariants:
 *   - the handle stays in the search, under its own name and id
 *   - the player whose name and id they are is still found by them
 *   - a name that the handle has from a channel entry stays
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
  for (const name of ["opponents", "games", "playerChannels", "playerIdentityDirectory"]) await db[name].deleteMany({});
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

/** Who the search offers for a term, as [handle, name, id]. */
const offered = async (term) => (await new PlayerIdentityDirectory(db).search(term)).items.map((item) => [item.toonHandle, item.displayName, item.pulseCharacterId]);

describe.each(WAYS)("after %s", (_way, run) => {
  test.each([
    ["the barcode is found as itself", "9001", ["iiii", HANDLE, "9001"]],
    ["the barcode has none where SC2Pulse has nobody with the handle", "", ["iiii", HANDLE]],
  ])("another player's name and id lead to that player alone, and %s", async (_what, id, terms) => {
    const pro = [PROS_HANDLE, NAME, "9002"];
    for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([[HANDLE, NAME, "9002"], pro]);
    await run(serviceWith({ id, revealedName: "" }));
    for (const term of ["ember", "fall", NAME, "9002"]) expect(await offered(term)).toEqual([pro]);
    for (const term of terms) expect(await offered(term)).toEqual([[HANDLE, BARCODE, id || null]]);
  });

  test("a name that SC2Pulse changed is replaced, with the words both have", async () => {
    await offered("ember");
    await run(serviceWith({ id: "9002", revealedName: "Ember Tide" }));
    expect(await offered("ember")).toEqual([[HANDLE, "Ember Tide", "9002"], [PROS_HANDLE, NAME, "9002"]]);
    expect(await offered("fall")).toEqual([[PROS_HANDLE, NAME, "9002"]]);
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

  test("a readable player whom SC2Pulse hides by now is not found under the name it gave before", async () => {
    await db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Nimbus" } });
    await offered("ember");
    await run(serviceWith(null, { mmr: 4000, region: "EU", revealedName: "" }));
    expect(await offered("ember")).toEqual([[PROS_HANDLE, NAME, "9002"]]);
    expect(await offered("nimbus")).toEqual([[HANDLE, "Nimbus", "9002"]]);
  });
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
  // An older game than the one the search knows, so that it does not read the row again by itself.
  const game = { pulseId: HANDLE, toonHandle: HANDLE, displayName: BARCODE, race: "T", gameId: "g1", playedAt: new Date("2026-11-30"), pulseCharacterId: "9001", pulseLookupAttempted: false };
  const upload = (method) => serviceWith(null)[method]("u1", { ...game, result: "Victory" });

  test.each(["recordGame", "refreshMetadata"])("the name and the id it replaces lead to their own player alone (%s)", async (method) => {
    await offered("ember");
    await upload(method);
    for (const term of ["ember", "9002"]) expect(await offered(term)).toEqual([[PROS_HANDLE, NAME, "9002"]]);
    for (const term of ["iiii", HANDLE, "9001"]) expect(await offered(term)).toEqual([[HANDLE, BARCODE, "9001"]]);
  });

  test.each(["recordGame", "refreshMetadata"])("the game is kept also when the search cannot be written (%s)", async (method) => {
    await offered("ember");
    jest.spyOn(db.playerIdentityDirectory, "bulkWrite").mockRejectedValueOnce(new Error("timed out"));
    expect(await upload(method)).toMatchObject({ upgraded: true });
    expect(await db.opponents.findOne({ userId: "u1" })).toMatchObject({ pulseCharacterId: "9001", revealedName: "" });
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

test("an entry that had lost its name has it back from the newest meeting, when it is looked for", async () => {
  await db.opponents.insertOne({ userId: "u3", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: "Older", lastSeen: new Date("2026-11-01") });
  await db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Star Player", revealedName: "" } });
  await offered("star");
  // As the release before this one left it.
  const nameless = { $set: { displayName: "Unnamed player" }, $addToSet: { searchNames: { $each: ["unnamed player", "unnamed", "player"] } } };
  await db.playerIdentityDirectory.updateOne({ key: `toon:${HANDLE}` }, nameless);
  const found = [[HANDLE, "Star Player", "9002"]];
  expect(await offered("unnamed")).toEqual(found);
  expect(await offered("unnamed")).toEqual([]);
  // A word that is in the name too still finds it.
  for (const term of ["star", "player"]) expect(await offered(term)).toEqual(found);
  await db.playerIdentityDirectory.updateOne({ key: `toon:${HANDLE}` }, nameless);
  expect(await new PlayerIdentityDirectory(db).get(`toon:${HANDLE}`)).toMatchObject({ toonHandle: HANDLE, displayName: "Star Player" });
  // Nobody's row has a name for it: then there is none to give.
  await db.playerIdentityDirectory.insertOne({ key: "toon:2-S2-1-5550009", toonHandle: "2-S2-1-5550009", searchNames: ["unnamed"], displayName: "Unnamed player" });
  expect(await offered("unnamed")).toEqual([["2-S2-1-5550009", "Unnamed player", null]]);
});

test("nothing is written when the row keeps its name and id", async () => {
  await offered("ember");
  const write = jest.spyOn(db.playerIdentityDirectory, "bulkWrite");
  await serviceWith({ id: "9002", revealedName: NAME }).backfillRevealedNames("u1");
  expect(write).not.toHaveBeenCalled();
});
