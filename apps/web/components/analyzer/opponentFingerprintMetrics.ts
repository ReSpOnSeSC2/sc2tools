import { formatNumber } from "@/lib/i18n/format";
import type { BehaviorMatchDimension, IdentityCandidate } from "./OpponentIdentityCandidates.types";

/** Older v8 responses predate the threshold field and used a 200 APM cutoff. */
export function apmGapLimit(value?: number) {
  return value != null && Number.isFinite(value) && value > 0 ? value : 200;
}

/** A timing comparison is for review only, even if a stale lead flag accompanies it. */
export function hasAssignmentTiming(candidates?: IdentityCandidate[]) {
  return candidates?.some(player => player?.assignmentTimingPriority || player?.evidence?.assignmentTiming) ?? false;
}

/** Keep old API labels and the "spm" wire key from conflating two measurements. */
export function measurementLabel({ key, label }: BehaviorMatchDimension) {
  if (key === "camera_saved_slots") return "Camera hotkeys · share of saves by slot";
  if (key === "screen_rate") return "Screens per minute (camera jumps ≥10 map units)";
  if (key === "spm") return "Selections per minute (whole game)";
  return label;
}

export function formatMeasuredShare(value: number) {
  if (value > 0 && value < 0.001) return "<0.1%";
  return formatNumber(value, { style: "percent", maximumFractionDigits: 1 });
}

export function formatUnitType(name: string) {
  return name.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function formatGroupTime(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "Time unknown";
  const ticks = Math.round(seconds * 10);
  return Math.floor(ticks / 600) + ":" + ((ticks % 600) / 10).toFixed(1).padStart(4, "0");
}
