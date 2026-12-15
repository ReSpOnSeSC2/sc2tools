// @ts-nocheck
"use strict";

/**
 * Cross-surface fan-out coverage for ``LiveGameBroker``: each
 * ``publish()`` must reach BOTH the SSE subscriber callbacks AND
 * every active ``overlay:<token>`` room belonging to the publishing
 * user.
 *
 * Scope of this file:
 *   1. Active tokens receive ``overlay:liveGame`` for every publish.
 *   2. Revoked tokens are filtered out of the emit loop.
 *   3. A throwing Socket.io ``emit`` for one token must not stop
 *      either the SSE fan-out or the next token's emit.
 *   4. Per-user isolation: alice's envelope never reaches bob's
 *      overlay tokens (Pulse / scouting data is k-anon-sensitive,
 *      cross-tenant leakage is unacceptable).
 *   5. The publish path stays non-blocking when the token-list lookup
 *      throws — the agent's POST should not surface an error from a
 *      Mongo blip on the overlay-tokens collection.
 */

const { LiveGameBroker } = require("../src/services/liveGameBroker");

/**
 * Build a fake socket.io ``Server`` shape the broker can ``.to(room)``
 * against. Each ``.to(room)`` returns an object with ``.emit(ev, payload)``
 * which records the call into ``calls``. ``failOnRoom`` lets a test
 * inject a per-room throw without poisoning the rest of the loop.
 */
function fakeIo({ failOnRoom } = {}) {
  const calls = [];
  const io = {
    to(room) {
      return {
        emit(event, payload) {
          if (failOnRoom && failOnRoom === room) {
            throw new Error(`emit_failed_${room}`);
          }
          calls.push({ room, event, payload });
        },
      };
    },
  };
  return { io, calls };
}

/**
 * Stubbed ``OverlayTokensService`` — only ``list(userId)`` is exercised
 * by the broker today. Each test seeds the per-user token list
 * directly.
 */
function fakeOverlayTokens(byUser) {
  return {
    async list(userId) {
      return byUser[userId] || [];
    },
  };
}

function silentLogger() {
  return { warn: () => {}, debug: () => {}, info: () => {} };
}

// Helper: yield enough event-loop turns to let the broker's
// fire-and-forget ``_fanOutToOverlayTokens`` resolve before the
// assertions run. The broker fans out via an async path so the
// publish() caller (the agent's POST handler) doesn't pay the Mongo
// round-trip latency.
const flushAsync = () => new Promise((r) => setImmediate(r));

