import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deviceSaves, dirtyKey } from "../device";
import { enqueue } from "../outbox";
import { playerTokens, syncPlayer } from "../sync";

const save = (when: number) => JSON.stringify({ fmt: "humdingers-save", meta: { when }, state: {} });
const key = "humdingers.save.auto";
const owner = "user_a";
const other = "user_b";
const report = { session: "visit-1234", type: "load" as const, chapter: 1, saved: true };
const reportId = "report-1234";
const tokens = playerTokens(owner, async () => "token");
const warn = vi.fn();
const cloud = (when = 0) => new Response(JSON.stringify({ saves: when ? [{ slot: "auto", data: save(when), when }] : [] }));
beforeEach(() => {
  localStorage.clear();
  warn.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("survives failed requests and a fresh sign-in and never transfers pending data to another player", async () => {
  const first = deviceSaves(owner);
  first.game.setItem(key, save(200));
  enqueue(owner, { report, reportId, at: 100 }, warn);
  const requests = vi.fn(async (_url: string, init: RequestInit) => {
    if (!init.method) return cloud();
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal("fetch", requests);
  expect(await syncPlayer(owner, tokens)).toBe(false);
  expect(localStorage.getItem(dirtyKey(owner))).toBeTruthy();
  expect(deviceSaves(other).game.getItem(key)).toBeNull();
  requests.mockClear();
  await syncPlayer(other, playerTokens(other, async () => "another"), true);
  expect(requests).toHaveBeenCalledTimes(1);
  expect(requests.mock.calls[0][1].method).toBeUndefined();
  expect(localStorage.getItem(dirtyKey(owner))).toBeTruthy();
  requests.mockClear();
  requests.mockImplementation(async (_, init) => init.method ? new Response(null, { status: 204 }) : cloud());
  expect(await syncPlayer(owner, tokens)).toBe(true);
  expect(requests.mock.calls.map(([, init]) => init.method)).toEqual([undefined, "PUT", "POST"]);
  expect(JSON.parse(String(requests.mock.calls[2][1].body))).toMatchObject({ reportId, playedAt: 100, ...report });
  expect(localStorage.getItem(dirtyKey(owner))).toBeNull();
  expect(warn).not.toHaveBeenCalled();
  await syncPlayer(owner, tokens);
  expect(requests).toHaveBeenCalledTimes(3);
});

it("sends conditional deletes, and restores a cloud save newer than a local deletion", async () => {
  const { game } = deviceSaves(owner);
  game.setItem(key, save(200));
  game.removeItem(key);
  const requests = vi.fn(async (_url: string, init: RequestInit) => init.method ? new Response("{}") : cloud(200));
  vi.stubGlobal("fetch", requests);
  expect(await syncPlayer(owner, tokens)).toBe(true);
  expect(requests.mock.calls[1][0]).toMatch(/auto\?through=200$/);
  expect(game.getItem(key)).toBeNull();
  game.setItem(key, save(100));
  game.removeItem(key);
  expect(await syncPlayer(owner, tokens)).toBe(true);
  expect(game.getItem(key)).toBe(save(200));
  expect(requests).toHaveBeenCalledTimes(3);
});

it("rejects a token from a different account and keeps unsent changes", async () => {
  deviceSaves(owner).game.setItem(key, save(400));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const wrong = playerTokens(owner, async () => "header." + btoa(JSON.stringify({ sub: other })) + ".signature");
  expect(await syncPlayer(owner, wrong)).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(localStorage.getItem(dirtyKey(owner))).toBeTruthy();
});

it("does not acknowledge a save written during an upload", async () => {
  const { game } = deviceSaves(owner);
  game.setItem(key, save(100));
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (!init.method) return cloud();
    game.setItem(key, save(300));
    return new Response("{}");
  });
  expect(await syncPlayer(owner, tokens)).toBe(false);
  expect(localStorage.getItem(dirtyKey(owner))).toBeTruthy();
  expect(game.getItem(key)).toBe(save(300));
});
