import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AD_BREAK_AFTER_MS, AD_BREAK_STARTING_GRACE_MS, adBreakLine, readAdBreak, type AdBreakNotice } from "@/lib/multichat/adBreakNotice";
import { DockAdBreakBanner } from "../DockAdBreakBanner";

afterEach(cleanup);
const NOW = 1_800_000_000_000;
const spoken = (root: HTMLElement) => root.querySelector("[data-ad-break='spoken']");
const card = (root: HTMLElement) => root.querySelector("[data-ad-break]:not([data-ad-break='spoken'])");
const notice = (overrides: Partial<AdBreakNotice> = {}): AdBreakNotice => ({ phase: "running", endsAt: NOW + 47_000, lengthSec: 60, confirmed: true, reason: null, ...overrides });

describe("readAdBreak", () => {
  it("turns the server's time left into an end time on this clock", () => {
    expect(readAdBreak({ phase: "running", remainingMs: 47_000, lengthSec: 60, confirmed: true, reason: null }, NOW)).toEqual(notice());
    expect(readAdBreak({ phase: "running", remainingMs: -5000, lengthSec: 60 }, NOW)).toMatchObject({ endsAt: NOW - 5000, confirmed: true });
    expect(readAdBreak({ phase: "running", remainingMs: 90_000, lengthSec: 90, confirmed: false }, NOW)).toMatchObject({ confirmed: false });
    expect(readAdBreak({ phase: "skipped", remainingMs: 15_000, reason: "twitch_cooldown" }, NOW)).toMatchObject({ phase: "skipped", reason: "twitch_cooldown", lengthSec: null });
  });

  it("drops anything that is not a notice and any reason it does not know", () => {
    for (const raw of [null, "running", [], {}, { phase: "paused", remainingMs: 1 }, { phase: "running" }, { phase: "running", remainingMs: "47000" },
      { phase: "running", remainingMs: Infinity }, { phase: "running", remainingMs: 11 * 60_000 + 1 }]) expect(readAdBreak(raw, NOW)).toBeNull();
    expect(readAdBreak({ phase: "skipped", remainingMs: 1000, reason: "<b>x</b>", lengthSec: 99999 }, NOW)).toMatchObject({ reason: null, lengthSec: null });
  });
});

describe("adBreakLine", () => {
  it("tells the streamer to hold while a break is coming or running, then clears them to queue", () => {
    expect(adBreakLine(null, NOW)).toBeNull();
    expect(adBreakLine(notice({ phase: "starting", endsAt: NOW + 12_000 }), NOW)).toEqual({ tone: "hold", title: "Ad break starting", detail: "Hold your next game.", countdown: "00:12" });
    expect(adBreakLine(notice({ phase: "starting", endsAt: NOW }), NOW)).toMatchObject({ tone: "hold", countdown: null });
    expect(adBreakLine(notice({ phase: "starting", endsAt: NOW }), NOW + AD_BREAK_STARTING_GRACE_MS - 1)).not.toBeNull();
    expect(adBreakLine(notice({ phase: "starting", endsAt: NOW }), NOW + AD_BREAK_STARTING_GRACE_MS)).toBeNull();
    expect(adBreakLine(notice(), NOW)).toEqual({ tone: "hold", title: "Ad break running", detail: "Hold your next game until it ends.", countdown: "00:47" });
    expect(adBreakLine(notice(), NOW + 46_999)).toMatchObject({ tone: "hold", countdown: "00:01" });
    expect(adBreakLine(notice(), NOW + 47_000)).toEqual({ tone: "clear", title: "Ad break over", detail: "You are clear to queue.", countdown: null });
    expect(adBreakLine(notice(), NOW + 47_000 + AD_BREAK_AFTER_MS - 1)).toMatchObject({ tone: "clear" });
    expect(adBreakLine(notice(), NOW + 47_000 + AD_BREAK_AFTER_MS)).toBeNull();
  });

  it("says so when Twitch did not confirm, and why an announced break did not run", () => {
    expect(adBreakLine(notice({ confirmed: false }), NOW)).toEqual({ tone: "hold", title: "Ad break may be running", detail: "Twitch did not confirm it. Hold your next game to be safe.", countdown: "00:47" });
    const skipped = notice({ phase: "skipped", endsAt: NOW + 15_000, reason: "next_game_started" });
    expect(adBreakLine(skipped, NOW)).toEqual({ tone: "info", title: "No ad break this time", detail: "Your next game had already started. You are clear to queue.", countdown: null });
    expect(adBreakLine({ ...skipped, reason: null }, NOW)?.detail).toBe("It could not be started. You are clear to queue.");
    expect(adBreakLine(skipped, NOW + 15_000)).toBeNull();
  });
});

describe("DockAdBreakBanner", () => {
  it("speaks the hold from a live region and keeps the card and its clock for the eye", () => {
    const { container } = render(<DockAdBreakBanner adBreak={notice()} now={NOW} />);
    const region = spoken(container);
    expect(region?.textContent).toBe("Ad break running. Hold your next game until it ends.");
    expect([region?.getAttribute("aria-live"), region?.getAttribute("aria-atomic"), region?.getAttribute("role"), region?.className]).toEqual(["assertive", "true", null, "sr-only"]);
    expect(card(container)?.getAttribute("data-ad-break")).toBe("hold");
    expect(card(container)?.getAttribute("aria-hidden")).toBe("true");
    expect(card(container)?.textContent).toBe("Ad break runningHold your next game until it ends.00:47");
    expect(card(container)?.className).toContain("border-warning");
  });

  it("keeps one live region mounted through every phase, so the all-clear is announced and the clock never is", () => {
    const view = render(<DockAdBreakBanner adBreak={null} now={NOW} />);
    const region = spoken(view.container);
    expect(region?.textContent).toBe("");
    expect(card(view.container)).toBeNull();
    view.rerender(<DockAdBreakBanner adBreak={notice()} now={NOW} />);
    expect(spoken(view.container)).toBe(region);
    view.rerender(<DockAdBreakBanner adBreak={notice()} now={NOW + 20_000} />);
    expect(region?.textContent).toBe("Ad break running. Hold your next game until it ends.");
    view.rerender(<DockAdBreakBanner adBreak={notice()} now={NOW + 47_000} />);
    expect(region?.textContent).toBe("Ad break over. You are clear to queue.");
    expect(card(view.container)?.getAttribute("data-ad-break")).toBe("clear");
    view.rerender(<DockAdBreakBanner adBreak={notice()} now={NOW + 47_000 + AD_BREAK_AFTER_MS} />);
    expect(region?.textContent).toBe("");
    expect(card(view.container)).toBeNull();
  });
});
