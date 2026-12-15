import { isBarcodeName } from "@/lib/sc2pulse";
import { historyMatchesToon } from "./mergeLiveGameStreamerHistory";
import type { LiveGameEnvelope } from "./types";

function rating(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10000
    ? value : null;
}

/**
 * A directly observed match rating beats the ladder and saved history.
 * Older agents can report full Pulse confidence for an unrelated barcode
 * account. Neither its ratings nor its head-to-head record belongs on
 * the live card. Even a direct MMR alone cannot identify that account.
 */
export function resolveLiveOpponent(liveGame: LiveGameEnvelope | null | undefined) {
  const opponent = liveGame?.opponent;
  const name = typeof opponent?.name === "string" ? opponent.name.trim() : "";
  const saved = liveGame?.streamerHistory;
  const savedName = typeof saved?.oppName === "string" ? saved.oppName.trim() : "";
  // Strip decorations for detection only. Keep the full name for comparing history.
  const barcode = isBarcodeName((name || savedName).replace(/^\[[^\]]*\]\s*/, "").replace(/#\d+$/, ""));
  const profile = name && !barcode ? opponent?.profile : null;
  const league = typeof profile?.league === "string" ? profile.league.trim() : "";
  const toon = opponent?.toonHandle;
  const matchesName = barcode ? name === savedName : name.toLowerCase() === savedName.toLowerCase();
  const enriched = Boolean(name && matchesName && saved && historyMatchesToon(toon, saved));
  const history = enriched && saved?.opponentIdentityMatched !== false && (!barcode || toon != null)
    ? saved : undefined;
  const mmr = rating(opponent?.mmr) ?? rating(profile?.mmr) ?? rating(history?.oppMmr);
  return { mmr, league, barcode, history, enriched };
}

export function resolveLiveOpponentMmr(liveGame: LiveGameEnvelope | null | undefined): number | null {
  return resolveLiveOpponent(liveGame).mmr;
}
