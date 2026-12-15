// @ts-nocheck
"use strict";

const express = require("express");
const request = require("supertest");

const { buildOpponentsRouter } = require("../src/routes/opponents");

describe("GET /opponents/:pulseId analyzer scope", () => {
  test("forwards every parsed filter to the profile service", async () => {
    const get = jest.fn(async () => ({ games: [], totals: { total: 0 } }));
    const auth = (req, _res, next) => {
      req.auth = { userId: "route-filter-user" };
      next();
    };
    const app = express();
    app.use(buildOpponentsRouter({ opponents: { get }, auth }));

    const res = await request(app).get(
      "/opponents/opp-1"
      + "?since=2026-07-01T00%3A00%3A00.000Z"
      + "&map_pool=ladder&game_size=1v1"
      + "&opp_race=T&exclude_too_short=true&mergeLinked=1",
    );

    expect(res.status).toBe(200);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(
      "route-filter-user",
      "opp-1",
      {
        filters: expect.objectContaining({
          since: new Date("2026-07-01T00:00:00.000Z"),
          mapPool: "ladder",
          gameSize: "1v1",
          oppRace: "T",
          excludeTooShort: true,
        }),
        mergeLinked: true,
      },
    );
  });
});

function layoutRoute(findCandidates) {
  const auth = (req, res, next) => {
    const userId = req.get("x-test-user");
    if (!userId) return res.sendStatus(401);
    req.auth = { userId };
    next();
  };
  const app = express();
  app.use(buildOpponentsRouter({
    opponents: {}, auth, identityMatcher: findCandidates ? { findCandidates } : undefined,
  }));
  return app;
}

