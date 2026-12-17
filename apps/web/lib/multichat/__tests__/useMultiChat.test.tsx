import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayPreviewContext } from "@/lib/overlayPreviewContext";
import { createOfficialPlatformEvents } from "../official";
import { createTwitchChat } from "../twitch";
import { useMultiChat } from "../useMultiChat";
import type { ChatEvent } from "../events";

vi.mock("../official", () => ({ createOfficialPlatformEvents: vi.fn() }));
vi.mock("../twitch", () => ({ createTwitchChat: vi.fn() }));

const initial: Parameters<typeof useMultiChat>[0] = {
  apiBase: "https://api.example.test",
  token: "overlay-1",
  config: null,
};
const twitch = { twitch: { enabled: true, channel: "streamer" } };
const subscriber: ChatEvent = {
  platform: "youtube", kind: "follow", id: "subscriber:123", official: true,
  user: "Viewer", detail: "subscribed on YouTube", atMs: 1_000, receivedAtMs: 8_000,
};
const flush = () => act(() => { vi.advanceTimersByTime(250); });

describe("useMultiChat event delivery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(createOfficialPlatformEvents).mockImplementation(() => ({ close: vi.fn() }));
    vi.mocked(createTwitchChat).mockImplementation(() => ({ close: vi.fn() }));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("keeps a live subscriber received before the public chat config loads", () => {
    const { result, rerender, unmount } = renderHook(useMultiChat, { initialProps: initial });
    const official = vi.mocked(createOfficialPlatformEvents).mock;
    expect(result.current.active).toBe(false);
    official.calls[0][0].onEvent(subscriber);
    rerender({ ...initial, config: twitch });
    expect(result.current.active).toBe(true);
    expect(official.calls).toHaveLength(1);
    expect(official.results[0].value.close).not.toHaveBeenCalled();
    flush();
    expect(result.current.events).toEqual([subscriber]);
    official.calls[0][0].onEvent({ ...subscriber, replayed: true });
    flush();
    expect(result.current.events).toEqual([subscriber]);
    unmount();
    expect(official.results[0].value.close).toHaveBeenCalledTimes(1);
  });

  it("pairs public and official support across a config refresh without dropping the batch", () => {
    const { result, rerender } = renderHook(useMultiChat, { initialProps: { ...initial, config: twitch } });
    const { callbacks } = vi.mocked(createTwitchChat).mock.calls[0][0];
    const sub: ChatEvent = {
      platform: "twitch", kind: "sub", id: "irc", user: "Viewer", detail: "subscribed",
      atMs: 9_000, dedupeKey: "support:sub:viewer", dedupeWindowMs: 120_000,
    };
    callbacks.onEvent?.(sub);
    rerender({ ...initial, config: { ...twitch } });
    callbacks.onEvent?.({ ...sub, id: "retired" });
    vi.mocked(createOfficialPlatformEvents).mock.calls[0][0].onEvent({ ...sub, id: "webhook", official: true });
    flush();
    expect(result.current.events).toEqual([
      expect.objectContaining({ id: "irc", official: true, alternateIds: ["webhook"] }),
    ]);
  });

  it("retires queued and displayed events with a replaced token", () => {
    const { result, rerender } = renderHook(useMultiChat, { initialProps: initial });
    const official = vi.mocked(createOfficialPlatformEvents).mock;
    official.calls[0][0].onEvent(subscriber);
    flush();
    official.calls[0][0].onEvent({ ...subscriber, id: "subscriber:pending" });
    rerender({ ...initial, token: "overlay-2" });
    expect(official.results[0].value.close).toHaveBeenCalledOnce();
    expect(official.calls[1][0].token).toBe("overlay-2");
    flush();
    expect(result.current.events).toEqual([]);
  });

  it("opens no notification socket for opted-out consumers or previews", () => {
    renderHook(useMultiChat, { initialProps: { ...initial, includeOfficialEvents: false } });
    renderHook(useMultiChat, {
      initialProps: { ...initial, config: twitch },
      wrapper: ({ children }) => <OverlayPreviewContext.Provider value>{children}</OverlayPreviewContext.Provider>,
    });
    expect(createOfficialPlatformEvents).not.toHaveBeenCalled();
    expect(createTwitchChat).not.toHaveBeenCalled();
  });
});
