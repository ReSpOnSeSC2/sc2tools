import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ALERTS } from "@/lib/multichat/alerts";
import { DEFAULT_APPEARANCE } from "@/lib/multichat/appearance";
import { DEFAULT_SOUND } from "@/lib/multichat/sound";
import type { EngineCallbacks } from "@/lib/multichat/types";
import { OverlayWidgetClient } from "../OverlayWidgetClient";

// Keep the real overlay lifecycle, official parser, chat hook, moderation,
// queue, card and sound hook. Replace external transports and playback only.
type Handler = (payload: unknown) => void;
class TestSocket {
  handlers = new Map<string, Set<Handler>>();
  connect() {}
  disconnect() {}
  on(name: string, fn: Handler) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(fn);
  }
  off(name?: string, fn?: Handler) {
    if (!name) this.handlers.clear();
    else if (fn) this.handlers.get(name)?.delete(fn);
  }
  emit(name: string, payload?: unknown) {
    for (const fn of this.handlers.get(name) ?? []) fn(payload);
  }
}
const overlay = new TestSocket();
const notifications = new TestSocket();
let tiktok: EngineCallbacks;
const play = vi.fn();
const config = {
  platforms: { tiktok: { enabled: true, username: "caster" } },
  appearance: DEFAULT_APPEARANCE, loaded: true,
  alerts: { ...DEFAULT_ALERTS, durationSec: 3, showHistory: false },
  sound: { ...DEFAULT_SOUND, eventSoundsEnabled: true },
};
vi.mock("socket.io-client", () => ({
  io: (_url: string, opts: { auth: { surface?: string } }) => opts.auth.surface ? overlay : notifications,
}));
vi.mock("@/lib/clientApi", () => ({ API_BASE: "http://test.invalid" }));
vi.mock("@/components/overlay/widgets/MultiChatWidget", () => ({
  useMultichatConfig: () => config, MultiChatWidget: () => null,
}));
vi.mock("@/lib/multichat/tiktok", () => ({
  createTikTokChat: ({ callbacks }: { callbacks: EngineCallbacks }) => {
    tiktok = callbacks;
    return { close() {} };
  },
}));
vi.mock("@/lib/multichat/useStudioState", async original => {
  const studio = await original<typeof import("@/lib/multichat/useStudioState")>();
  return { ...studio, useStudioState: () => ({ ...studio.DEFAULT_STUDIO_STATE, snapshotReady: true }) };
});
vi.mock("@/lib/multichat/useAlertMediaGrant", () => ({ useOverlayAlertMediaGrant: () => {} }));
vi.mock("@/lib/multichat/useEngagementReporter", () => ({ useEngagementReporter: () => {} }));
vi.mock("@/components/overlay/useOverlayBuildRefresh", () => ({
  overlayFeedTailIsQuiet: () => true, useOverlayBuildRefresh: () => {},
}));
vi.mock("@/lib/multichat/sound", async original => ({
  ...await original<typeof import("@/lib/multichat/sound")>(),
  createEventSounder: () => ({ play, close() {} }),
}));

afterEach(() => {
  cleanup();
  play.mockClear();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
});

describe("OBS supporter alert delivery", () => {
  it.each([0, 1])("keeps all four platforms visible through a game ending with audio=%i", (audio) => {
    vi.useFakeTimers();
    window.history.replaceState({}, "", `/overlay/tok/widget/chat-alerts?audio=${audio}`);
    render(<OverlayWidgetClient token="tok" widget="chat-alerts" />);
    const now = Date.now();
    const subscriber = {
      platform: "youtube", kind: "follow", id: "subscriber:one", user: "Public fan",
      detail: "subscribed on YouTube", atMs: now - 180_000, receivedAtMs: now,
    };
    act(() => {
      overlay.emit("overlay:liveGame", { phase: "match_in_progress", gameKey: "game" });
      notifications.emit("overlay:platformEvent", subscriber);
      notifications.emit("overlay:platformEvent", { ...subscriber, replayed: true });
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByText("Public fan")).toBeTruthy();
    act(() => {
      overlay.emit("overlay:liveGame", { phase: "match_ended", gameKey: "game" });
      overlay.emit("overlay:liveGame", { phase: "menu" });
      notifications.emit("overlay:platformEvent", {
        platform: "youtube", kind: "follow", id: "subscriber-count:123:353", user: "+3 subscribers",
        detail: "Thanks for subscribing on YouTube!", atMs: now,
      });
      notifications.emit("overlay:platformEvent", {
        platform: "twitch", kind: "sub", id: "two", user: "Twitch fan", detail: "subscribed", atMs: now,
      });
      notifications.emit("overlay:platformEvent", {
        platform: "kick", kind: "giftsub", id: "three", user: "Kick fan", detail: "gifted", atMs: now,
      });
      tiktok.onEvent?.({ platform: "tiktok", kind: "gift", id: "four", user: "TikTok fan", detail: "sent a gift", atMs: now });
      vi.advanceTimersByTime(250);
    });
    for (const label of ["+3 subscribers", "Twitch fan", "Kick fan", "TikTok fan"]) {
      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByText(label)).toBeTruthy();
    }
    act(() => vi.advanceTimersByTime(3_000));
    expect(screen.queryByText("TikTok fan")).toBeNull();
    expect(play.mock.calls.map(([kind]) => kind)).toEqual(audio ? ["follow", "follow", "sub", "giftsub", "gift"] : []);
  });
});
