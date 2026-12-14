import { formatNumber } from "@/lib/i18n/format";
import type { BehaviorMatchDimension } from "./OpponentIdentityCandidates.types";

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
