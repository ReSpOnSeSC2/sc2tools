"use strict";

const { createHash } = require("node:crypto");
const { STATS_GAME_MATCH } = require("../util/gameVisibility");
const { BARCODE_OR_BLANK_RE, NO_NAME_RE } = require("../util/barcodeName");
const { screenVector, lowActivityFilter } = require("./opponentFingerprintScreen");
const { newFingerprint, recordFingerprint, finishFingerprint, fingerprint, population,
  incompatiblePace } = require("./opponentRaceFingerprint");
const { crossMatch, RECENT_GAMES } = require("./opponentRaceComparison");
const { identifyRoutines, routineBonus } = require("./opponentRoutines");
const { findAssignmentTiming } = require("./opponentAssignmentTiming");
const { shortQuery, openingSignal, openingContext, adjustOpening } = require("./opponentShortOpening");
const { FingerprintIndex, PackedProfile } = require("./fingerprintIndex");
const { FingerprintScreenCache } = require("./fingerprintScreenCache");
const { orderedFingerprintRows } = require("./fingerprintScan");
const { replayRating, ratingPeriods, replayContextBonus } = require("./opponentReplayContext");
const { facedCharacters } = require("./opponentFacedCharacters");
const { REPORTS, finalists, leaveOut, liveRivals } = require("./fingerprintFinalists");

/** @typedef {Record<string, any>} Row */
/** @typedef {{pulseId:string, name:string|null, pulseCharacterId:string|null, games:Row[], revision:string}} Profile */
/** @typedef {ReturnType<typeof fingerprint>} Fingerprint */
/** @typedef {import("./fingerprintIndex").Entry} Entry */
/** @typedef {{games:import("mongodb").Collection, communityReports:import("mongodb").Collection}} Database */

const TOON = /^\d+-S2-\d+-\d+$/;
// Only supplemental recent-game breakdowns are bounded. Every eligible
// profile gets the same full fingerprint score before this limit applies.
const PROFILE_GAMES = 24;
const INDEX_WAIT_MS = 750;
const RECHECK_WAIT_MS = 3000;
const UPDATE_BATCH = 64;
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
const CHANNELS = ["version", "controlGroups", "actions", "camera", "build.milestones"];

/** MongoDB's hashed keys truncate fractional numbers. Include the
 * precise pace and event times even for same-version replay repairs.
 * @param {Side} side */
function preciseValues(side) {
  const sig = "$" + side.signature;
  const layout = side.id === "myToonHandle" ? "$myFullGroupLayout" : "$opponent.fullGroupLayout";
  /** @param {string} input */
  const decimal = input => ({ $convert: { input, to: "string", onError: null, onNull: null } });
  return [
    decimal(sig + ".actions.pace.apm"), decimal(sig + ".actions.pace.spm"),
    ...[sig + ".controlGroups.unitAssignments.firstAssignment.atSec", sig + ".controlGroups.openingSequence.atSec",
      sig + ".controlGroups.sharedAssignments.firstAtSec", sig + ".camera.slots.firstSaveSec",
      sig + ".camera.slots.firstReturnSec", layout + ".changes.atSec", layout + ".sharedGroups.atSec"]
      .map(input => ({ $cond: [{ $isArray: input }, { $map: { input, in: decimal("$$this") } }, null] })),
  ];
}

/** Use identical inputs for the full stream and its compact recheck.
 * Game IDs, side, participation, archive changes and replay replacements
 * matter even when a maintenance operation does not advance updatedAt.
 * @param {Side} side */
function sourceFields(side) {
  const self = side.id === "myToonHandle";
  const projection = {
    _id: 1, updatedAt: 1, gameId: 1, "replayFile.sha256": 1, playSignatureSha256: 1,
    date: 1, myToonHandle: 1, "opponent.pulseId": 1, [side.name]: 1, [side.race]: 1, [side.facing]: 1,
    isLadderGame: 1, matchFormat: 1, playerCount: 1,
    ...(self ? { myMmr: 1, myMmrSource: 1, myLadderRace: 1 } : { "opponent.mmr": 1, "opponent.mmrSource": 1 }),
    [self ? "myFullGroupLayout" : "opponent.fullGroupLayout"]: 1,
    ...Object.fromEntries(CHANNELS.map(path => [side.signature + "." + path, 1])),
  };
  const fields = Object.fromEntries(Object.keys(projection).map((path, i) => ["f" + i, "$" + path]));
  // Keep the entire 64-bit change marker out of JS number conversions.
  const stamp = { $toString: { $toHashedIndexKey: { side: side.id, ...fields, precise: preciseValues(side) } } };
  const hint = self ? "games_fingerprint_player" : "games_fingerprint_opponent";
  return { projection, stamp, hint };
}

