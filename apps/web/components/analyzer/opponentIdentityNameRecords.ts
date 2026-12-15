import { isBarcodeName } from "@/lib/sc2pulse";

/** A name shown in replay history must be readable and safe to display in either writing direction. */
export function displayName(value: unknown) {
  if (typeof value !== "string" || value.length > 80 || /[\p{C}\uFFFD]/u.test(value)) return "";
  const name = value.trim();
  return !name || isBarcodeName(name) || /^(?:unknown|\d+-S2-\d+-\d+)$/i.test(name) ? "" : name;
}

export function nameKey(name: string) {
  return name.trim().normalize("NFKC").toLowerCase();
}

export function observed(value?: string): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}
