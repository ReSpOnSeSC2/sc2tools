"use strict";

const express = require("express");
const request = require("supertest");
const { buildReplayWatchRouter } = require("../src/routes/replayWatch");

const PC = "0123456789abcdefabcdef01";
const REPLAY = "r-0123456789abcdefabcdef01";

function setup() {
  /** @type {any} */
  const deviceStore = { findOne: jest.fn().mockResolvedValue({ _id: PC }), updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) };
  const emit = jest.fn().mockResolvedValue({ code: "version_missing", build: 12345, path: "untrusted secret" });
  const listDevices = jest.fn().mockResolvedValue([{ deviceId: PC, label: "My PC" }, { deviceId: "offline", label: "Laptop" }]);
  const sockets = [
    { data: { kind: "device", userId: "another-user", deviceId: PC, replayWatchVersion: 1 }, timeout: jest.fn() },
    { data: { kind: "device", userId: "owner", deviceId: PC, replayWatchVersion: 1 }, timeout: () => ({ emitWithAck: emit }) },
  ];
  const app = express();
  app.use(express.json());
  app.use("/queue", buildReplayWatchRouter({
    auth(req, _res, next) {
      req.auth = req.headers.authorization === "device"
        ? { userId: "owner", source: "device", tokenHash: "hashed-device-token" }
        : { userId: "owner", source: "clerk" };
      next();
    },
    io: { in: () => ({ fetchSockets: async () => sockets }) },
    pairings: { listDevices },
    deviceTokens: deviceStore,
  }));
  app.use((/** @type {any} */ error, /** @type {import('express').Request} */ _req, /** @type {import('express').Response} */ res, /** @type {import('express').NextFunction} */ _next) => {
    res.status(error.status || 500).json({ code: error.code });
  });
  return { app, deviceStore, emit };
}

test("dispatches the public replay to exactly one owner-authorized and compatible PC", async () => {
  const { app, deviceStore, emit } = setup();
  const summary = await request(app).get("/queue").expect(200);
  expect(summary.body.devices).toEqual([{ id: PC, label: "My PC", online: true }, { id: "offline", label: "Laptop", online: false }]);
  const response = await request(app).post("/queue")
    .send({ deviceId: PC, action: "open", gameId: REPLAY, handle: "public-owner" }).expect(200);
  expect(deviceStore.findOne.mock.calls[0][0]).toEqual({ userId: "owner", _id: expect.anything(), revokedAt: null });
  expect(emit).toHaveBeenCalledWith("replay-watch:open", { id: expect.stringMatching(/^[a-f0-9]{24}$/), gameId: REPLAY, handle: "public-owner" });
  expect(response.body).toEqual({ code: "version_missing", build: 12345 });
});

test("queues an authorized request without broadcasting it and binds reads and completion to the exact device credential", async () => {
  const { app, deviceStore, emit } = setup();
  await request(app).post("/queue").send({ deviceId: PC, action: "save", gameId: "private-game" }).expect(202);
  expect(emit).not.toHaveBeenCalled();
  expect(deviceStore.updateOne.mock.calls[0][0]).toMatchObject({ userId: "owner", revokedAt: null, $expr: expect.anything() });
  await request(app).get("/queue/next").expect(403);
  deviceStore.findOne.mockResolvedValue({ replayWatchQueue: [{ id: PC, gameId: "private-game", handle: null }] });
  const next = await request(app).get("/queue/next").set("Authorization", "device").expect(200);
  expect(next.body).toEqual({ replay: { id: PC, gameId: "private-game", handle: null } });
  const scope = { userId: "owner", tokenHash: "hashed-device-token", revokedAt: null };
  expect(deviceStore.findOne.mock.calls.at(-1)[0]).toMatchObject(scope);
  await request(app).post("/queue/complete").set("Authorization", "device").send({ id: PC, retry: false }).expect(200);
  expect(deviceStore.updateOne).toHaveBeenLastCalledWith({ ...scope, "replayWatchQueue.id": PC }, [{
    $set: { replayWatchQueue: { $filter: { input: "$replayWatchQueue", cond: { $ne: ["$$this.id", PC] } } } },
  }]);
});

test("rejects a nonpublic ID in the public action and a revoked or foreign device", async () => {
  const { app, deviceStore, emit } = setup();
  await request(app).post("/queue").send({ deviceId: PC, action: "open", gameId: "private-game", handle: "public-owner" }).expect(400);
  deviceStore.findOne.mockResolvedValue(null);
  await request(app).post("/queue").send({ deviceId: PC, action: "open", gameId: "private-game" }).expect(404);
  expect(emit).not.toHaveBeenCalled();
});