/** Hash a multiset, including duplicate contributions, without depending
 * on MongoDB's order for games with identical sort keys.
 * @param {string[]} tokens */
function profileStamp(tokens) {
  return createHash("sha256").update(tokens.sort().join(",")).digest("base64url");
}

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
    ] }, lowActivityFilter(side.signature)],
  };
}

/** @param {Row} game */
function replayKeys(game) {
  const id = typeof game.gameId === "string" && game.gameId.trim();
  const sha = game.replayFile?.sha256 || game.playSignatureSha256;
  const hash = typeof sha === "string" && /^[\da-f]{64}$/i.test(sha) && sha.toLowerCase();
  // The two clients can save different bytes and generate different IDs
  // for one match. Require both exact handles and the same replay end time.
  const a = game.myToonHandle, b = game.opponent?.pulseId;
  const time = game.date instanceof Date ? game.date.getTime() : NaN;
  const pair = Number.isFinite(time) && TOON.test(a) && TOON.test(b) && a !== b
    ? "match:" + time + ":" + (a < b ? a + ":" + b : b + ":" + a) : null;
  const keys = [];
  if (id) keys.push("id:" + id);
  if (hash) keys.push("sha:" + hash);
  if (pair) keys.push(pair);
  return keys;
}

/** @param {Row} game @param {Set<string>} seen */
function remember(game, seen) {
  const keys = replayKeys(game);
  const duplicate = keys.some(key => seen.has(key));
  for (const key of keys) seen.add(key);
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

/** @param {Row} g */
function verifiedTimeline(g) {
  const { fullGroupLayout, race, pulseId } = g.opponent;
  if (!fullGroupLayout) return null;
  // The archive reader also imports the eligibility filter from this module.
  const { currentFullGroupLayout } = require("./archivedGroupLayout");
  return currentFullGroupLayout(fullGroupLayout, g.replayFile?.sha256, pulseId, race) ? fullGroupLayout : null;
}

/** @param {Row[]} games */
function fromGames(games) {
  return fingerprint(games.map(g => ({
    signature: g.opponent.playSignature, timeline: verifiedTimeline(g), facingRace: g.myRace,
  })));
}

/** @param {Pick<Database, "communityReports">} db @param {string[]} toons */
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
    // Only compressed gameplay aggregates, never contributor identities,
    // raw replay samples, names or a previous verdict.
    this.index = new FingerprintIndex();
    this.screenCache = new FingerprintScreenCache();
    /** @type {import("./fingerprintCatalog").FingerprintCatalog|undefined} */
    this.catalog = undefined;
    // Snapshot identity changes on the first altered profile. A WeakMap
    // cannot keep evicted race data alive. Cache gameplay comparisons
    // alone, never an owner's dossier, selected name or final result.
    /** @type {WeakMap<Entry[],Map<string,Awaited<ReturnType<typeof screenRace>>>>} */
    this.screens = new WeakMap();
  }

  /** Only used to explain an empty barcode search. No contributor or
   * replay information leaves this lookup.
   * @param {string[]} races @param {string} pulseId */
  async hasLowActivity(races, pulseId) {
    if (!TOON.test(pulseId)) return false;
    for (const side of SIDES) {
      const row = await this.db.games.findOne({
        ...MATCHABLE_GAME, [side.id]: pulseId, [side.race]: { $in: races },
        userId: { $type: "string", $ne: "" }, ...lowActivityFilter(side.signature),
      }, { projection: { _id: 1 }, maxTimeMS: 1500 });
      if (row) return true;
    }
    return false;
  }

  /** Fetch a bounded recent sample for detailed scoring. Project only
   * observed gameplay and the caller's own opponent rating, never notes,
   * community ratings, user corrections or uploader IDs.
   * @param {string[]} races @param {string[]} toons @param {Set<string>} [faced]
   * @param {string} [ownerId]
   * @returns {Promise<Profile[]>} */
  async profiles(races, toons, faced, ownerId) {
    /** @type {Map<string,Row[]>} */
    const results = new Map();
    /** @type {Map<string,number[]>} */
    const revisions = new Map();
    /** @type {Map<string,string>} */
    const olderNames = new Map();
    // Both reads are indexed and bounded to the same 24 examples per
    // character. Always merge the opponent side first for stable ties.
    const seats = await Promise.all(SIDES.map(side => {
      const other = side.id === "myToonHandle" ? "$opponent.pulseId" : "$myToonHandle";
      const layout = side.id === "myToonHandle" ? "$myFullGroupLayout" : "$opponent.fullGroupLayout";
      const label = { $convert: { input: "$" + side.name, to: "string", onError: "", onNull: "" } };
      const owned = ownerId && side.id === "opponent.pulseId" ? { $eq: ["$userId", { $literal: ownerId }] } : null;
      return this.db.games.aggregate([
        { $match: filter(side, races, toons) },
        { $group: {
          _id: "$" + side.id,
          rows: { $sum: 1 }, updated: { $max: "$updatedAt" },
          versions: { $sum: "$" + side.signature + ".version" },
          archived: { $sum: { $cond: [layout + ".routineVersion", 2, { $cond: [layout + ".version", 1, 0] }] } },
          // A previously named reference can have 24 recent barcode games.
          // Keep only its newest readable observation as a fallback.
          ...(faced ? {} : { older: { $max: { $cond: [
            { $or: [BARCODE_OR_BLANK_RE, NO_NAME_RE].map(regex => ({ $regexMatch: { input: label, regex } })) },
            null, { date: "$date", label },
          ] } } }),
          // Only the query needs this set. A direct opponent in any of
          // its eligible games cannot be the player behind the barcode.
          ...(faced ? { faced: { $addToSet: other } } : {}),
          samples: { $topN: { n: PROFILE_GAMES, sortBy: { date: -1, _id: -1 }, output: {
            _id: "$_id", gameId: "$gameId", date: "$date", playSignatureSha256: "$playSignatureSha256",
            // Count the caller's evidence in this same sample. No second
            // scan of their library, and no contributor ID in the result.
            ...(owned ? { owned } : {}),
            myToonHandle: other,
            replayFile: { sha256: "$replayFile.sha256" }, myRace: "$" + side.facing,
            opponent: {
              pulseId: "$" + side.id, race: "$" + side.race, displayName: "$" + side.name,
              ...(owned ? { mmr: { $cond: [owned, "$opponent.mmr", null] } } : {}),
              pulseCharacterId: side.character, playSignature: "$" + side.signature,
            },
          } } },
        } },
      ], { maxTimeMS: 6000, batchSize: REPORTS,
        hint: side.id === "myToonHandle" ? "games_fingerprint_player" : "games_fingerprint_opponent" }).toArray();
    }));
    for (const seat of seats) {
      for (const row of seat) {
        const older = cleanLabel(row.older?.label);
        if (older && !this.isBarcode(older)) olderNames.set(row._id, older);
        const rev = revisions.get(row._id) || [0, 0, 0, 0];
        rev[0] += row.rows;
        rev[1] = Math.max(rev[1], Number(row.updated) || 0);
        rev[2] += row.versions;
        rev[3] += row.archived;
        revisions.set(row._id, rev);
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
      if (games.length) profiles.push({ pulseId, games,
        name: mode(games, "displayName", this.isBarcode) || olderNames.get(pulseId) || null,
        pulseCharacterId: mode(games, "pulseCharacterId"), revision: revisions.get(pulseId)?.join("/") || "" });
    }
    return profiles;
  }

  /** Sorted streams allow the deduplication set and per-channel counts to
   * be released at the end of each account, even on a long database scan.
   * @param {Side} side @param {string[]} races @param {string[]|undefined} toons @param {boolean} catalog */
  async *observations(side, races, toons, catalog) {
    const self = side.id === "myToonHandle";
    const { projection, stamp, hint } = sourceFields(side);
    const cursor = orderedFingerprintRows(this.db.games, side, filter(side, races, toons), {
      projection: catalog ? { ...projection, stamp } : projection, maxTimeMS: 120000, batchSize: toons ? 32 : 128,
      hint,
    });
    let scanned = 0;
    for await (const game of cursor) {
      if (++scanned % 32 === 0) await new Promise(resolve => setImmediate(resolve));
      const pulseId = self ? game.myToonHandle : game.opponent?.pulseId;
      const name = cleanLabel(self ? game.myDisplayName : game.opponent?.displayName);
      const signature = self ? game.myPlaySignature : game.opponent?.playSignature;
      const facingRace = self ? game.opponent?.race : game.myRace;
      const vector = vectorFor(signature);
      if (typeof pulseId !== "string" || !TOON.test(pulseId)) continue;
      const timeline = verifiedTimeline(self ? { replayFile: game.replayFile,
        opponent: { pulseId, race: game.myRace, fullGroupLayout: game.myFullGroupLayout } } : game);
      const marker = self ? game.myFullGroupLayout : game.opponent?.fullGroupLayout;
      const archived = marker?.routineVersion ? 2 : Number(!!marker?.version);
      yield { pulseId, game, signature, vector, timeline, facingRace, archived,
        rating: replayRating(game, self), named: !!name && !this.isBarcode(name) };
    }
  }

  /**
   * Merge both player positions. Every usable game from every uploader
   * contributes once per character. Missing channels have independent
   * denominators. A barcode can supply the query vector, never a name.
   * @param {string[]} races @param {string[]} [toons] @param {Set<string>} [omit] @param {boolean} [catalog]
   * @returns {Promise<Entry[]>}
   */
  async streamFingerprints(races, toons, omit, catalog = !toons) {
    const streams = SIDES.map((side) => this.observations(side, races, toons, catalog));
    /** @type {Entry[]} */
    const entries = [];
    /** @param {Entry} entry */
    const append = entry => {
      if (toons) entries.push(entry);
      else {
        const packed = new PackedProfile(entry);
        this.index.reserve(races[0], packed.bytes);
        entries.push(packed);
      }
    };
    try {
      const heads = await Promise.all(streams.map((stream) => stream.next()));
      while (!heads[0].done || !heads[1].done) {
        const first = heads[0].value, second = heads[1].value;
        const row = !second || (first && first.pulseId < second.pulseId) ? first : second;
        if (!row) break;
        const pulseId = row.pulseId;
        const builder = newFingerprint();
        const ratings = [];
        /** @type {{signature:Row,timeline:Row|null,facingRace?:string,time:number}[]} */
        const recent = [];
        // Keep only keys and quality while streaming. If a richer copy
        // arrives later, rebuild that character once without the losers.
        /** @type {Map<string,{id:string,quality:number}>} */
        const seen = new Map();
        const replaced = new Set();
        let stamp = "";
        let rebuild = false;
        const revision = [0, 0, 0, 0];
        let games = 0, named = false;
        for (let side = 0; side < streams.length; side++) {
          const tokens = [];
          let head = heads[side];
          while (!head.done && head.value.pulseId === pulseId) {
            const observation = head.value;
            const { game, signature, timeline, facingRace } = observation;
            // Even incomplete rows are present in the compact database
            // recheck. Include them in its stamp, never in gameplay.
            if (catalog) tokens.push(game.stamp);
            if (!observation.vector || !game.gameId) {
              head = await streams[side].next();
              continue;
            }
            named ||= observation.named;
            revision[0]++;
            revision[1] = Math.max(revision[1], Number(game.updatedAt) || 0);
            revision[2] += signature.version;
            revision[3] += Number(observation.archived);
            const id = String(game._id);
            const keys = replayKeys(game);
            const prior = keys.map(key => seen.get(key)).find(Boolean);
            const quality = (timeline ? 40 : 0) + (timeline?.sharedGroups ? 1 : 0) + 8 * signature.version +
              [signature.controlGroups, signature.actions, signature.camera, signature.actions?.pace,
                signature.actions?.targeting, signature.actions?.flow].filter(Boolean).length;
            const winner = prior || { id, quality };
            if (!omit && prior) {
              if (quality > prior.quality) {
                rebuild = true;
                replaced.add(prior.id);
                Object.assign(prior, { id, quality });
              } else replaced.add(id);
            }
            if (!omit?.has(id)) for (const key of keys) seen.set(key, winner);
            if (!prior && !omit?.has(id)) {
              games++;
              recordFingerprint(builder, signature, observation.vector, timeline, facingRace);
              if (observation.rating) ratings.push(observation.rating);
              const time = Number(game.date) || 0;
              if (recent.length < RECENT_GAMES || time > recent[recent.length - 1].time) {
                recent.push({ time, signature, timeline, facingRace });
                recent.sort((a, b) => b.time - a.time);
                if (recent.length > RECENT_GAMES) recent.pop();
              }
            }
            head = await streams[side].next();
          }
          if (tokens.length) stamp += profileStamp(tokens);
          heads[side] = head;
        }
        if (!games) continue;
        if (rebuild) {
          for (const entry of await this.streamFingerprints(races, [pulseId], replaced, catalog)) append(entry);
          continue;
        }
        const fp = finishFingerprint(builder);
        append({ pulseId, vector: fp.vector, games, named, fingerprint: fp, revision: revision.join("/"),
          ...(catalog ? { stamp } : {}),
          periods: ratingPeriods(ratings),
          recent: named && games > 1 ? recent.map(game => fingerprint([game])) : [] });
      }
      return entries;
    } finally {
      await Promise.all(streams.map((stream) => stream.return()));
    }
  }

  /** Recheck all eligible characters without transferring entire replay
   * analyses. No cached result can be served before both seats finish.
   * @param {string[]} races @param {string[]} [toons] */
  async sourceStamps(races, toons) {
    // Keep full maintenance scans serial. A single character's two
    // independent rechecks can run in parallel, then join in seat order.
    if (toons?.length === 1) {
      const [first, second] = await Promise.all(SIDES.map(side => this.seatStamps(side, races, toons)));
      return first.has(toons[0]) || second.has(toons[0])
        ? new Map([[toons[0], (first.get(toons[0]) || "") + (second.get(toons[0]) || "")]]) : first;
    }
    /** @type {Map<string,string>} */
    const stamps = new Map();
    for (const side of SIDES) {
      await this.seatStamps(side, races, toons, stamps);
    }
    return stamps;
  }

  /** @param {Side} side @param {string[]} races @param {string[]|undefined} toons
   * @param {Map<string,string>} [stamps] */
  async seatStamps(side, races, toons, stamps = new Map()) {
    const { stamp, hint } = sourceFields(side);
    const cursor = orderedFingerprintRows(this.db.games, side, filter(side, races, toons), {
      projection: { _id: 0, toon: "$" + side.id, stamp },
      hint, batchSize: 1024, maxTimeMS: 120000,
    });
    // Keep only the current character's row tokens in memory, as on
    // the initial pass. The seat is encoded in each token.
    let toon = "";
    /** @type {string[]} */
    const tokens = [];
    const flush = () => {
      if (tokens.length) stamps.set(toon, (stamps.get(toon) || "") + profileStamp(tokens));
      tokens.length = 0;
    };
    for await (const row of cursor) {
      if (typeof row.toon !== "string" || !TOON.test(row.toon)) continue;
      if (toon !== row.toon) flush();
      toon = row.toon;
      tokens.push(row.stamp);
    }
    flush();
    return stamps;
  }

  /** @param {string[]} races @param {Map<string,PackedProfile>} [previous] */
  async build(races, previous) {
    if (this.catalog && !previous?.size) {
      const restored = await this.catalog.restore(races[0]);
      if (restored) return restored;
    }
    if (!previous?.size) return this.streamFingerprints(races);
    const stamps = await this.sourceStamps(races);
    for (const [id, row] of previous) {
      if (stamps.get(id) !== row.stamp) previous.delete(id);
    }
    const changed = [...stamps.keys()].filter(id => !previous.has(id));
    // A bulk import is cheaper as a single ordered stream. Release old
    // buffers before refilling, even if another race is queued.
    const full = changed.length > UPDATE_BATCH && changed.length > stamps.size / 3;
    if (full) previous.clear();
    this.index.retained(races[0], previous);
    if (full) return this.streamFingerprints(races);
    const entries = [...previous.values()];
    for (let i = 0; i < changed.length; i += UPDATE_BATCH) {
      const rows = await this.streamFingerprints(races, changed.slice(i, i + UPDATE_BATCH), undefined, true);
      for (const row of rows) {
        const packed = new PackedProfile(row);
        this.index.reserve(races[0], packed.bytes);
        entries.push(packed);
      }
    }
    // Keep tie handling identical to a fresh ordered stream.
    return entries.sort((a, b) => a.pulseId < b.pulseId ? -1 : a.pulseId > b.pulseId ? 1 : 0);
  }

  /** @param {string[]} races */
  entries(races) {
    const promise = this.index.getOrBuild(races[0], previous => this.build(races, previous));
    if (this.catalog) void promise.then(rows => this.catalog?.accepted(races[0], rows), () => {});
    return promise;
  }

  /** @param {string[]} races */
  async readyEntries(races) {
    const prior = this.index.races.get(races[0]);
    const wait = this.catalog || (prior?.ready?.length && prior.expires <= Date.now()) ? RECHECK_WAIT_MS : INDEX_WAIT_MS;
    return this.index.acquire(races[0], this.entries(races), wait);
  }

  /** Verify the entire barcode against both replay seats, including
   * games older than the detailed sample. A new upload can affect this
   * query immediately, even before the background queue catches up.
   * @param {string[]} races @param {string} pulseId */
  async targetProfile(races, pulseId) {
    const row = this.catalog && this.index.races.get(races[0])?.ready?.find(entry => entry.pulseId === pulseId);
    if (row instanceof PackedProfile && row.stamp && (await this.sourceStamps(races, [pulseId])).get(pulseId) === row.stamp) {
      return { pulseId, stamp: row.stamp, ...row.read(row.survey()) };
    }
    return (await this.streamFingerprints(races, [pulseId], undefined, true))[0];
  }

  /** @param {Entry[]} entries @param {Fingerprint} query @param {string} pulseId
   * @param {Set<string>} faced @param {string|undefined} stamp
   * @param {{compiled:number,decoded:number,reused:number}} [metrics] */
  async compare(entries, query, pulseId, faced, stamp, metrics) {
    const key = stamp && [pulseId, stamp, ...[...faced].sort()].join("/");
    let saved = this.screens.get(entries);
    if (!saved) saved = new Map();
    let screen = key ? saved.get(key) : undefined;
    if (metrics) metrics.reused = Number(!!screen);
    if (!screen) screen = await this.screenCache.foreground(() =>
      screenRace(entries, query, pulseId, faced, this.screenCache));
    if (key && entries.length <= 20_000) {
      saved.delete(key);
      saved.set(key, screen);
      // Bound per-process ranking data even for high-cardinality races.
      const limit = Math.min(12, Math.floor(25_000 / Math.max(1, entries.length)));
      if (saved.size > limit) saved.delete(saved.keys().next().value || "");
      this.screens.set(entries, saved);
    }
    // Live checks below can remove a player or replace a rank. Those
    // changes are specific to this request.
    const { coverage, ...result } = screen;
    if (metrics && !metrics.reused) Object.assign(metrics, coverage);
    return { ...result, ranks: new Map(screen.ranks), bonuses: new Map(screen.bonuses),
      paceExcluded: new Set(screen.paceExcluded) };
  }

  /**
   * The index only selects candidates. Re-read live eligible contributions
   * and the most recent moderation decision before any score can be used.
   * @param {string[]} races @param {string} pulseId @param {Row[]} target @param {string} [ownerId]
   */
  async search(races, pulseId, target, ownerId) {
    if (!TOON.test(pulseId)) return null;
    const started = performance.now();
    // Polls can join an in-flight scan without repeatedly downloading
    // the barcode's entire history. Always read the query before scoring.
    const pending = this.index.preparation(races[0]) ? await this.readyEntries(races) : null;
    const faced = new Set(target.map(g => g.myToonHandle).filter(id => typeof id === "string" && TOON.test(id)));
    /** @type {Set<string>} */
    const others = new Set();
    // Read the entire barcode first. Never let an older cached query or a
    // recent-sample limit erase assignments from earlier games. A direct
    // opponent on any race cannot be the barcode, and neither can the caller.
    const [fresh, samples] = await Promise.all([this.targetProfile(races, pulseId),
      this.profiles(races, [pulseId], faced), facedCharacters(this.db.games, MATCHABLE_GAME, pulseId, others, ownerId)]);
    for (const id of faced) others.delete(id);
    const pooled = samples[0]?.games || [];
    const query = fresh?.fingerprint || fromGames(target);
    if (!query.games) return null;
    const prepared = performance.now();
    const entries = pending || await this.readyEntries(races);
    const ready = performance.now();
    const metrics = { compiled: 0, decoded: 0, reused: 0 };
    // The others stay in the pool until every first-pass score is final, so
    // leaving them out cannot change anyone else's score or rarity here.
    const { profiles, games, paceExcluded, frequencies, routines, ranks, shortlist, context, bonuses, matched } =
      leaveOut(await this.compare(entries, query, pulseId, faced, fresh?.stamp, metrics), entries, others);
    for (const id of others) faced.add(id);
    const screened = performance.now();
    const timed = matched && entries.find(entry => entry.pulseId === matched.id);
    const timing = matched && timed ? { profile: timed.fingerprint, evidence: matched.evidence } : null;
    const removed = await removedProfiles(this.db, [pulseId, ...shortlist]);
    if (removed.has(pulseId)) return null;
    const eligible = shortlist.filter(id => !removed.has(id));
    const candidates = eligible.length ? await this.profiles(races, eligible, undefined, ownerId) : [];
    const fetched = performance.now();
    // Verify visibility and revisions in the same query as the recent reports.
    // Never re-download 64 full replay histories on every warm request.
    const selected = new Set(eligible);
    const cache = new Map(entries.filter(row => selected.has(row.pulseId)).map(row => [row.pulseId, row]));
    const histories = new Map();
    const contextBonuses = new Map();
    const changed = [];
    for (const [i, candidate] of candidates.entries()) {
      if (i && i % 8 === 0) await new Promise(resolve => setImmediate(resolve));
      const row = cache.get(candidate.pulseId);
      if (row && row.revision === candidate.revision) {
        const detail = row instanceof PackedProfile ? row.read(row.survey()) : row;
        histories.set(row.pulseId, row === timed && timing ? timing.profile : detail.fingerprint);
        contextBonuses.set(row.pulseId, replayContextBonus(fresh, { pulseId: row.pulseId, periods: detail.periods }));
      }
      else changed.push(candidate.pulseId);
    }
    const confirmed = changed.length ? await this.streamFingerprints(races, changed) : [];
    for (const row of confirmed) {
      if (incompatiblePace(query, row.fingerprint)) {
        paceExcluded.add(row.pulseId);
        ranks.delete(row.pulseId);
        bonuses.delete(row.pulseId);
        continue;
      }
      histories.set(row.pulseId, row.fingerprint);
      contextBonuses.set(row.pulseId, replayContextBonus(fresh, row));
      const value = crossMatch(query, row.fingerprint, row.recent, frequencies);
      if (value !== null) {
        const base = adjustOpening(value, openingSignal(query, row.fingerprint, row.recent), context);
        const bonus = context ? 0 : Math.min(1 - base, routineBonus(query, row.fingerprint, routines));
        bonuses.set(row.pulseId, bonus);
        ranks.set(row.pulseId, base + bonus);
      } else ranks.delete(row.pulseId);
    }
    this.catalog?.afterSearch(races[0], entries);
    const rivals = liveRivals(candidates, histories, shortlist, [ranks, bonuses]);
    // Reference equality also invalidates a cached match if a different
    // contribution set was rebuilt during the visibility/revision check.
    const isTimed = rivals.some(p => histories.get(p.pulseId) === timing?.profile);
    return { profiles, games, pooled, faced, query, frequencies, ranks, histories,
      routines, bonuses, timing: isTimed ? timing : null, paceExcluded, contextBonuses,
      timings: { ...metrics, targetMs: Math.round(prepared - started), indexMs: Math.round(ready - prepared),
        screenMs: Math.round(screened - ready), sampleMs: Math.round(fetched - screened),
        verifyMs: Math.round(performance.now() - fetched) },
      openingSeconds: context ? query.opening?.seconds : undefined,
      candidates: rivals };
  }
}

