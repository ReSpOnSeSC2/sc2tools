// @ts-nocheck
"use strict";

/**
 * Whatever happened before, a barcode ends up with its own id, rating and name.
 *
 * Random histories against a known truth. Two users meet the same few
 * barcodes. Their uploads bring the right SC2Pulse id, another player's or
 * none. SC2Pulse is down, busy or unreadable at times, players appear on it
 * and get a pro profile, time passes, and the passes and the admin's Retry
 * come in any order. Then SC2Pulse is back, a day goes by and the scheduled
 * passes run once. The seeds fix the histories, so a failure repeats.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentsService } = require("../src/services/opponents");
const { PulseDirectoryService } = require("../src/services/pulseDirectory");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { buildPulseResolver } = require("../src/services/pulseResolver");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const USERS = ["u1", "u2"];
const STEPS = 60;
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

let mongo;
let db;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "opponent_character_histories_test" });
  await db.users.insertMany(USERS.map((userId) => ({ userId, clerkUserId: `clerk-${userId}` })));
});
afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  for (const name of ["opponents", "games", "pulseAccounts", "pulseCharacterLinks"]) await db[name].deleteMany({});
});

/** Numbers from 0 to 1 that are the same for the same seed (mulberry32). */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The truth: five barcodes, and what SC2Pulse would say of them. ``history`` is what happened so far. */
function worldOf(seed) {
  const random = randomFrom(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (share) => random() < share;
  const players = [1, 2, 3, 4, 5].map((n) => ({
    battlenetId: 5550000 + n, handle: `2-S2-1-555000${n}`, id: String(9000 + n), name: pick(["IIIIIIIIIIII", "lIlIlIlI"]),
    rating: 3000 + n * 100, replayRating: 2000 + n * 100, isRanked: chance(0.6), isKnown: chance(0.7),
    nickname: chance(0.5) ? `Talonveil${n}` : "", isWithheld: chance(0.2),
  }));
  return { players, pick, chance, weather: "up", games: 0, history: [] };
}
const memberOf = (player) => ({
  character: { id: Number(player.id), realm: 1, region: "EU", battlenetId: player.battlenetId, name: `${player.name}#7` },
  account: { id: 70000 + player.battlenetId, battleTag: "Owner#1234", hidden: player.isWithheld },
  raceGames: { TERRAN: 200 },
  ...(player.nickname ? { proId: 5, proNickname: player.nickname } : {}),
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const WEATHER = {
  down: () => new Response("", { status: 503 }),
  busy: () => new Response("", { status: 429, headers: { "retry-after": "120" } }),
  unreadable: () => new Response("<html></html>"),
};
/** SC2Pulse's HTTP answers in this world. */
function sc2pulse(world) {
  const known = () => world.players.filter((player) => player.isKnown);
  return async (url) => {
    if (WEATHER[world.weather]) return WEATHER[world.weather]();
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/season/list/all")) return json([{ battlenetId: 60, region: "EU" }]);
    if (pathname.endsWith("/group/character/full")) {
      const found = known().filter((player) => searchParams.get("toonHandle").split(",").includes(player.handle));
      if (found.length > 0) return json(found.map((player) => ({ members: memberOf(player), totalGamesPlayed: 200 })));
      return json({ title: "Not Found", status: 404, detail: "Flattened character group is empty" }, 404);
    }
    if (pathname.endsWith("/group/team")) {
      const found = world.players.filter((player) => player.isRanked && searchParams.getAll("characterId").includes(player.id));
      return json(found.map((player) => ({ id: 1, rating: player.rating, region: "EU", lastPlayed: "2026-12-30T10:00:00Z", members: [memberOf(player)] })));
    }
    // A search by profile link finds the one character, a search by bare handle nobody.
    if (pathname.endsWith("/character/search")) {
      return json(known().filter((player) => searchParams.get("term").endsWith(`/profile/2/1/${player.battlenetId}`)).map((player) => ({ members: memberOf(player) })));
    }
    throw new Error(`unexpected url: ${url}`);
  };
}
/** The service as a process has it that just started: it remembers nothing. */
function serviceIn(world) {
  const pulseDirectory = new PulseDirectoryService(db);
  const fetchImpl = sc2pulse(world);
  return new OpponentsService(db, Buffer.alloc(32, 1), {
    pulseDirectory, logger, pulseMmr: new PulseMmrService({ fetchImpl }),
    pulseResolver: buildPulseResolver({ fetchImpl, directory: pulseDirectory }),
  });
}
/** Every stored date gets older. */
async function timePasses(ms) {
  for (const name of ["opponents", "pulseAccounts"]) {
    for (const row of await db[name].find({}).toArray()) {
      const dates = Object.entries(row).filter(([, value]) => value instanceof Date);
      await db[name].updateOne({ _id: row._id }, { $set: Object.fromEntries(dates.map(([key, date]) => [key, new Date(date - ms)])) });
    }
  }
}

/** An uploaded game of a player: with the right id, somebody else's, or none. */
function uploadOf({ pick, chance, players }, player, gameId) {
  const id = chance(0.4) ? undefined : chance(0.5) ? player.id : pick(players).id;
  return {
    pulseId: player.handle, toonHandle: player.handle, displayName: player.name, race: "T", gameId, playedAt: new Date(),
    ...(id ? { pulseCharacterId: id } : {}),
    ...(chance(0.3) ? { mmr: player.replayRating } : {}),
    ...(chance(0.3) ? { pulseLookupAttempted: chance(0.5) } : {}),
  };
}
const EVENTS = {
  async "new game"(world, service) {
    const userId = world.pick(USERS);
    const game = uploadOf(world, world.pick(world.players), `g${world.games += 1}`);
    const { pulseId, displayName, pulseCharacterId } = game;
    await db.games.insertOne({ userId, gameId: game.gameId, date: new Date(), opponent: { pulseId, displayName, ...(pulseCharacterId ? { pulseCharacterId } : {}) } });
    await service.recordGame(userId, { ...game, result: "Victory" });
    return `${userId} ${pulseId} ${pulseCharacterId}`;
  },
  async "game sent again"(world, service) {
    const stored = world.pick(await db.games.find({}).sort({ _id: 1 }).toArray());
    if (!stored) return "";
    const game = uploadOf(world, world.players.find((player) => player.handle === stored.opponent.pulseId), stored.gameId);
    if (game.pulseCharacterId) await db.games.updateOne({ _id: stored._id }, { $set: { "opponent.pulseCharacterId": game.pulseCharacterId } });
    await service.refreshMetadata(stored.userId, game);
    return `${stored.userId} ${game.pulseId} ${game.pulseCharacterId}`;
  },
  "daily pass": async ({ pick }, service) => JSON.stringify(await service.backfillRevealedNames(pick(USERS), { limit: pick([1, 2, 5]) })),
  "sweep": async ({ pick }, service) => JSON.stringify(await service.backfillPulseCharacterId(pick(USERS), { limit: pick([1, 2, 5]) })),
  "retry": async ({ pick, players }, service) => JSON.stringify(await service.retryPulseResolution(pick(USERS), pick(players).handle)),
  async "SC2Pulse"(world) { return (world.weather = world.pick(["up", "up", "up", ...Object.keys(WEATHER)])); },
  async "player appears"({ pick, players }) { const player = pick(players); player.isKnown = true; return player.handle; },
  async "pro profile"({ pick, players }) { const player = pick(players); player.nickname = player.nickname ? "" : `Emberfall${player.id}`; return `${player.handle} ${player.nickname}`; },
  async "hours pass"({ pick }) { const hours = pick([1, 7, 24, 72, 31 * 24]); await timePasses(hours * HOUR_MS); return hours; },
};
const COMMON = ["new game", "new game", "new game", "game sent again", "daily pass", "sweep"];

/** What is wrong with a stored row and its games, in words. */
async function wrongWith(row, players) {
  const player = players.find(({ handle }) => handle === row.pulseId);
  const { isKnown, isRanked, isWithheld, rating, replayRating } = player;
  const own = { id: isKnown ? player.id : "", name: isKnown && !isWithheld ? player.nickname : "" };
  const ratings = isKnown && isRanked ? [rating] : [undefined, null, replayRating];
  const games = await db.games.find({ userId: row.userId, "opponent.pulseId": row.pulseId }).toArray();
  return [
    (row.pulseCharacterId || "") !== own.id && `id ${row.pulseCharacterId}, not ${own.id}`,
    (row.revealedName || "") !== own.name && `name ${row.revealedName}, not ${own.name}`,
    !ratings.includes(row.mmr) && `rating ${row.mmr}, not ${ratings}`,
    ...games.map(({ gameId, opponent: { pulseCharacterId: id } }) => id !== undefined && id !== own.id && `game ${gameId} has ${id}, not ${own.id}`),
  ].filter(Boolean).map((text) => `${row.userId} ${row.pulseId}: ${text}`);
}

test.each(Array.from({ length: 20 }, (_, i) => i + 1))("history %i ends with every barcode's own id, rating and name", async (seed) => {
  const world = worldOf(seed);
  let service = serviceIn(world);
  for (let step = 0; step < STEPS; step += 1) {
    const event = world.pick([...COMMON, ...Object.keys(EVENTS)]);
    world.history.push(`${event}: ${await EVENTS[event](world, service)}`);
    // Time and news find a new process, which a deploy would be too.
    if (!COMMON.includes(event)) service = serviceIn(world);
  }
  world.weather = "up";
  await timePasses(DAY_MS + HOUR_MS);
  service = serviceIn(world);
  for (const userId of USERS) {
    await service.backfillPulseCharacterId(userId, { limit: 50 });
    await service.backfillRevealedNames(userId, { limit: 50 });
  }
  const rows = await db.opponents.find({}).toArray();
  expect(rows.length).toBeGreaterThan(0);
  const wrong = (await Promise.all(rows.map((row) => wrongWith(row, world.players)))).flat();
  expect({ wrong, history: wrong.length > 0 ? world.history : [] }).toEqual({ wrong: [], history: [] });
});
