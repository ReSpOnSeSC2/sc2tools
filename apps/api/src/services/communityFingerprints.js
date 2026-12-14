"use strict";

const { STATS_GAME_MATCH } = require("../util/gameVisibility");
const { screenVector, centerVectors, screenDistance } = require("./opponentFingerprintScreen");

/** @typedef {Record<string, any>} Row */
/** @typedef {{pulseId:string, name:string|null, pulseCharacterId:string|null, games:Row[]}} Profile */
/** @typedef {{pulseId:string, vector:Float32Array, games:number, named:boolean}} Entry */
/** @typedef {{games:import("mongodb").Collection, communityReports:import("mongodb").Collection}} Database */

const TOON = /^\d+-S2-\d+-\d+$/;
const FINALISTS = 64;
const PROFILE_GAMES = 24;
const REFRESH_MS = 15 * 60_000;
const INDEX_WAIT_MS = 3500;
const MATCHABLE_GAME = Object.freeze({
  ...STATS_GAME_MATCH,
  isResumedFromReplay: { $ne: true },
  matchFormat: { $in: ["1v1", null] },
  playerCount: { $in: [2, null] },
});

// Both perspectives feed the same race-specific character profile. Older
// uploads may carry only the opponent. Never infer a player from a user ID.
const SIDES = [
  { id: "opponent.pulseId", race: "opponent.race", name: "opponent.displayName",
    signature: "opponent.playSignature", facing: "myRace", character: "$opponent.pulseCharacterId" },
  { id: "myToonHandle", race: "myRace", name: "myDisplayName",
    signature: "myPlaySignature", facing: "opponent.race", character: null },
];
/** @typedef {typeof SIDES[number]} Side */
const CHANNELS = [
  "version", "controlGroups.slots", "controlGroups.activeSeconds", "controlGroups.phases",
  "camera.events", "camera.saves", "camera.slots", "camera.screenIntervals",
  "actions.cameraIntervals", "actions.actionIntervals", "actions.flow", "actions.rapidIntervals",
  "actions.targeting.intervals",
];

/** @param {Side} side @param {string[]} races @param {string[]} [toons] */
function filter(side, races, toons) {
  return {
    ...MATCHABLE_GAME,
    userId: { $type: "string", $ne: "" },
    [side.id]: toons ? { $in: toons } : TOON,
    [side.race]: { $in: races },
    [side.signature + ".version"]: { $in: [1, 2, 3] },
    // Reject incompatible legacy transactions before the recent-game cap.
    $nor: [{ [side.signature + ".version"]: 2, $or: [
      { [side.signature + ".controlGroups.slots.stealSet"]: { $gt: 0 } },
      { [side.signature + ".controlGroups.slots.stealAdd"]: { $gt: 0 } },
    ] }],
  };
}

/** @param {Row} game @param {Set<string>} seen */
function remember(game, seen) {
  const id = typeof game.gameId === "string" && game.gameId.trim();
  const sha = game.replayFile?.sha256 || game.playSignatureSha256;
  const hash = typeof sha === "string" && /^[\da-f]{64}$/i.test(sha) && sha.toLowerCase();
  // The two clients can save different bytes and generate different IDs
  // for one match. Require both exact handles and the same replay end time.
  const a = game.myToonHandle, b = game.opponent?.pulseId;
  const time = game.date instanceof Date ? game.date.getTime() : NaN;
  const pair = Number.isFinite(time) && TOON.test(a) && TOON.test(b) && a !== b
    ? "match:" + time + ":" + (a < b ? a + ":" + b : b + ":" + a) : null;
  const duplicate = (id && seen.has("id:" + id)) || (hash && seen.has("sha:" + hash))
    || (pair && seen.has(pair));
  if (id) seen.add("id:" + id);
  if (hash) seen.add("sha:" + hash);
  if (pair) seen.add(pair);
  return !duplicate;
}

/** @param {Row[]} games @param {Set<string>} [seen] */
function distinctGames(games, seen = new Set()) {
  return games.filter((game) => remember(game, seen));
}

