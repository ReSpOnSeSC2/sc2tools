import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOfficialPlatformEvents,
  parseOfficialPlatformEvent,
} from "./official";

describe("official platform event socket", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("accepts the normalized event contract and preserves replay suppression", () => {
    expect(parseOfficialPlatformEvent({
      platform: "twitch",
      id: "follow-1",
      kind: "follow",
      user: "Alpha",
      detail: "followed on Twitch",
      atMs: 123,
      receivedAtMs: 456,
      official: true,
      replayed: true,
      dedupeKey: "support:follow:alpha",
      dedupeWindowMs: 120_000,
    })).toEqual({
      platform: "twitch",
      id: "follow-1",
      kind: "follow",
      user: "Alpha",
      detail: "followed on Twitch",
      atMs: 123,
      receivedAtMs: 456,
      official: true,
      replayed: true,
      dedupeKey: "support:follow:alpha",
      dedupeWindowMs: 120_000,
    });
  });

  it.each([
    null,
    {},
    { platform: "unknown", id: "1", kind: "follow", user: "A", atMs: 1 },
    { platform: "kick", id: "1", kind: "unknown", user: "A", atMs: 1 },
    { platform: "kick", id: "", kind: "follow", user: "A", atMs: 1 },
    { platform: "kick", id: "1", kind: "follow", user: "", atMs: 1 },
  ])("rejects malformed wire payload %#", (value) => {
    expect(parseOfficialPlatformEvent(value)).toBeNull();
  });

  function openFeed() {
    const handlers = new Map<string, (value: unknown) => void>();
    const socket = {
      active: false,
      connect: vi.fn(),
      on: vi.fn((name: string, fn: (value: unknown) => void) => {
        handlers.set(name, fn);
        return socket;
      }),
      off: vi.fn((name: string) => handlers.delete(name)),
      disconnect: vi.fn(),
    };
    const socketFactory = vi.fn(() => socket);
    const onEvent = vi.fn();
    const engine = createOfficialPlatformEvents({
      apiBase: "https://api.sc2tools.com",
      token: "overlay-token",
      onEvent,
      socketFactory: socketFactory as never,
    });
    return { socket, socketFactory, handlers, engine, onEvent };
  }

  it("uses overlay-token auth, forwards valid events, and detaches cleanly", () => {
    const { socket, socketFactory, handlers, engine, onEvent } = openFeed();
    expect(socketFactory).toHaveBeenCalledWith(
      "https://api.sc2tools.com",
      expect.objectContaining({ auth: { overlayToken: "overlay-token" }, tryAllTransports: true }),
    );
    handlers.get("overlay:platformEvent")?.({
      platform: "youtube",
      id: "subscriber:1",
      kind: "follow",
      user: "Viewer",
      detail: "subscribed on YouTube",
      atMs: 456,
      receivedAtMs: 789,
    });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      platform: "youtube",
      kind: "follow",
      receivedAtMs: 789,
    }));
    handlers.get("overlay:platformEvent")?.({ bad: true });
    expect(onEvent).toHaveBeenCalledTimes(1);
    engine.close();
    expect(handlers.size).toBe(0);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
  });

  it("recovers inactive handshakes and server disconnects, leaving transport retries to Socket.IO", () => {
    vi.useFakeTimers();
    const { socket, handlers, engine } = openFeed();
    const reject = () => handlers.get("connect_error")?.(new Error("temporary_error"));
    socket.active = true;
    reject();
    vi.advanceTimersByTime(30_000);
    expect(socket.connect).not.toHaveBeenCalled();

    socket.active = false;
    reject();
    reject();
    vi.advanceTimersByTime(1_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    reject();
    vi.advanceTimersByTime(1_999);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(socket.connect).toHaveBeenCalledTimes(2);

    handlers.get("connect")?.(undefined);
    handlers.get("disconnect")?.("io server disconnect");
    vi.advanceTimersByTime(1_000);
    expect(socket.connect).toHaveBeenCalledTimes(3);
    reject();
    engine.close();
    vi.runAllTimers();
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["connect_error", new Error("invalid_overlay_token")],
    ["connect_error", new Error("overlay_token_replaced")],
    ["overlay:config", { replacedBy: true }],
  ] as const)("retires the event feed on %s (%j)", (name, payload) => {
    vi.useFakeTimers();
    const { socket, handlers, engine } = openFeed();
    handlers.get("disconnect")?.("io server disconnect");
    handlers.get(name)?.(payload);
    vi.runAllTimers();
    expect(socket.connect).not.toHaveBeenCalled();
    expect(handlers.size).toBe(0);
    engine.close();
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
  });
});