describe("GET /opponents/:pulseId/identity-layout", () => {
  const path = "/opponents/barcode%2Ftarget/identity-layout";
  const url = path + "?candidate=1-S2-1-123";
  const payload = { status: "layout", targetId: "barcode/target", candidateId: "1-S2-1-123", changes: [] };
  const get = (app, address = url, user = "owner") => request(app).get(address).set("x-test-user", user);

  test("requires authentication and checks the selected pair only in the caller's history", async () => {
    const findCandidates = jest.fn(async () => payload);
    const app = layoutRoute(findCandidates);
    await request(app).get(url).expect(401);
    const res = await get(app, url + "&live=1&userId=other&limit=3&gameId=private&race=Z").expect(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body).toEqual(payload);
    expect(findCandidates).toHaveBeenCalledTimes(1);
    expect(findCandidates).toHaveBeenCalledWith("owner", "barcode/target", { layoutFor: "1-S2-1-123" });
  });

  test("passes explicit alias mode when rechecking a selected layout and rejects live alias requests", async () => {
    const findCandidates = jest.fn(async () => payload);
    const app = layoutRoute(findCandidates);
    await get(app, url + "&aliases=1&userId=other").expect(200, payload);
    expect(findCandidates).toHaveBeenCalledWith("owner", "barcode/target", { layoutFor: "1-S2-1-123", aliases: true });
    await get(app, url + "&aliases=1&live=1").expect(400);
    expect(findCandidates).toHaveBeenCalledTimes(1);
  });

  test.each(["", "?candidate=", "?candidate=%20", "?candidate=%20abc", "?candidate=a&candidate=b",
    "?candidate=" + "a".repeat(129)])("rejects invalid candidates before matching (%s)", async query => {
    const match = jest.fn();
    await get(layoutRoute(match), path + query).expect(400, { error: { code: "invalid_candidate" } });
    expect(match).not.toHaveBeenCalled();
  });

  test.each([null, { status: "not_eligible" }, { status: "ready", candidates: ["private"] }])(
    "unavailable or non-owned pair leaks no search result (%j)", async result => {
      const res = await get(layoutRoute(async () => result)).expect(404, { error: { code: "layout_unavailable" } });
      expect(res.headers["cache-control"]).toBe("private, no-store");
    },
  );

  test("distinguishes missing configuration and temporary contention from absent evidence", async () => {
    await get(layoutRoute()).expect(503, { error: { code: "feature_unavailable" } });
    const busy = async () => { throw Object.assign(new Error("busy"), { code: "group_layout_busy", status: 503 }); };
    const res = await get(layoutRoute(busy)).expect(503, { error: { code: "group_layout_busy" } });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  test("limits backup reads per authenticated owner, independent of candidate and target", async () => {
    const match = jest.fn(async () => payload);
    const app = layoutRoute(match);
    for (let n = 0; n < 5; n++) await get(app).expect(200);
    const blocked = await get(app, "/opponents/other/identity-layout?candidate=2").expect(429);
    expect(blocked.body).toEqual({ error: { code: "rate_limited" } });
    expect(blocked.headers["cache-control"]).toBe("private, no-store");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    await get(app, url, "another-owner").expect(200);
    expect(match).toHaveBeenCalledTimes(6);
  });
});

function candidateRoute(findCandidates, liveGameBroker) {
  const auth = (req, _res, next) => {
    req.auth = { userId: "identity-owner" };
    next();
  };
  const app = express();
  app.use(buildOpponentsRouter({
    opponents: {}, auth, liveGameBroker, identityMatcher: findCandidates ? { findCandidates } : undefined,
  }));
  return app;
}

describe("GET /opponents/:pulseId/identity-candidates", () => {
  test("a disconnected dossier can rejoin only its own unfinished comparison", async () => {
    let release, disconnect, entered, closed;
    const started = new Promise(resolve => { entered = resolve; });
    const finished = new Promise(resolve => { release = resolve; });
    const lost = new Promise(resolve => { closed = resolve; });
    const payload = { status: "ready", candidates: [{ name: "Current" }] };
    const match = jest.fn(async () => { entered(); await finished; return payload; });
    const app = express();
    app.use((req, res, next) => {
      if (!disconnect) {
        disconnect = () => res.destroy();
        res.once("close", closed);
      }
      next();
    });
    app.use(layoutRoute(match));
    const path = "/opponents/target/identity-candidates";
    const get = (url, user = "owner") => request(app).get(url).set("x-test-user", user);
    const original = get(path).then(() => false, () => true);
    await started;
    disconnect();
    await lost;
    expect(await original).toBe(true);
    try {
      await request(app).get(path).expect(401);
      await get(path, "other").expect(503);
      await get(path + "?limit=1").expect(503);
      await get(path + "?aliases=1").expect(503);
      await get("/opponents/other/identity-candidates").expect(503);
      await get("/opponents/target/identity-layout?candidate=1").expect(503);
      // Wait for the replacement to be admitted before settling the
      // original computation. A second attached reader stays bounded.
      let accepted;
      const admitted = new Promise(resolve => { accepted = resolve; });
      const retry = express();
      retry.use((req, res, next) => { next(); setImmediate(accepted); });
      retry.use(app);
      const joined = request(retry).get(path).set("x-test-user", "owner").then(res => res);
      await admitted;
      await get(path).expect(503);
      release();
      const result = await joined;
      expect(result.status).toBe(200);
      expect(result.body).toEqual(payload);
      expect(result.headers["cache-control"]).toBe("private, no-store");
      expect(match).toHaveBeenCalledTimes(1);
    } finally { release(); }
    await get(path).expect(200);
    expect(match).toHaveBeenCalledTimes(2);
  });

  test("bounds concurrent replay comparisons across both routes and releases after settlement", async () => {
    let release, started;
    const entered = new Promise(resolve => { started = resolve; });
    const blocked = new Promise(resolve => { release = resolve; });
    const findCandidates = jest.fn(async () => {
      started();
      await blocked;
      return { status: "ready" };
    });
    const app = candidateRoute(findCandidates);
    const url = "/opponents/target/identity-candidates";
    const first = request(app).get(url).then(res => res.status);
    await entered;
    try {
      for (const other of [url, "/opponents/target/identity-layout?candidate=1"]) {
        const res = await request(app).get(other).expect(503);
        expect(res.headers["retry-after"]).toBe("5");
        expect(res.headers["cache-control"]).toBe("private, no-store");
        expect(res.body.error.code).toBe("identity_busy");
      }
      expect(findCandidates).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    expect(await first).toBe(200);
    await request(app).get(url).expect(200);
  });

  test("passes only the authenticated owner and marks results private", async () => {
    const payload = { status: "ready", candidates: [], unknownLikelihood: 1, otherLikelihood: 0 };
    const findCandidates = jest.fn(async () => payload);

    const res = await request(candidateRoute(findCandidates)).get(
      "/opponents/barcode%2Ftarget/identity-candidates?limit=99",
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual(payload);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(findCandidates).toHaveBeenCalledWith(
      "identity-owner",
      "barcode/target",
      { limit: expect.any(Number) },
    );
  });

  test("uses the authenticated owner for explicit alias searches and rejects live alias searches", async () => {
    const payload = { status: "ready", mode: "aliases", candidates: [] };
    const findCandidates = jest.fn(async () => payload);
    const app = candidateRoute(findCandidates);
    const url = "/opponents/named%2Ftarget/identity-candidates?aliases=1&limit=3&userId=other";
    const res = await request(app).get(url).expect(200, payload);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(findCandidates).toHaveBeenCalledWith("identity-owner", "named/target", { limit: 3, aliases: true });
    await request(app).get(url + "&live=1").expect(400);
    expect(findCandidates).toHaveBeenCalledTimes(1);
  });

  test("returns 404 without leaking a non-owned profile", async () => {
    const findCandidates = jest.fn(async () => null);
    const res = await request(candidateRoute(findCandidates)).get(
      "/opponents/not-mine/identity-candidates",
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: "not_found" } });
  });

  test("uses the caller's broker state and discards results if the match changes mid-request", async () => {
    const game = { gameKey: "current", opponent: { toonHandle: "1-S2-1-1234" } };
    const latest = jest.fn(() => game);
    const findCandidates = jest.fn(async () => ({ status: "ready" }));
    const isTrustedDeviceGame = jest.fn((owner, key) => latest(owner)?.gameKey === key);
    const app = candidateRoute(findCandidates, { latest, isTrustedDeviceGame });
    const path = "/opponents/1-S2-1-1234/identity-candidates?live=1&userId=someone&race=Z";
    expect((await request(app).get(path)).status).toBe(200);
    expect(latest).toHaveBeenCalledWith("identity-owner");
    expect(findCandidates).toHaveBeenCalledWith("identity-owner", "1-S2-1-1234", expect.objectContaining({ live: game }));
    expect(isTrustedDeviceGame).toHaveBeenCalledWith("identity-owner", "current");
    latest.mockReturnValueOnce(game).mockReturnValueOnce(game).mockReturnValueOnce({ gameKey: "next" });
    expect((await request(app).get(path)).status).toBe(404);
    isTrustedDeviceGame.mockReturnValueOnce(false);
    expect((await request(app).get(path)).status).toBe(404);
    expect(findCandidates).toHaveBeenCalledTimes(2);
  });

  test("fails closed when the matcher is not wired", async () => {
    const res = await request(candidateRoute()).get("/opponents/target/identity-candidates");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: { code: "feature_unavailable" } });
  });
});