/** @param {Entry[]} entries @param {Fingerprint} query @param {string} pulseId @param {Set<string>} faced
 * @param {FingerprintScreenCache} cache */
async function screenRace(entries, query, pulseId, faced, cache) {
  const { cohort, profiles, games, paceExcluded } = await screenPace(entries, query, pulseId, faced, cache);
  const surveys = cohort.map(row => row.survey);
  const frequencies = population(surveys);
  const routines = identifyRoutines(query, surveys);
  const { ranks, context, bonuses } = await compareAll(cohort, query, frequencies, routines);
  // The same assignment sequence can move to other group numbers. A
  // unique match can reserve a report even far below the usual cutoff.
  const match = context ? null : findAssignmentTiming(query, surveys);
  const timed = match && cohort.find(row => row.survey === match.profile)?.entry;
  const matched = match && timed ? { id: timed.pulseId, evidence: match.evidence } : null;
  const shortlist = finalists(ranks, matched?.id);
  const compiled = cohort.reduce((n, row) => n + Number(!!row.reader), 0);
  const coverage = { compiled, decoded: cohort.length - compiled };
  return { profiles, games, paceExcluded, frequencies, routines, ranks, shortlist, context, bonuses, matched, coverage };
}

/** Include all screened games in scope totals, but only use compatible
 * profiles to estimate rarity, select routines and rank candidates.
 * @param {Entry[]} entries @param {Fingerprint} query @param {string} pulseId @param {Set<string>} faced
 * @param {FingerprintScreenCache} cache */
