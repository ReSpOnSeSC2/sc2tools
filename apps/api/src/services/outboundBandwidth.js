"use strict";

const { channel } = require("node:diagnostics_channel");
const clientSockets = channel("net.client.socket");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** @typedef {import("node:net").Socket & {servername?: string}} ClientSocket */
/** @typedef {{sentBytes:number, receivedBytes:number, connections:number}} Counts */
/** @typedef {Map<string, Counts>} Totals */
/** @typedef {{destination:string, written:number, read:number, close:()=>void}} Connection */

// Only these service labels leave the process. Do not export hosts, addresses,
// request paths, MongoDB URIs, or high-cardinality user-controlled strings.
const SERVICES = new Map([
  ["mongodb.net", "MongoDB Atlas"],
  ["cloud.mongodb.com", "Atlas Admin API"],
  ["r2.cloudflarestorage.com", "Cloudflare R2"],
  ["api.cloudflare.com", "Cloudflare API"],
  ["sc2pulse.nephest.com", "SC2Pulse"],
  ["clerk.com", "Clerk"], ["clerk.dev", "Clerk"],
  ["discord.com", "Discord"], ["discord.gg", "Discord"],
  ["gmail.googleapis.com", "Gmail"],
  ["analyticsdata.googleapis.com", "Google Analytics"],
  ["googleapis.com", "Google APIs"], ["youtube.com", "YouTube"],
  ["twitch.tv", "Twitch"], ["kick.com", "Kick"], ["streamlabs.com", "Streamlabs"],
  ["github.com", "GitHub"], ["githubusercontent.com", "GitHub"],
  ["sentry.io", "Sentry"], ["sc2tools.com", "SC2Tools"],
  ["api.render.com", "Render API"], ["onrender.com", "Render services"],
  ["liquipedia.net", "Liquipedia"], ["blizzard.com", "Blizzard"],
]);

/** @param {string} host @param {string} r2Host @param {number|undefined} port */
function destinationFor(host, r2Host, port) {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (r2Host && (name === r2Host || name.endsWith("." + r2Host))) return "Cloudflare R2";
  for (const [suffix, label] of SERVICES) {
    if (name === suffix || name.endsWith("." + suffix)) return label;
  }
  return port === 27017 ? "Other (port 27017)" : "Other";
}

/** @param {Totals} totals @param {string} destination */
function counter(totals, destination) {
  let counts = totals.get(destination);
  if (!counts) {
    counts = { sentBytes: 0, receivedBytes: 0, connections: 0 };
    totals.set(destination, counts);
  }
  return counts;
}

/** @param {Totals} totals */
function summarize(totals) {
  const destinations = Array.from(totals, ([destination, counts]) => ({ destination, ...counts }));
  return {
    sentBytes: destinations.reduce((sum, row) => sum + row.sentBytes, 0),
    receivedBytes: destinations.reduce((sum, row) => sum + row.receivedBytes, 0),
    destinations,
  };
}

// Observe Node's client TCP sockets only. Sampling cumulative counters covers
// pooled MongoDB, HTTPS and fetch clients without wrapping any I/O methods.
class OutboundBandwidth {
  /** @param {{logger: Pick<import("pino").Logger, "info">, r2Endpoint?: string, now?:()=>number}} options */
  constructor({ logger, r2Endpoint, now = Date.now }) {
    this.logger = logger;
    this.now = now;
    this.r2Host = "";
    if (r2Endpoint && URL.canParse(r2Endpoint)) this.r2Host = new URL(r2Endpoint).hostname;
    this.startedAt = this.intervalStart = now();
    /** @type {Map<ClientSocket, Connection>} */
    this.open = new Map();
    /** @type {Totals} */
    this.pending = new Map();
    /** @type {{start:number, totals:Totals}[]} */
    this.history = [];
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.onSocket = this.onSocket.bind(this);
  }

