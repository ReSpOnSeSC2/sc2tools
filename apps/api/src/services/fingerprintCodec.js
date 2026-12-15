"use strict";

const { deflateSync, inflateSync } = require("node:zlib");
const { endianness } = require("node:os");
const { newFingerprint } = require("./opponentRaceFingerprint");
const { RECENT_GAMES } = require("./opponentRaceComparison");

// Internal cache format, never a request payload. Bump the version when
// fields, vector layout or the meaning of stored measurements change.
// The manifest checks the two compressed sections as one record.
const MAGIC = 0x53465001; // SFP, version 1
const PREFIX = 16;
const MAX_HEADER = 1024;
const MAX_STORED = 8 * 1024 * 1024;
const MAX_SECTION = 24 * 1024 * 1024;
const LITTLE_ENDIAN = endianness() === "LE";

/** @typedef {{parts:Buffer[], bytes:Buffer, offset:number}} Channels */
/** @typedef {(value:any, writing:boolean, channels?:Channels)=>any} Field */
/** @typedef {Pick<import("./fingerprintIndex").Entry,"pulseId"|"games"|"named"|"revision"|"stamp"> & {paceSamples:ReturnType<typeof newFingerprint>["paceSamples"]}} Header */

/** @returns {never} */
function invalid() {
  throw new Error("fingerprint_profile_invalid");
}

/** Typed schemas are the wire tags. A record is a fixed-length tuple
 * of known fields, so arbitrary replay properties never enter storage
 * and parsed input can never supply an object property name.
 * @param {Record<string,Field>} fields @returns {Field} */
function record(fields) {
  const keys = Object.keys(fields), codecs = Object.values(fields);
  return (value, writing, channels) => {
    if (writing) {
      const tuple = [];
      for (let i = 0; i < keys.length; i++) tuple.push(codecs[i](value[keys[i]], true, channels));
      return tuple;
    }
    if (!Array.isArray(value) || value.length !== keys.length) invalid();
    /** @type {Record<string,any>} */
    const result = {};
    for (let i = 0; i < keys.length; i++) {
      const field = codecs[i](value[i], false, channels);
      if (field !== undefined) result[keys[i]] = field;
    }
    return result;
  };
}

/** @param {Field} field @returns {Field} */
function optional(field) {
  return (value, writing, channels) => value == null ? (writing ? null : undefined) : field(value, writing, channels);
}

/** @param {Field} field @param {number} [limit] @returns {Field} */
function list(field, limit = 4096) {
  return (value, writing, channels) => {
    if (!Array.isArray(value) || value.length > limit) invalid();
    return value.map(item => field(item, writing, channels));
  };
}

/** Alternating keys and values preserve insertion order and numeric slot
 * keys without allocating a second array for every observation.
 * @param {Field} key @param {Field} item @returns {Field} */
function mapOf(key, item) {
  return (value, writing, channels) => {
    if (writing) {
      if (!(value instanceof Map) || value.size > 250_000) invalid();
      const flat = [];
      for (const [k, v] of value) flat.push(key(k, true), item(v, true, channels));
      return flat;
    }
    if (!Array.isArray(value) || value.length % 2 || value.length > 500_000) invalid();
    const result = new Map();
    for (let i = 0; i < value.length; i += 2) {
      result.set(key(value[i], false, channels), item(value[i + 1], false, channels));
    }
    if (result.size * 2 !== value.length) invalid();
    return result;
  };
}

/** @type {Field} */
const text = value => typeof value === "string" ? value : invalid();
/** JSON round-trips finite doubles except signed zero. @type {Field} */
const number = (value, writing) => {
  if (!writing && value === "-0") return -0;
  if (!Number.isFinite(value)) invalid();
  return writing && Object.is(value, -0) ? "-0" : value;
};
/** @type {Field} */
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : invalid();

/** Store typed channels as raw little-endian bytes before the JSON.
 * Avoid decimal conversions and preserve subarray boundaries.
 * @param {Float32ArrayConstructor|Uint32ArrayConstructor} Type
 * @param {number} [length] @returns {Field} */
function typed(Type, length) {
  return (value, writing, channels) => {
    if (!channels) invalid();
    const size = writing ? value.length : value;
    if (!Number.isSafeInteger(size) || size < 0 || size > 49152 || (length !== undefined && size !== length)) invalid();
    if (writing) {
      if (!(value instanceof Type)) invalid();
      const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      channels.parts.push(LITTLE_ENDIAN ? bytes : Buffer.from(bytes).swap32());
      return size;
    }
    const { bytes, offset } = channels;
    channels.offset += size * 4;
    if (channels.offset > bytes.length) invalid();
    const start = bytes.byteOffset + offset;
    return Type === Float32Array ? new Float32Array(bytes.buffer, start, size)
      : new Uint32Array(bytes.buffer, start, size);
  };
}

