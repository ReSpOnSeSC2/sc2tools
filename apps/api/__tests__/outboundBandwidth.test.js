"use strict";

const { EventEmitter, once } = require("node:events");
const net = require("node:net");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");
const { OutboundBandwidth } = require("../src/services/outboundBandwidth");

const start = Date.parse("2027-01-01T00:00:00Z");

/** @param {OutboundBandwidth} meter @param {string} host @param {number} [port] */
function connect(meter, host, port = 443) {
  const socket = Object.assign(new EventEmitter(), { bytesWritten: 0, bytesRead: 0, remotePort: port });
  meter.onSocket({ socket });
  socket.emit("lookup", null, "192.0.2.1", 4, host);
  socket.emit("connect");
  return socket;
}

describe("client connection bandwidth", () => {
  const logger = { info: jest.fn() };
  let now = start;
  /** @type {OutboundBandwidth} */
  let meter;
  beforeEach(() => {
    now = start;
    logger.info.mockClear();
    meter = new OutboundBandwidth({ now: () => now, logger, r2Endpoint: "https://storage.example.test" });
    meter.start();
  });
  afterEach(() => meter.stop());

  test("real TCP tracks the client side only, through pooled writes and final close", async () => {
    meter.start();
    const server = net.createServer(peer => peer.on("data", () => peer.write("ok")));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = /** @type {net.AddressInfo} */ (server.address());
    const client = net.createConnection({
      port, host: "test.mongodb.net", autoSelectFamily: false,
      lookup: (_host, _options, cb) => cb(null, "127.0.0.1", 4),
    });
    try {
      await once(client, "connect");
      client.write("12345");
      await once(client, "data");
      expect(meter.snapshot().destinations).toEqual([{
        destination: "MongoDB Atlas", sentBytes: 5, receivedBytes: 2, connections: 1, activeConnections: 1,
      }]);
      client.write("123");
      await once(client, "data");
      client.end();
      await once(client, "close");
      expect(meter.snapshot().destinations).toEqual([{
        destination: "MongoDB Atlas", sentBytes: 8, receivedBytes: 4, connections: 1, activeConnections: 0,
      }]);
    } finally {
      client.destroy();
      server.close();
    }
  });

  test("measures pooled database I/O even when the driver removes the socket listeners", async () => {
    const mongo = await MongoMemoryServer.create();
    const client = new MongoClient(mongo.getUri().replace("127.0.0.1", "test.mongodb.net"), {
      autoSelectFamily: false, serverSelectionTimeoutMS: 5000,
      lookup: (_host, _options, cb) => cb(null, "127.0.0.1", 4),
    });
    try {
      await client.connect();
      const collection = client.db("meter").collection("records");
      const size = 64 * 1024;
      await collection.insertOne({ data: Buffer.alloc(size) });
      await collection.findOne({});
      const row = meter.snapshot().destinations.find(r => r.destination === "MongoDB Atlas");
      expect(row?.sentBytes).toBeGreaterThan(size);
      expect(row?.receivedBytes).toBeGreaterThan(size);
      expect(row?.activeConnections).toBeGreaterThan(0);
      await client.close();
      await new Promise(resolve => setImmediate(resolve));
      const closed = meter.snapshot().destinations.find(r => r.destination === "MongoDB Atlas");
      expect(closed?.activeConnections).toBe(0);
      expect(closed?.sentBytes).toBeGreaterThan(size);
    } finally {
      await client.close();
      await mongo.stop();
    }
  });

  test("only fixed labels leave the meter, including for lookalike and custom hosts", () => {
    const hosts = ["Tenant.MongoDB.NET.", "tenant.r2.cloudflarestorage.com", "bucket.storage.example.test",
      "sc2pulse.nephest.com", "privatemongodb.net", "mongodb.net.secret.example"];
    for (const host of hosts) {
      const socket = connect(meter, host);
      socket.bytesWritten = 5;
      socket.emit("close");
    }
    const report = meter.snapshot();
    expect(report.sentBytes).toBe(30);
    expect(report.destinations.map(d => [d.destination, d.connections])).toEqual([
      ["MongoDB Atlas", 1], ["Cloudflare R2", 2], ["SC2Pulse", 1], ["Other", 2],
    ]);
    meter.stop();
    expect(JSON.stringify([report, logger.info.mock.calls])).not.toMatch(/tenant|secret|private|example|192\.0/i);
  });

  test("logs independent minute deltas and never resets on an admin read", () => {
    const socket = connect(meter, "api.twitch.tv");
    socket.bytesWritten = 10;
    socket.bytesRead = 200;
    expect(meter.snapshot()).toEqual(meter.snapshot());
    now += 60_000;
    meter.flush();
    socket.bytesWritten += 33;
    socket.bytesRead += 3;
    expect(meter.snapshot()).toMatchObject({ sentBytes: 43, receivedBytes: 203 });
    now += 10_000;
    meter.stop();
    meter.stop();
    expect(logger.info.mock.calls).toEqual([
      [expect.objectContaining({ intervalStart: new Date(start).toISOString(),
        intervalEnd: new Date(start + 60_000).toISOString(), sentBytes: 10, receivedBytes: 200 }), "outbound_bandwidth"],
      [expect.objectContaining({ intervalStart: new Date(start + 60_000).toISOString(),
        intervalEnd: new Date(now).toISOString(), sentBytes: 33, receivedBytes: 3 }), "outbound_bandwidth"],
    ]);
    expect(socket.listenerCount("close")).toBe(0);
  });

  test("expires old traffic while keeping long-lived connections and new deltas", () => {
    const socket = connect(meter, "test.mongodb.net");
    socket.bytesWritten = 70;
    for (let i = 0; i < 60; i++) {
      now += 60_000;
      meter.flush();
    }
    expect(meter.snapshot().sentBytes).toBe(70);
    now += 60_000;
    socket.bytesWritten += 13;
    meter.flush();
    const report = meter.snapshot();
    expect(report.windowStart).toBe(new Date(start + 60_000).toISOString());
    expect(report.destinations).toEqual([{
      destination: "MongoDB Atlas", sentBytes: 13, receivedBytes: 0, connections: 0, activeConnections: 1,
    }]);
    socket.bytesWritten = 0;
    socket.emit("close");
    expect(meter.snapshot().sentBytes).toBe(13);
    expect(logger.info).toHaveBeenCalledTimes(2);
  });

  test("skips failed dials and local pipes", () => {
    const failed = new EventEmitter();
    meter.onSocket({ socket: failed });
    failed.emit("close");
    connect(meter, "", 0);
    expect(meter.snapshot().destinations).toEqual([]);
  });
});
