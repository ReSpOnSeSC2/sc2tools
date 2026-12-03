import { AD_BREAK_SKIP_COPY } from "@/lib/multichat/adBreakNotice";

/** Why ad breaks cannot be switched on; the server's own words for it. */
export type AdBreakBlocker = "server_not_enabled" | "connect_twitch" | "ad_permission_required";
export type AdBreakSettings = { enabled: boolean; lengthSec: number; minGapMin: number; delaySec: number };
export type AdBreakState = "pending" | "started" | "skipped" | "failed" | "unconfirmed";
/** What happened after the streamer's last game. */
export type AdBreakReceipt = { state: AdBreakState; reason: string | null; at: number; lengthSec: number | null };
type Range = [number, number];
/** What the Settings page shows: the gates, the permission, the options and the last game's result. */
export type AdBreakSettingsView = {
  serverEnabled: boolean; connected: boolean; permission: boolean; reason: AdBreakBlocker | null;
  settings: AdBreakSettings; options: { lengths: number[]; minGapMin: Range; delaySec: Range }; last: AdBreakReceipt | null;
};

const BLOCKERS: readonly string[] = ["server_not_enabled", "connect_twitch", "ad_permission_required"];
const STATES: readonly string[] = ["pending", "started", "skipped", "failed", "unconfirmed"];
const GAP_CHOICES = [10, 15, 20, 30, 45, 60, 90, 120];
const DELAY_CHOICES = [5, 10, 15, 20, 30, 45, 60];
const REASON_COPY: Record<string, string> = {
  ...AD_BREAK_SKIP_COPY,
  server_not_enabled: "Ad breaks are paused by the server owner.",
  connect_twitch: "Twitch is not connected.",
  ad_permission_required: "Twitch has not allowed ad breaks from SC2 Tools.",
  worker_expired: "The server restarted before it could start.",
};

const isRow = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 3600;
const readRange = (value: unknown): Range | null => (Array.isArray(value) && value.length === 2 && whole(value[0]) && whole(value[1]) && value[0] <= value[1] ? [value[0], value[1]] : null);

function readReceipt(value: unknown): AdBreakReceipt | null {
  if (!isRow(value) || typeof value.state !== "string" || !STATES.includes(value.state) || typeof value.at !== "number" || !Number.isFinite(value.at)) return null;
  return { state: value.state as AdBreakState, reason: typeof value.reason === "string" ? value.reason : null, at: value.at, lengthSec: whole(value.lengthSec) ? value.lengthSec : null };
}

/** Validates the Settings answer; a shape it does not recognise is not shown. */
export function readAdBreakSettings(value: unknown): AdBreakSettingsView | null {
  if (!isRow(value) || !isRow(value.settings) || !isRow(value.options)) return null;
  const { settings, options } = value;
  const lengths = Array.isArray(options.lengths) ? options.lengths.filter(whole) : [];
  const minGapMin = readRange(options.minGapMin), delaySec = readRange(options.delaySec);
  if (!lengths.length || !minGapMin || !delaySec || !whole(settings.lengthSec) || !whole(settings.minGapMin) || !whole(settings.delaySec)) return null;
  return {
    serverEnabled: value.serverEnabled === true, connected: value.connected === true, permission: value.permission === true,
    reason: typeof value.reason === "string" && BLOCKERS.includes(value.reason) ? (value.reason as AdBreakBlocker) : null,
    settings: { enabled: settings.enabled === true, lengthSec: settings.lengthSec, minGapMin: settings.minGapMin, delaySec: settings.delaySec },
    options: { lengths, minGapMin, delaySec }, last: readReceipt(value.last),
  };
}

/** The preset values inside the server's range, plus the saved one so it is never missing from its menu. */
function choices(presets: number[], range: Range, saved: number): number[] {
  return [...new Set([...presets.filter(value => value >= range[0] && value <= range[1]), saved])].sort((a, b) => a - b);
}
export const gapChoices = (view: AdBreakSettingsView) => choices(GAP_CHOICES, view.options.minGapMin, view.settings.minGapMin);
export const delayChoices = (view: AdBreakSettingsView) => choices(DELAY_CHOICES, view.options.delaySec, view.settings.delaySec);
export const lengthChoices = (view: AdBreakSettingsView) => [...new Set([...view.options.lengths, view.settings.lengthSec])].sort((a, b) => a - b);

/** "30 seconds", "1 minute", "1 minute 30 seconds". */
export function lengthLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  const parts = [minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}` : "", rest ? `${rest} second${rest === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.join(" ") || "0 seconds";
}

/** One plain sentence about the last game, or an empty string when there is nothing to report. */
export function receiptText(last: AdBreakReceipt | null): string {
  if (!last) return "";
  const why = last.reason ? REASON_COPY[last.reason] ?? "" : "";
  if (last.state === "started") return `Last game: an ad break ran${last.lengthSec ? ` for ${lengthLabel(last.lengthSec)}` : ""}.`;
  if (last.state === "unconfirmed") return "Last game: Twitch did not confirm the ad break. It may have run, and it was not sent twice.";
  if (last.state === "pending") return "Last game: an ad break is about to start.";
  return `Last game: ${last.state === "skipped" ? "no ad break" : "the ad break failed"}.${why ? ` ${why}` : ""}`;
}
