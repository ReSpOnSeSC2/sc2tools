import { API_BASE } from "@/lib/apiBase";
import { boundedApiRequest } from "@/lib/requestDeadline";

export type ClipRace = "P" | "T" | "Z";
export type ClipState = "created" | "pending" | "unconfirmed" | "failed";
export type TwitchGameClip = { id: string; title: string; url: string | null; channel: string; race: ClipRace | null;
  unit: string | null; kills: number; createdAt: string; state: ClipState };
export type TwitchClipSnapshot = { available: boolean; clips: TwitchGameClip[]; reason?: string };
export const CLIP_RACE_NAMES: Record<ClipRace, string> = { P: "Protoss", T: "Terran", Z: "Zerg" };

const CLIP_STATES: readonly ClipState[] = ["created", "pending", "unconfirmed", "failed"];
const ID = /^[a-z\d_-]{1,128}$/i;

export function twitchClipSlug(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const slug = url.hostname === "clips.twitch.tv" ? /^\/([\w-]+)\/?$/.exec(url.pathname)?.[1]
      : ["www.twitch.tv", "twitch.tv", "m.twitch.tv"].includes(url.hostname) ? /^\/\w+\/clip\/([\w-]+)\/?$/.exec(url.pathname)?.[1] : "";
    return slug && slug !== "embed" && ID.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

function clipRace(value: unknown): ClipRace | null {
  if (typeof value !== "string") return null;
  const normalized = value.toUpperCase();
  return normalized === "T" || normalized === "TERRAN" ? "T" : normalized === "Z" || normalized === "ZERG" ? "Z"
    : normalized === "P" || normalized === "PROTOSS" ? "P" : null;
}

export function parseTwitchClips(value: unknown): TwitchClipSnapshot {
  const snapshot = value as { available?: unknown; clips?: unknown; reason?: unknown } | null;
  if (!snapshot || typeof snapshot.available !== "boolean" || !Array.isArray(snapshot.clips)) throw new Error("Invalid clip response.");
  const clips: TwitchGameClip[] = [];
  const used = new Set<string>();
  for (const item of snapshot.clips.slice(0, 250)) {
    if (!item || typeof item.id !== "string" || !ID.test(item.id) || used.has(item.id) || !CLIP_STATES.includes(item.state)
      || typeof item.title !== "string" || !item.title.trim() || typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))) continue;
    const slug = twitchClipSlug(item.url);
    if (item.state === "created" && !slug) continue;
    clips.push({ id: item.id, title: item.title.slice(0, 160), url: slug ? `https://clips.twitch.tv/${slug}` : null,
      channel: typeof item.channel === "string" ? item.channel.slice(0, 50) : "", race: clipRace(item.race),
      unit: typeof item.unit === "string" && item.unit ? item.unit.slice(0, 100) : null,
      kills: Number.isSafeInteger(item.kills) && item.kills >= 0 ? item.kills : 0, createdAt: item.createdAt, state: item.state });
    used.add(item.id);
  }
  return { available: snapshot.available, clips, ...(typeof snapshot.reason === "string" ? { reason: snapshot.reason } : {}) };
}

export function clipUnitLabel(unit: string) {
  return unit.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
}

export function twitchDownloadUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4_096) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash
      && [".twitch.tv", ".ttvnw.net", ".twitchcdn.net"].some(suffix => url.hostname.endsWith(suffix)) ? url.href : null;
  } catch {
    return null;
  }
}

export async function fetchTwitchClipJson(path: string, signal: AbortSignal): Promise<unknown> {
  return boundedApiRequest(async requestSignal => {
    const response = await fetch(`${API_BASE}${path}`, { cache: "no-store", signal: requestSignal });
    if (!response.ok) throw new Error("Clips are unavailable.");
    return response.json();
  }, 12_000, signal);
}

export async function fetchTwitchClips(path: string, signal: AbortSignal) {
  return parseTwitchClips(await fetchTwitchClipJson(path, signal));
}
