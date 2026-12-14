"use strict";

const path = require("node:path");
const { createHash } = require("node:crypto");
const { BSON, ObjectId } = require("mongodb");
const { GetObjectCommand } = require("@aws-sdk/client-s3");
const { MATCHABLE_GAME } = require("./communityFingerprints");
const { validGroupLayout } = require("./opponentGroupChanges");
const { _internals: { looksLikeReplay } } = require("./replayFiles");
const { runPythonNdjson } = require("../util/pythonRunner");

/** @typedef {Record<string, any>} Row */
/** @typedef {import("./replayFiles").ReplayFilesService} Store */
/** @typedef {{ target: Row[], candidate: Row[] }} Layouts */
const SCRIPT = path.resolve(__dirname, "../../scripts/control_group_layout.py");
const MAX_BYTES = 2 * 1024 * 1024;
const CACHE_ENTRIES = 64;
const CACHE_TTL_MS = 10 * 60_000;
const MAX_LAYOUT_BYTES = 128 * 1024;
// One parser at a time across the process, even for different signed-in owners.
let busy = false;

/** @param {unknown} race */
function archiveRace(race) {
  return ["Protoss", "Terran", "Zerg"].find(r =>
    typeof race === "string" && [r.toLowerCase(), r[0].toLowerCase()].includes(race.toLowerCase()));
}

/** Replacing a participant or race invalidates the derived observation,
 * even if the game ID and stored file remain the same.
 * @param {unknown} toon @param {unknown} race */
function perspectiveTag(toon, race) {
  const full = archiveRace(race);
  return full && typeof toon === "string" && /^[1-9]\d{0,4}-S2-[1-9]\d{0,4}-[1-9]\d{0,19}$/.test(toon)
    ? createHash("sha256").update(toon + ":" + full).digest("hex") : null;
}

/** @param {any} value @param {unknown} sha256 @param {unknown} toon @param {unknown} race */
function currentFullGroupLayout(value, sha256, toon, race) {
  return value?.version === 1 && typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256)
    && value.sha256 === sha256 && typeof value.perspective === "string"
    && value.perspective === perspectiveTag(toon, race) && validGroupLayout(value, 512);
}

/** @param {Row} value @param {string} sha256 @param {string} perspective */
function storageLayout(value, sha256, perspective) {
  const empty = Number.isInteger(value?.activeSeconds) && value.activeSeconds >= 1 && value.activeSeconds <= 86400
    && value.truncated === false && Array.isArray(value.changes) && !value.changes.length;
  if (!empty && !validGroupLayout(value, 512)) return null;
  const layout = { version: 1, sha256, perspective, ...JSON.parse(encodeLayout(value)) };
  // BSON array keys and non-ASCII strings count against the storage limit.
  // Preserve the earliest changes even for unusually large type lists.
  while (BSON.calculateObjectSize(layout) > MAX_LAYOUT_BYTES) {
    layout.truncated = true;
    layout.changes.length = Math.floor(layout.changes.length * 0.9);
  }
  return layout;
}

/** @param {Row[]} games @param {Set<string>} seen */
function recent(games, seen) {
  const selected = [];
  for (const game of [...games].sort((a, b) => Number(b.date) - Number(a.date))) {
    const { _id } = game;
    const sha = game.replayFile?.sha256;
    const toon = game.opponent?.pulseId;
    if (!(_id instanceof ObjectId || (typeof _id === "string" && _id.length > 0 && _id.length <= 128))
      || typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha) || seen.has(sha)
      || typeof toon !== "string" || !/^\d{1,5}-S2-\d{1,5}-\d{1,20}$/.test(toon)) continue;
    seen.add(sha);
    selected.push({ _id, toon, sha });
    if (selected.length === 2) break;
  }
  return selected;
}

/**
 * Read only the completed object for the server-selected record. The SDK's
 * transformToByteArray buffers an entire response. Enforce the cap even
 * if the store ignores Range or advertises an incorrect Content-Length.
 * @param {Store} store @param {Row} marker @param {AbortSignal} signal
 */
