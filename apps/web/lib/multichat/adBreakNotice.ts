import { formatCountdown } from "./countdown";

/**
 * The Stream Dock's ad break notice. The server pushes one when a between-game
 * Twitch ad break is scheduled, when it starts and when it is called off. The
 * streamer reads it to know not to queue the next game into the break.
 */
export type AdBreakPhase = "starting" | "running" | "skipped";
export type AdBreakNotice = { phase: AdBreakPhase; endsAt: number; lengthSec: number | null; confirmed: boolean; reason: string | null };
/** What the banner says right now. `hold` means do not queue; `clear` means the break is over. */
export type AdBreakLine = { tone: "hold" | "clear" | "info"; title: string; detail: string; countdown: string | null };

/** "Ad break over" stays up this long after the break ends. */
export const AD_BREAK_AFTER_MS = 20_000;
/** A break that was announced but never reported back is dropped this long after its start time. */
export const AD_BREAK_STARTING_GRACE_MS = 30_000;
/** No break is longer than Twitch's three minutes; anything far past that is not a notice. */
const MAX_REMAINING_MS = 11 * 60_000;

/** Why an announced break did not run, in the streamer's words. */
export const AD_BREAK_SKIP_COPY: Record<string, string> = {
  next_game_started: "Your next game had already started.",
  switch_off: "Ad breaks were switched off.",
  min_gap: "Your last break was too recent.",
  channel_offline: "Your Twitch channel is not live.",
  twitch_cooldown: "Twitch is still in its cooldown from the last break.",
  twitch_no_ad: "Twitch had no ad to run.",
  reconnect_required: "Reconnect ad breaks in Settings.",
  grant_unavailable: "Your Twitch connection was busy.",
  provider_rejected: "Twitch declined it. The channel must be live and an Affiliate or Partner.",
  busy: "The server was busy.",
};

const PHASES: readonly string[] = ["starting", "running", "skipped"];

/**
 * Validates a pushed notice. The server sends the time left, so the countdown
 * runs on this Dock's own clock from the moment the notice arrived.
 */
export function readAdBreak(raw: unknown, receivedAt: number): AdBreakNotice | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { phase, remainingMs, lengthSec, confirmed, reason } = raw as Record<string, unknown>;
  if (typeof phase !== "string" || !PHASES.includes(phase)) return null;
  if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs) || Math.abs(remainingMs) > MAX_REMAINING_MS) return null;
  return {
    phase: phase as AdBreakPhase,
    endsAt: receivedAt + remainingMs,
    lengthSec: typeof lengthSec === "number" && Number.isInteger(lengthSec) && lengthSec > 0 && lengthSec <= 600 ? lengthSec : null,
    confirmed: confirmed !== false,
    reason: typeof reason === "string" && Object.hasOwn(AD_BREAK_SKIP_COPY, reason) ? reason : null,
  };
}

/** The banner for this moment, or null when there is nothing to say. */
export function adBreakLine(notice: AdBreakNotice | null, now: number): AdBreakLine | null {
  if (!notice) return null;
  const remaining = notice.endsAt - now;
  if (notice.phase === "starting") {
    if (remaining <= -AD_BREAK_STARTING_GRACE_MS) return null;
    return { tone: "hold", title: "Ad break starting", detail: "Hold your next game.", countdown: remaining > 0 ? formatCountdown(remaining) : null };
  }
  if (notice.phase === "skipped") {
    if (remaining <= 0) return null;
    return { tone: "info", title: "No ad break this time", detail: `${notice.reason ? AD_BREAK_SKIP_COPY[notice.reason] : "It could not be started."} You are clear to queue.`, countdown: null };
  }
  if (remaining > 0) {
    return notice.confirmed
      ? { tone: "hold", title: "Ad break running", detail: "Hold your next game until it ends.", countdown: formatCountdown(remaining) }
      : { tone: "hold", title: "Ad break may be running", detail: "Twitch did not confirm it. Hold your next game to be safe.", countdown: formatCountdown(remaining) };
  }
  if (remaining <= -AD_BREAK_AFTER_MS) return null;
  return { tone: "clear", title: "Ad break over", detail: "You are clear to queue.", countdown: null };
}