const shape = newFingerprint();
const numbers = list(number);
const paceSamples = record({ sc2: list(number, 1), events: list(number, 1) });
const histogram = mapOf(text, number);
const layout = mapOf(text, mapOf(count, record({ games: count, times: numbers, timed: optional(count) })));
const routines = record({ samples: histogram, records: mapOf(text, record({
  // One co-occurrence index per matching replay, even on a long career.
  games: count, times: numbers, together: optional(list(count, 1_000_000)),
})) });
const assignmentTiming = record({ measured: count, patterns: mapOf(text, record({
  unitType: text, slots: numbers, gapsMs: numbers, frames: numbers, cameraOrder: numbers, games: count,
})) });
const style = record({
  buildGames: count, matchups: mapOf(text, record({ buildGames: count, steps: histogram, times: histogram, pairs: histogram })),
  commands: histogram, commandGames: count, phases: mapOf(count, record({ games: count, shares: list(mapOf(count, number), 4) })),
});
const opening = record({ seconds: number, events: typed(Float32Array) });
const survey = { layout, routines, assignmentTiming };
const remaining = {
  opening: /** @type {Field} */ ((value, writing, channels) => value === null ? null : opening(value, writing, channels)),
  cameraPairs: typed(Float32Array, shape.cameraPairs.length), cameraMass: number,
  presets: record({ custom: count, default: count, gridLeft: count, usDefault: count }),
  paceSamples, style, games: count, measured: count, timelines: count, truncated: count,
  rhythm: typed(Float32Array, shape.rhythm.length), setup: histogram, order: histogram,
  swaps: histogram, saves: histogram, first: histogram, vector: typed(Float32Array, shape.vector.length),
  counts: typed(Uint32Array, shape.counts.length), rates: mapOf(text, numbers),
};
const sections = {
  survey: record(survey),
  detail: record({
    remaining: record(remaining), recent: list(record({ ...remaining, ...survey }), RECENT_GAMES),
    periods: optional(list(record({ day: number, mmr: number, games: count }))),
  }),
};
const metadata = record({
  pulseId: value => typeof value === "string" && /^\d+-S2-\d+-\d+$/.test(value) ? value : invalid(),
  games: count, named: value => typeof value === "boolean" ? value : invalid(),
  revision: text, stamp: optional(text), paceSamples,
});

/** Copy exact bytes rather than retaining an entire MongoDB or zlib slab.
 * @param {Buffer} bytes */
function detached(bytes) {
  const result = Buffer.allocUnsafeSlow(bytes.length);
  bytes.copy(result);
  return result;
}

/** @param {keyof typeof sections} key @param {unknown} value */
function pack(key, value) {
  const channels = { parts: /** @type {Buffer[]} */ ([]), bytes: Buffer.alloc(0), offset: 0 };
  const json = Buffer.from(JSON.stringify(sections[key](value, true, channels)));
  const size = channels.parts.reduce((n, part) => n + part.length, 0);
  if (4 + size + json.length > MAX_SECTION) invalid();
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(size);
  return detached(deflateSync(Buffer.concat([prefix, ...channels.parts, json]), { level: 1 }));
}

/** @param {keyof typeof sections} key @param {Buffer} bytes */
function unpack(key, bytes) {
  try {
    const data = inflateSync(bytes, { maxOutputLength: MAX_SECTION });
    const size = data.readUInt32BE(0);
    if (size % 4 || size + 4 >= data.length) invalid();
    const channels = { bytes: data.subarray(4, size + 4), parts: [], offset: 0 };
    if (!LITTLE_ENDIAN) channels.bytes.swap32();
    const result = sections[key](JSON.parse(data.toString("utf8", size + 4)), false, channels);
    if (channels.offset !== size) invalid();
    return result;
  } catch {
    return invalid();
  }
}

/** @param {Header} header @param {Buffer} summary @param {Buffer} detail */
function toStorage(header, summary, detail) {
  const info = Buffer.from(JSON.stringify(metadata(header, true)));
  const length = PREFIX + info.length + summary.length + detail.length;
  if (length > MAX_STORED || info.length > MAX_HEADER) invalid();
  const result = Buffer.allocUnsafeSlow(length);
  result.writeUInt32BE(MAGIC, 0);
  result.writeUInt32BE(info.length, 4);
  result.writeUInt32BE(summary.length, 8);
  result.writeUInt32BE(detail.length, 12);
  info.copy(result, PREFIX);
  summary.copy(result, PREFIX + info.length);
  detail.copy(result, PREFIX + info.length + summary.length);
  return result;
}

/** Called only after the store checks the digest. Validate the envelope
 * immediately. Defer bounded inflation until a search needs each section.
 * @param {Buffer} bytes */
function fromStorage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < PREFIX || bytes.length > MAX_STORED || bytes.readUInt32BE(0) !== MAGIC) invalid();
  const headerSize = bytes.readUInt32BE(4), a = bytes.readUInt32BE(8), b = bytes.readUInt32BE(12);
  const start = PREFIX + headerSize;
  if (headerSize > MAX_HEADER || !a || !b || start + a + b !== bytes.length) invalid();
  try {
    const header = /** @type {Header} */ (metadata(JSON.parse(bytes.toString("utf8", PREFIX, start)), false));
    if (!header.games) invalid();
    return { header, summary: detached(bytes.subarray(start, start + a)), detail: detached(bytes.subarray(start + a)) };
  } catch {
    return invalid();
  }
}

module.exports = { pack, unpack, toStorage, fromStorage };