/** Prefer a reprocessed copy of the same match over a row with no or older
 * measurements. Keep the original labels on ties. Restore newest-first
 * order for time-sensitive comparisons after deduplication.
 * @param {Row[]} history @param {Row[]} database */
function poolGames(history, database) {
  /** @param {Row} game */
  const quality = (game) => {
    const sig = game.opponent?.playSignature;
    if (!sig) return 0;
    return 8 * sig.version + [sig.controlGroups, sig.actions, sig.camera,
      sig.actions?.pace, sig.actions?.targeting, sig.actions?.flow].filter(Boolean).length;
  };
  const ranked = [...history, ...database].sort((a, b) => quality(b) - quality(a));
  const games = distinctGames(ranked).sort((a, b) => Number(b.date) - Number(a.date));
  const external = new Set(database);
  return { games, usedDatabase: games.some((game) => external.has(game)),
    additional: Math.max(0, games.length - history.length) };
}

/** The first generation measured only basic group habits.
 * @param {Row} signature */
function vectorFor(signature) {
  return screenVector(signature?.version === 1
    ? { version: 2, controlGroups: { slots: signature.controlGroups?.slots } }
    : signature);
}

/** @param {unknown} value @returns {string|null} */
function cleanLabel(value) {
  return typeof value === "string" && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value)
    ? value.trim() || null : null;
}

/** Prefer the most frequently observed value, then the most recent.
 * @param {Row[]} games @param {string} field @param {(value:unknown)=>boolean} [skip] */