async function readReplay(store, marker, signal) {
  const { sizeBytes, sha256 } = marker.replayFile;
  const response = await store.client.send(new GetObjectCommand({
    Bucket: store.bucket, Key: store.keyFor(marker.userId, marker.gameId),
    Range: `bytes=0-${sizeBytes - 1}`,
  }), { abortSignal: signal });
  const body = /** @type {import("node:stream").Readable|undefined} */ (response.Body);
  if (!body) return null;
  const abort = () => body.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    if (response.ContentLength !== sizeBytes
        || (response.ContentRange && response.ContentRange !== `bytes 0-${sizeBytes - 1}/${sizeBytes}`)
        || (response.Metadata?.sha256 && response.Metadata.sha256 !== sha256)) return null;
    const bytes = Buffer.alloc(sizeBytes);
    let offset = 0;
    for await (const chunk of body) {
      signal.throwIfAborted();
      if ((!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) || chunk.length > sizeBytes - offset) return null;
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return offset === sizeBytes && looksLikeReplay(bytes)
      && createHash("sha256").update(bytes).digest("hex") === sha256 ? bytes : null;
  } finally {
    signal.removeEventListener("abort", abort);
    body.destroy();
  }
}

/** @param {Row} layout */
function encodeLayout(layout) {
  // Never cache replay IDs, names, paths, or arbitrary parser output.
  return JSON.stringify({ activeSeconds: layout.activeSeconds, truncated: layout.truncated,
    changes: layout.changes.map((/** @type {Row} */ row) =>
      ({ atSec: row.atSec, slot: row.slot, action: row.action, types: row.types })) });
}

class ArchivedGroupLayout {
  /**
   * @param {import("mongodb").Collection} games
   * @param {Store|null} replayFiles
   * @param {{run?:typeof runPythonNdjson, readMs?:number}} [opts]
   */
  constructor(games, replayFiles, opts = {}) {
    this.games = games;
    this.store = replayFiles;
    this.run = opts.run ?? runPythonNdjson;
    this.readMs = opts.readMs ?? 3000;
    /** @type {Map<string, {expires:number, json:string}>} */
    this.cache = new Map();
  }