async function screenPace(entries, query, pulseId, faced, cache) {
  const paceExcluded = new Set();
  const cohort = [];
  const short = shortQuery(query);
  let games = 0;
  for (const [i, row] of entries.entries()) {
    if (i && i % 32 === 0) await new Promise(resolve => setImmediate(resolve));
    if (!row.named || row.pulseId === pulseId || faced.has(row.pulseId)) continue;
    games += row.games;
    if (incompatiblePace(query, row instanceof PackedProfile ? row : row.fingerprint)) paceExcluded.add(row.pulseId);
    else {
      const reader = !short && row instanceof PackedProfile ? cache.reader(row) : undefined;
      const survey = reader ? reader.survey(query) : row instanceof PackedProfile ? row.survey(query) : row.fingerprint;
      cohort.push({ entry: row, survey, reader });
    }
  }
  return { games, cohort, paceExcluded, profiles: cohort.length + paceExcluded.size };
}

/** All game-derived comparisons run before ordering or requesting names.
 * @param {Awaited<ReturnType<typeof screenPace>>["cohort"]} cohort @param {Fingerprint} query @param {ReturnType<typeof population>} frequencies
 * @param {ReturnType<typeof identifyRoutines>} routines */
async function compareAll(cohort, query, frequencies, routines) {
  /** @type {Map<string,number>} */
  const ranks = new Map();
  /** @type {Map<string,number>} */
  const bonuses = new Map();
  const short = shortQuery(query);
  const openings = new Map();
  // Match synchronously before the next row. Reuse these channel arrays
  // only inside this request, never for a saved result or evidence.
  const scratch = Array.from({ length: RECENT_GAMES + 1 }, newFingerprint);
  for (let i = 0; i < cohort.length; i++) {
    if (i && i % 16 === 0) await new Promise(resolve => setImmediate(resolve));
    const { entry, survey, reader } = cohort[i];
    if (reader) {
      const { fingerprint, recent } = reader.read(survey, scratch);
      const value = crossMatch(query, fingerprint, recent, frequencies);
      if (value !== null) ranks.set(entry.pulseId, value);
      continue;
    }
    const row = entry instanceof PackedProfile ? entry.read(survey) : entry;
    const value = crossMatch(query, row.fingerprint, row.recent, frequencies);
    if (value !== null) ranks.set(entry.pulseId, value);
    if (short && value !== null) openings.set(entry.pulseId, openingSignal(query, row.fingerprint, row.recent));
  }
  const context = openingContext(query, openings.values());
  if (context) for (const [id, value] of ranks) ranks.set(id, adjustOpening(value, openings.get(id), context));
  else if (routines.length) for (const { entry: row, survey } of cohort) {
    const value = ranks.get(row.pulseId);
    if (value == null) continue;
    const bonus = Math.min(1 - value, routineBonus(query, survey, routines));
    if (bonus > 0) {
      bonuses.set(row.pulseId, bonus);
      ranks.set(row.pulseId, value + bonus);
    }
  }
  return { ranks, context, bonuses };
}

module.exports = { CommunityFingerprints, MATCHABLE_GAME, distinctGames, replayKeys, poolGames, vectorFor, removedProfiles, fromGames };