function mode(games, field, skip) {
  /** @type {Map<string,number>} */
  const counts = new Map();
  for (const game of games) {
    const value = cleanLabel(game.opponent[field]);
    if (!value || skip?.(value)) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

/** @param {Row[]} games */
function centroid(games) {
  return centerVectors(games.map((game) => vectorFor(game.opponent?.playSignature)).filter((v) => v !== null));
}

/** @param {Database} db @param {string[]} toons */
async function removedProfiles(db, toons) {
  const rows = await db.communityReports.aggregate([
    { $match: { targetType: "opponent", targetId: { $in: toons }, resolvedAt: { $ne: null } } },
    { $sort: { resolvedAt: -1, _id: -1 } },
    { $group: { _id: "$targetId", decision: { $first: "$resolution" } } },
    { $match: { decision: "remove" } },
  ], { maxTimeMS: 2000 }).toArray();
  return new Set(rows.map((row) => row._id));
}

class CommunityFingerprints {
  /** @param {Database} db @param {(value:unknown)=>boolean} isBarcode */
  constructor(db, isBarcode) {
    this.db = db;
    this.isBarcode = isBarcode;
    // One in-flight build per race. Cache only group centroids, never
    // contributor identities, replay samples, names or a previous verdict.
    /** @type {Map<string, {expires:number, entries:Promise<Entry[]>}>} */
    this.index = new Map();
  }

  /** Fetch a bounded recent sample for detailed scoring. Project only
   * observed gameplay, never notes, MMR, user corrections or uploader IDs.
   * @param {string[]} races @param {string[]} toons @param {Set<string>} [faced]
   * @returns {Promise<Profile[]>} */
  async profiles(races, toons, faced) {
    /** @type {Map<string,Row[]>} */
    const results = new Map();
    for (const side of SIDES) {
      const other = side.id === "myToonHandle" ? "$opponent.pulseId" : "$myToonHandle";
      const cursor = this.db.games.aggregate([
        { $match: filter(side, races, toons) },
        { $group: {
          _id: "$" + side.id,
          // Only the query needs this set. A direct opponent in any of
          // its eligible games cannot be the player behind the barcode.
          ...(faced ? { faced: { $addToSet: other } } : {}),
          samples: { $topN: { n: PROFILE_GAMES, sortBy: { date: -1, _id: -1 }, output: {
            _id: "$_id", gameId: "$gameId", date: "$date", playSignatureSha256: "$playSignatureSha256",
            myToonHandle: other,
            replayFile: { sha256: "$replayFile.sha256" }, myRace: "$" + side.facing,
            opponent: {
              pulseId: "$" + side.id, race: "$" + side.race, displayName: "$" + side.name,
              pulseCharacterId: side.character, playSignature: "$" + side.signature,
            },
          } } },
        } },
      ], { maxTimeMS: 4000, batchSize: 8 });
      for await (const row of cursor) {
        if (faced) for (const id of row.faced) {
          if (typeof id === "string" && TOON.test(id)) faced.add(id);
        }
        const samples = results.get(row._id) || [];
        for (const game of row.samples) {
          if (game.gameId && vectorFor(game.opponent.playSignature)) samples.push(game);
        }
        results.set(row._id, samples);
      }
    }
    const profiles = [];
    for (const [pulseId, samples] of results) {
      samples.sort((a, b) => Number(b.date) - Number(a.date));
      const games = poolGames([], samples).games.slice(0, PROFILE_GAMES);
      if (games.length) profiles.push({ pulseId, games, name: mode(games, "displayName", this.isBarcode),
        pulseCharacterId: mode(games, "pulseCharacterId") });
    }
    return profiles;
  }

  /** Sorted streams allow the deduplication set and per-channel counts to
   * be released at the end of each account, even on a long database scan.
   * @param {Side} side @param {string[]} races */
  async *observations(side, races) {
    const projection = {
      _id: 0, gameId: 1, "replayFile.sha256": 1, playSignatureSha256: 1,
      date: 1, myToonHandle: 1, "opponent.pulseId": 1, [side.name]: 1,
      ...Object.fromEntries(CHANNELS.map((path) => [side.signature + "." + path, 1])),
    };
    const self = side.id === "myToonHandle";
    const cursor = this.db.games.find(filter(side, races), {
      // The compound indexes supply character order. Atlas Flex does not
      // support disk spill options on find or aggregation commands.
      projection, maxTimeMS: 120000, batchSize: 512, sort: { [side.id]: 1 },
    });
    for await (const game of cursor) {
      const pulseId = self ? game.myToonHandle : game.opponent?.pulseId;
      const name = cleanLabel(self ? game.myDisplayName : game.opponent?.displayName);
      const vector = vectorFor(self ? game.myPlaySignature : game.opponent?.playSignature);
      if (!vector || !game.gameId || typeof pulseId !== "string" || !TOON.test(pulseId)) continue;
      yield { pulseId, game, vector, named: !!name && !this.isBarcode(name) };
    }
  }

  /**
   * Merge both player positions. Every usable game from every uploader
   * contributes once per character. Missing channels have independent
   * denominators. A barcode can supply the query vector, never a name.
   * @param {string[]} races @returns {Promise<Entry[]>}
   */
  async build(races) {
    const streams = SIDES.map((side) => this.observations(side, races));
    const entries = [];
    try {
      const heads = await Promise.all(streams.map((stream) => stream.next()));
      while (!heads[0].done || !heads[1].done) {
        const first = heads[0].value, second = heads[1].value;
        const row = !second || (first && first.pulseId < second.pulseId) ? first : second;
        if (!row) break;
        const pulseId = row.pulseId;
        const sums = new Float64Array(row.vector.length);
        const counts = new Uint32Array(sums.length);
        const seen = new Set();
        let games = 0, named = false;
        for (let side = 0; side < streams.length; side++) {
          let head = heads[side];
          while (!head.done && head.value.pulseId === pulseId) {
            const observation = head.value;
            named ||= observation.named;
            if (remember(observation.game, seen)) {
              games++;
              const v = observation.vector;
              for (let i = 0; i < v.length; i++) {
                if (v[i] >= 0) { sums[i] += v[i]; counts[i]++; }
              }
            }
            head = await streams[side].next();
          }
          heads[side] = head;
        }
        const vector = Float32Array.from(sums, (sum, i) => counts[i] ? sum / counts[i] : -1);
        entries.push({ pulseId, vector, games, named });
      }
      return entries;
    } finally {
      await Promise.all(streams.map((stream) => stream.return()));
    }
  }

  /** @param {string[]} races */
  entries(races) {
    const key = races[0];
    const cached = this.index.get(key);
    if (cached && cached.expires > Date.now()) return cached.entries;
    const entries = this.build(races);
    this.index.set(key, { expires: Date.now() + REFRESH_MS, entries });
    entries.catch(() => {
      const current = this.index.get(key);
      // Back off on a failed database scan. A temporary error must not
      // trigger one full scan per request.
      if (current?.entries === entries) current.expires = Date.now() + 30_000;
    });
    // Refresh in the background after the first successful build. Every
    // finalist still goes through the live contribution and removal checks.
    return cached ? cached.entries.catch(() => entries) : entries;
  }

  /** @param {string[]} races */
  async readyEntries(races) {
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timeout;
    /** @type {Promise<never>} */
    const deadline = new Promise((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("fingerprint_index_building")), INDEX_WAIT_MS);
    });
    try {
      return await Promise.race([this.entries(races), deadline]);
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * The index only selects candidates. Re-read live eligible contributions
   * and the most recent moderation decision before any score can be used.
   * @param {string[]} races @param {string} pulseId @param {Row[]} target
   */
  async search(races, pulseId, target) {
    if (!TOON.test(pulseId)) return null;
    const faced = new Set(target.map(g => g.myToonHandle).filter(id => typeof id === "string" && TOON.test(id)));
    const pooled = (await this.profiles(races, [pulseId], faced))[0]?.games || [];
    const recent = centroid(poolGames(target, pooled).games);
    if (!recent) return null;
    const entries = await this.readyEntries(races);
    // Once the detailed sample fills up, screen on the entire barcode
    // history too. Always require current eligible evidence before lookup.
    const full = pooled.length === PROFILE_GAMES ? entries.find(row => row.pulseId === pulseId) : null;
    const query = full && full.games > PROFILE_GAMES ? full.vector : recent;
    const { profiles, games, shortlist } = await nearest(entries, query, pulseId, faced);
    const removed = await removedProfiles(this.db, [pulseId, ...shortlist]);
    if (removed.has(pulseId)) return null;
    const eligible = shortlist.filter((id) => !removed.has(id));
    const candidates = eligible.length ? await this.profiles(races, eligible) : [];
    return { profiles, games, pooled, faced, candidates: candidates.filter((p) => p.name) };
  }
}

/** Bound per-request memory independently of the database size. Yield
 * periodically so a large warm index cannot block the live game broker.
 * @param {Entry[]} entries @param {number[]|Float32Array} query
 * @param {string} target @param {Set<string>} faced */
async function nearest(entries, query, target, faced) {
  /** @type {{pulseId:string, distance:number}[]} */
  const best = [];
  let profiles = 0, games = 0;
  for (let i = 0; i < entries.length; i++) {
    if (i && i % 2048 === 0) await new Promise(resolve => setImmediate(resolve));
    const row = entries[i];
    if (!row.named || row.pulseId === target || faced.has(row.pulseId)) continue;
    profiles++;
    games += row.games;
    const distance = screenDistance(query, row.vector);
    if (!Number.isFinite(distance) || (best.length === FINALISTS && distance > best[FINALISTS - 1].distance)) continue;
    let low = 0, high = best.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const order = distance - best[mid].distance || row.pulseId.localeCompare(best[mid].pulseId);
      if (order < 0) high = mid;
      else low = mid + 1;
    }
    if (low < FINALISTS) {
      best.splice(low, 0, { pulseId: row.pulseId, distance });
      if (best.length > FINALISTS) best.pop();
    }
  }
  return { profiles, games, shortlist: best.map(row => row.pulseId) };
}

module.exports = { CommunityFingerprints, MATCHABLE_GAME, distinctGames, poolGames, vectorFor };