  start() {
    if (this.timer) return;
    this.startedAt = this.intervalStart = this.now();
    this.history = [];
    clientSockets.subscribe(this.onSocket);
    this.timer = setInterval(() => this.flush(), MINUTE);
    this.timer.unref();
  }

  stop() {
    if (!this.timer) return;
    clientSockets.unsubscribe(this.onSocket);
    clearInterval(this.timer);
    this.timer = null;
    this.flush();
    for (const [socket, entry] of this.open) socket.off("close", entry.close);
    this.open.clear();
  }

  /** @param {unknown} message */
  onSocket(message) {
    const socket = /** @type {{socket?:ClientSocket}|null} */ (message)?.socket;
    if (!socket || typeof socket.once !== "function") return;
    let host = "";
    socket.once("lookup", (_err, _address, _family, hostname) => {
      if (typeof hostname === "string") host = hostname;
    });
    socket.once("connect", () => {
      // Some driver/OS combinations report no remotePort even on a live
      // connection. A DNS lookup also distinguishes TCP from local pipes.
      if (!this.timer || this.open.has(socket) || (!host && !socket.remotePort)) return;
      const destination = destinationFor(host || socket.servername || "", this.r2Host, socket.remotePort);
      const close = () => {
        this.sample(socket, entry);
        this.open.delete(socket);
      };
      const entry = { destination, written: 0, read: 0, close };
      counter(this.pending, destination).connections++;
      this.open.set(socket, entry);
      socket.once("close", close);
    });
  }

  /** @param {ClientSocket} socket @param {Connection} entry */
  sample(socket, entry) {
    // A socket's counters may reset as its native handle closes.
    const written = Math.max(entry.written, socket.bytesWritten || 0);
    const read = Math.max(entry.read, socket.bytesRead || 0);
    if (written === entry.written && read === entry.read) return;
    const counts = counter(this.pending, entry.destination);
    counts.sentBytes += written - entry.written;
    counts.receivedBytes += read - entry.read;
    entry.written = written;
    entry.read = read;
  }

  /** @param {number} now */
  collect(now) {
    for (const [socket, entry] of this.open) {
      // MongoDB clears socket listeners after connecting. Always reap
      // destroyed sockets here too, including their last unsampled bytes.
      if (socket.destroyed) {
        socket.off("close", entry.close);
        entry.close();
      } else this.sample(socket, entry);
    }
    while (this.history.length && this.history[0].start < now - HOUR) this.history.shift();
  }

  // Flush each interval exactly once. Dashboard reads never reset the counters.
  flush() {
    const now = this.now();
    this.collect(now);
    const start = this.intervalStart;
    const totals = this.pending;
    this.history.push({ start, totals });
    if (this.history.length > 60) this.history.shift();
    this.intervalStart = now;
    this.pending = new Map();
    if (!totals.size) return;
    this.logger.info({
      intervalStart: new Date(start).toISOString(),
      intervalEnd: new Date(now).toISOString(),
      ...summarize(totals),
    }, "outbound_bandwidth");
  }

  snapshot() {
    const now = this.now();
    this.collect(now);
    /** @type {Totals} */
    const totals = new Map();
    for (const bucket of [...this.history, { totals: this.pending }]) {
      for (const [destination, delta] of bucket.totals) {
        const row = counter(totals, destination);
        row.sentBytes += delta.sentBytes;
        row.receivedBytes += delta.receivedBytes;
        row.connections += delta.connections;
      }
    }
    /** @type {Map<string, number>} */
    const active = new Map();
    for (const { destination } of this.open.values()) {
      counter(totals, destination);
      active.set(destination, (active.get(destination) || 0) + 1);
    }
    const summary = summarize(totals);
    return {
      startedAt: new Date(this.startedAt).toISOString(),
      windowStart: new Date(this.history[0]?.start ?? this.intervalStart).toISOString(),
      measuredAt: new Date(now).toISOString(),
      ...summary,
      destinations: summary.destinations.map(row => ({
        ...row, activeConnections: active.get(row.destination) || 0,
      })),
    };
  }
}

module.exports = { OutboundBandwidth };