  /** Private worker input only. The caller owns the indexed, live marker
   * lookup and must fence any write against the identical source record.
   * Read and parse the original once even when both perspectives are absent.
   * @param {Row} marker @param {{toon:string,race:string}[]} sides */
  async background(marker, sides) {
    const { sha256, sizeBytes } = marker.replayFile || {};
    const tags = sides.map(side => perspectiveTag(side.toon, side.race));
    if (!this.store || !sides.length || sides.length > 2 || !tags.every(Boolean)
      || new Set(sides.map(side => side.toon)).size !== sides.length
      || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)
      || !Number.isSafeInteger(sizeBytes) || sizeBytes < 4 || sizeBytes > MAX_BYTES) return null;
    if (busy) throw Object.assign(new Error("group_layout_busy"), { code: "group_layout_busy", status: 503 });
    busy = true;
    try {
      const keys = tags.map(tag => ["full", sha256, sizeBytes, tag].join(":"));
      const layouts = keys.map(key => {
        const entry = this.cache.get(key);
        return entry && entry.expires > Date.now() ? JSON.parse(entry.json) : null;
      });
      const need = sides.map((_, i) => i).filter(i => !layouts[i]);
      if (!need.length) return layouts;
      const bytes = await readReplay(this.store, marker, AbortSignal.timeout(this.readMs));
      if (!bytes) return null;
      const result = await this.run({
        script: SCRIPT, args: ["--archive", ...need.flatMap(i => [sides[i].toon, sides[i].race])],
        stdin: bytes, timeoutMs: 5000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
          SC2_PY_ANALYZER_DIR: process.env.SC2_PY_ANALYZER_DIR, PYTHONDONTWRITEBYTECODE: "1" },
      });
      const data = result[0];
      if (result.length !== 1 || !Array.isArray(data) || data.length !== need.length) return null;
      for (const [j, i] of need.entries()) {
        layouts[i] = storageLayout(data[j], sha256, String(tags[i]));
        if (!layouts[i]) return null;
      }
      for (const i of need) {
        if (this.cache.size >= CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value || "");
        this.cache.set(keys[i], { expires: Date.now() + CACHE_TTL_MS, json: JSON.stringify(layouts[i]) });
      }
      return layouts;
    } finally { busy = false; }
  }

  /** @param {Row} game @param {string} race @param {number} deadline */
  async read(game, race, deadline) {
    if (!this.store || deadline <= Date.now()) return null;
    const { _id, toon, sha } = game;
    const variants = [race, race.toLowerCase(), race.toUpperCase(), race[0], race[0].toLowerCase()];
    const filter = {
      _id, ...MATCHABLE_GAME,
      "replayFile.storedAt": { $type: "date" },
      "replayFile.sizeBytes": { $gte: 4, $lte: MAX_BYTES },
      "replayFile.sha256": sha,
      $or: [{ "opponent.pulseId": toon, "opponent.race": { $in: variants } },
        { myToonHandle: toon, myRace: { $in: variants } }],
    };
    // The database, never request data or the cache, supplies the object key.
    const project = { _id: 0, userId: 1, gameId: 1, "replayFile.sizeBytes": 1,
      "replayFile.sha256": 1, "replayFile.storedAt": 1 };
    const marker = await this.games.findOne(filter, { projection: project, maxTimeMS: 1500,
      signal: AbortSignal.timeout(Math.min(1500, Math.max(1, deadline - Date.now()))) });
    const size = marker?.replayFile?.sizeBytes;
    if (!marker || !Number.isSafeInteger(size) || size < 4 || size > MAX_BYTES
      || marker.replayFile.sha256 !== sha || !(marker.replayFile.storedAt instanceof Date)
      || typeof marker.userId !== "string" || !marker.userId
      || typeof marker.gameId !== "string" || !marker.gameId) return null;
    const key = [sha, size, toon, race].join(":");
    const verify = { ...filter, userId: marker.userId, gameId: marker.gameId,
      "replayFile.sizeBytes": size, "replayFile.storedAt": marker.replayFile.storedAt };
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return { verify, layout: JSON.parse(cached.json) };
    const ms = Math.min(this.readMs, deadline - Date.now());
    if (ms <= 0) return null;
    const bytes = await readReplay(this.store, marker, AbortSignal.timeout(ms));
    const timeoutMs = Math.min(5000, deadline - Date.now());
    if (!bytes || timeoutMs <= 0) return null;
    const result = await this.run({
      script: SCRIPT, args: [toon, race], stdin: bytes, timeoutMs,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        SC2_PY_ANALYZER_DIR: process.env.SC2_PY_ANALYZER_DIR, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (result.length !== 1 || !validGroupLayout(result[0])) return null;
    const json = encodeLayout(result[0]);
    if (this.cache.size >= CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value || "");
    this.cache.set(key, { expires: Date.now() + CACHE_TTL_MS, json });
    return { verify, layout: JSON.parse(json) };
  }

  /** Compare only samples already selected by the live matcher. No writes,
   * presigned URLs, re-sync requests or per-game metadata leave this helper.
   * @param {Row[]} targetGames @param {Row[]} candidateGames @param {string} race
   * @returns {Promise<Layouts>}
   */
  async compare(targetGames, candidateGames, race) {
    const full = archiveRace(race);
    /** @type {Layouts} */
    const output = { target: [], candidate: [] };
    if (!full || !this.store) return output;
    if (busy) throw Object.assign(new Error("group_layout_busy"), { code: "group_layout_busy", status: 503 });
    busy = true;
    try {
      const seen = new Set();
      const games = { target: recent(targetGames, seen), candidate: recent(candidateGames, seen) };
      const deadline = Date.now() + 16500;
      const pending = [];
      for (let i = 0; i < 2; i++) {
        for (const side of /** @type {const} */ (["target", "candidate"])) {
          const game = games[side][i];
          if (!game) continue;
          try {
            const result = await this.read(game, full, deadline);
            if (result) pending.push({ side, ...result });
          } catch {
            // An unavailable backup is missing evidence. Store and parser
            // errors can contain private record details and must stay local.
          }
        }
      }
      // A delete, exclusion or object replacement can race a slow parse of
      // either side. Fence every result together just before returning it.
      if (pending.length) {
        try {
          const live = await this.games.find({ $or: pending.map(row => row.verify) }, {
            projection: { _id: 0, "replayFile.sha256": 1 }, maxTimeMS: 1500, signal: AbortSignal.timeout(1500),
          }).toArray();
          const allowed = new Set(live.map(row => row.replayFile?.sha256));
          for (const { side, verify, layout } of pending) {
            if (allowed.has(verify["replayFile.sha256"])) output[side].push(layout);
          }
        } catch { return { target: [], candidate: [] }; }
      }
      return output;
    } finally {
      busy = false;
    }
  }
}

module.exports = { ArchivedGroupLayout, currentFullGroupLayout, perspectiveTag, MAX_BYTES };
