"use strict";

/** @typedef {Record<string,any>} Row */
/** @typedef {{id:string,race:string}} Seat */
/** @typedef {{projection:Row,hint:string,batchSize:number,maxTimeMS:number}} Options */

/** MongoDB versions use different codes, and some wrappers keep only the message.
 * @param {unknown} error */
function isSortMemoryLimit(error) {
  const err = /** @type {{code?:number, codeName?:string, message?:string}|null} */ (error);
  return err?.code === 292 || err?.code === 16819 || err?.codeName === "QueryExceededMemoryLimitNoDiskUseAllowed"
    || /sort exceeded memory limit|sort operation used more than the maximum/i.test(err?.message || "");
}

/**
 * The partial indexes lead with race, then character and descending date.
 * Two independent $in predicates can make MongoDB sort the fetched games
 * before projecting them, exhausting Atlas Flex's 32 MiB sort budget. Give
 * each race spelling an equality prefix so Mongo can merge ordered scans.
 * Explicit tie keys keep full, incremental and single-character reads in
 * the same order when one character has played under several spellings.
 *
 * @param {import("mongodb").Collection} games @param {Seat} seat
 * @param {Row} match @param {Options} options
 * @returns {AsyncGenerator<Row>}
 */
async function* orderedFingerprintRows(games, { id, race }, match, options) {
  const { [race]: variants, [id]: characters, ...eligible } = match;
  const aliases = [...new Set(/** @type {string[]} */ (variants.$in))].sort();
  if (!aliases.length) return;
  const branches = aliases.map(alias => ({ [race]: alias, [id]: characters }));
  const query = { ...eligible, ...(branches.length === 1 ? branches[0] : { $or: branches }) };
  let started = false;
  try {
    for await (const row of games.find(query, { ...options, sort: { [id]: 1, [race]: 1, date: -1 } })) {
      started = true;
      yield row;
    }
  } catch (error) {
    // A planner change can still select a blocking sort. Never restart a
    // partially consumed stream or hide unrelated read/connection failures.
    if (started || !isSortMemoryLimit(error)) throw error;
    yield* mergeAliases(games, { id, race }, match, aliases, options);
  }
}

/**
 * Only on a failed first read, request the exact index order for each
 * spelling. Split the existing batch budget and hold one head per cursor.
 * Character IDs are ASCII. For equal IDs, drain aliases in binary order,
 * preserving the descending dates within each alias.
 * @param {import("mongodb").Collection} games @param {Seat} seat
 * @param {Row} match @param {string[]} aliases @param {Options} options
 * @returns {AsyncGenerator<Row>}
 */
async function* mergeAliases(games, { id, race }, match, aliases, options) {
  const batchSize = Math.max(1, Math.floor(options.batchSize / aliases.length));
  const cursors = aliases.map(alias => games.find({ ...match, [race]: alias }, {
    ...options, batchSize, sort: { [race]: 1, [id]: 1, date: -1 },
  }));
  /** @param {Row} row */
  const key = row => options.projection.toon ? row.toon
    : id === "myToonHandle" ? row.myToonHandle : row.opponent?.pulseId;
  try {
    /** @type {(Row|null)[]} */
    const heads = [];
    for (const cursor of cursors) heads.push(await cursor.next());
    for (;;) {
      let first = -1, next = null;
      for (let i = 0; i < heads.length; i++) {
        const row = heads[i];
        if (row && (!next || key(row) < key(next))) {
          first = i;
          next = row;
        }
      }
      if (!next) return;
      yield next;
      heads[first] = await cursors[first].next();
    }
  } finally {
    await Promise.all(cursors.map(cursor => cursor.close()));
  }
}

module.exports = { orderedFingerprintRows, isSortMemoryLimit };