describe("LiveGameBroker — overlay Socket.io fan-out", () => {
  test("a legacy barcode guess is removed before the initial broadcast and enrichment", async () => {
    const { io, calls } = fakeIo();
    const enrich = jest.fn(async (_, env) => ({ ...env, streamerHistory: { oppName: env.opponent.name } }));
    const broker = new LiveGameBroker({
      io, enrich, overlayTokens: fakeOverlayTokens({ owner: [{ token: "main" }] }),
    });
    const snapshots = [];
    broker.subscribe("owner", (env) => snapshots.push(env));
    const observed = { name: "[TAG] IlI1Ι｜#1234", race: "Protoss", mmr: 5200, toonHandle: "1-S2-1-12" };
    const profile = { mmr: 6560, pulse_character_id: 888, confidence: 1, league: "Grandmaster" };
    const original = {
      phase: "match_loading", gameKey: "current", opponent: { ...observed, profile },
      streamerHistory: { oppMmr: 6560 },
    };
    broker.publish("owner", original);
    await flushAsync();
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].streamerHistory).toBeUndefined();
    expect(enrich.mock.calls[0][1].opponent).toEqual(observed);
    expect(snapshots.map(env => env.opponent)).toEqual([observed, observed]);
    expect(calls.filter(call => call.event === "overlay:liveGame").map(call => call.payload.opponent))
      .toEqual([observed, observed]);
    expect(broker.latest("owner").opponent).toEqual(observed);
    expect(original.opponent.profile).toBe(profile);
  });

  test.each([0, -1, 5200.1, "5200", null, true, 10000])("rejects invalid direct MMR %p", (mmr) => {
    const broker = new LiveGameBroker();
    broker.publish("owner", { phase: "match_started", opponent: { name: "IIIIIIII", mmr } });
    expect(broker.latest("owner").opponent).toEqual({ name: "IIIIIIII" });
  });

  test("publish emits overlay:liveGame to every active token of the user", async () => {
    const { io, calls } = fakeIo();
    const overlayTokens = fakeOverlayTokens({
      "user-a": [
        { token: "tok_main", revokedAt: null },
        { token: "tok_friend", revokedAt: null },
      ],
    });
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    broker.publish("user-a", { type: "liveGameState", phase: "match_loading" });
    await flushAsync();

    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.room).sort()).toEqual(
      ["overlay:tok_friend", "overlay:tok_main"],
    );
    expect(calls.every((c) => c.event === "overlay:liveGame")).toBe(true);
    expect(calls[0].payload.phase).toBe("match_loading");
    expect(broker.counters.overlay_emit_ok).toBe(2);
    expect(broker.counters.overlay_emit_failed).toBe(0);
  });

  test("revoked tokens are skipped", async () => {
    const { io, calls } = fakeIo();
    const overlayTokens = fakeOverlayTokens({
      "user-a": [
        { token: "tok_alive", revokedAt: null },
        { token: "tok_revoked", revokedAt: new Date("2026-01-01") },
        { token: "tok_rotating", revokedAt: null, rotationPending: true },
        { token: "tok_alive2", revokedAt: null },
      ],
    });
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    broker.publish("user-a", { phase: "match_started" });
    await flushAsync();

    expect(calls.map((c) => c.room).sort()).toEqual(
      ["overlay:tok_alive", "overlay:tok_alive2"],
    );
    expect(calls.find((c) => c.room === "overlay:tok_revoked")).toBeUndefined();
    expect(calls.find((c) => c.room === "overlay:tok_rotating")).toBeUndefined();
  });

  test("a throwing Socket.io emit for one token does not block the others or the SSE fan-out", async () => {
    const { io, calls } = fakeIo({ failOnRoom: "overlay:tok_bad" });
    const overlayTokens = fakeOverlayTokens({
      "user-a": [
        { token: "tok_good", revokedAt: null },
        { token: "tok_bad", revokedAt: null },
        { token: "tok_other", revokedAt: null },
      ],
    });
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    const sseSeen = [];
    broker.subscribe("user-a", (env) => sseSeen.push(env));

    broker.publish("user-a", { phase: "match_started" });
    await flushAsync();

    expect(sseSeen).toHaveLength(1);
    expect(calls.map((c) => c.room).sort()).toEqual(
      ["overlay:tok_good", "overlay:tok_other"],
    );
    expect(broker.counters.overlay_emit_failed).toBe(1);
    expect(broker.counters.overlay_emit_ok).toBe(2);
  });

  test("per-user isolation: alice's envelope never reaches bob's overlay tokens", async () => {
    const { io, calls } = fakeIo();
    const overlayTokens = fakeOverlayTokens({
      alice: [{ token: "alice_tok", revokedAt: null }],
      bob: [{ token: "bob_tok", revokedAt: null }],
    });
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    broker.publish("alice", { phase: "match_loading", gameKey: "alice|x" });
    await flushAsync();

    expect(calls).toHaveLength(1);
    expect(calls[0].room).toBe("overlay:alice_tok");
    expect(calls.find((c) => c.room === "overlay:bob_tok")).toBeUndefined();
  });

  test("a superseded slow token lookup cannot emit an old match after menu", async () => {
    let releaseFirstLookup;
    const firstLookupGate = new Promise((resolve) => {
      releaseFirstLookup = resolve;
    });
    let lookups = 0;
    const overlayTokens = {
      async list() {
        lookups += 1;
        if (lookups === 1) await firstLookupGate;
        return [{ token: "tok_main", revokedAt: null }];
      },
    };
    const { io, calls } = fakeIo();
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    broker.publish("user-a", {
      phase: "match_in_progress",
      capturedAt: 100,
      gameKey: "finished-game",
      opponent: { name: "FinishedOpponent" },
    });
    broker.publish("user-a", {
      phase: "menu",
      capturedAt: 101,
    });
    await flushAsync();

    expect(calls.map((call) => call.payload.phase)).toEqual(["menu"]);

    releaseFirstLookup();
    await flushAsync();
    await flushAsync();

    expect(calls.map((call) => call.payload.phase)).toEqual(["menu"]);
    expect(broker.counters.overlay_emit_ok).toBe(1);
    expect(broker.counters.overlay_stale_dropped).toBe(1);
  });

  test("an overlayTokens.list() failure is logged and swallowed without throwing", async () => {
    const errors = [];
    const logger = {
      warn: (obj, msg) => errors.push({ obj, msg }),
      debug: () => {},
      info: () => {},
    };
    const overlayTokens = {
      async list() {
        throw new Error("mongo_blip");
      },
    };
    const { io, calls } = fakeIo();
    const broker = new LiveGameBroker({ io, overlayTokens, logger });

    // Publish must not throw even though list() rejects.
    expect(() =>
      broker.publish("user-a", { phase: "match_loading" }),
    ).not.toThrow();
    await flushAsync();

    expect(calls).toHaveLength(0);
    expect(broker.counters.overlay_emit_failed).toBeGreaterThanOrEqual(1);
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  test("publish without io/overlayTokens still works (SSE-only mode)", () => {
    // Broker constructed without overlay deps — the SSE path must
    // still function so the existing `/v1/me/live` tests stay green.
    const broker = new LiveGameBroker();
    const seen = [];
    broker.subscribe("user-a", (env) => seen.push(env));
    broker.publish("user-a", { phase: "match_loading" });
    expect(seen).toEqual([{ phase: "match_loading" }]);
    expect(broker.counters.published).toBe(1);
    expect(broker.counters.overlay_emit_ok).toBe(0);
  });

  test("counters reflect the per-publish fan-out outcomes", async () => {
    const { io } = fakeIo();
    const overlayTokens = fakeOverlayTokens({
      "user-a": [
        { token: "t1", revokedAt: null },
        { token: "t2", revokedAt: null },
      ],
    });
    const broker = new LiveGameBroker({
      io,
      overlayTokens,
      logger: silentLogger(),
    });

    broker.subscribe("user-a", () => {});
    broker.publish("user-a", { phase: "x" });
    await flushAsync();
    broker.publish("user-a", { phase: "y" });
    await flushAsync();

    expect(broker.counters.published).toBe(2);
    expect(broker.counters.sse_emit_ok).toBe(2);
    expect(broker.counters.overlay_emit_ok).toBe(4);
  });
});
