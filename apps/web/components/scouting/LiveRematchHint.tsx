"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Repeat2 } from "lucide-react";
import type { LiveGameEnvelope } from "@/components/overlay/types";
import { useApi } from "@/lib/clientApi";
import { liveScoutingActive } from "@/lib/liveScouting";
import { isBarcodeName } from "@/lib/sc2pulse";

/**
 * While the game before is still uploading: the wait before asking again, and how many times each time the brief opens.
 * That is as long as the API waits for the replay: the first five minutes of this game. A request that fails counts too,
 * and one that the API refuses (403 or 404) is the last.
 */
const RETRY_MS = 6_000;
const MAX_RETRIES = 50;
/** Room for the longest text from 320 px up, at every text size, kept from the start so the brief below never moves. The line's own width decides, not the window's. */
const BOX = "mt-2 [container-type:inline-size]";
const NORMAL = "min-h-20 text-caption [@container(min-width:36rem)]:min-h-16";
const LARGE = "min-h-[8.75rem] text-body-lg [@container(min-width:36rem)]:min-h-16";

type Live = LiveGameEnvelope & { isObserver?: boolean };
type Answer = { status: "pending" | "none" } | { status: "possible"; minutesAgo: number; pulseId: string | null };

function isToon(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && /^\d+-S2-\d+-\d+$/.test(value);
}

function knownRace(value: unknown) {
  if (typeof value !== "string") return null;
  switch (value.trim().toLowerCase()) {
    case "p": case "protoss": return "Protoss";
    case "t": case "terran": return "Terran";
    case "z": case "zerg": return "Zerg";
    default: return null;
  }
}

/**
 * The key of a live game the hint can be about, or null: a human 1v1 in
 * play, started at a known time, against a barcode of a known race whose
 * account the envelope does not name. A named account has the comparison
 * hint beside this one instead.
 *
 * Example: `rematchGameKey(live)` → `"IIIIIIIIIIII|Owner|1798653600000"`.
 */
function rematchGameKey(live: Live): string | null {
  const { gameKey, opponent, players } = live;
  if (!liveScoutingActive(live) || live.synthetic || live.isObserver
    || typeof gameKey !== "string" || !/\|\d{1,16}$/.test(gameKey)
    || !Array.isArray(players) || players.length !== 2
    || !players.every(player => player?.type === "user")) return null;
  if (!opponent || !knownRace(opponent.race) || !isBarcodeName(opponent.name)) return null;
  const revealed = typeof opponent.revealedName === "string" && opponent.revealedName.trim()
    && !isBarcodeName(opponent.revealedName);
  if (opponent.toonHandle || opponent.profile || revealed
    || opponent.name === live.user?.name || players[0].name === players[1].name) return null;
  return gameKey;
}

/**
 * The API's answer about this game, or null for anything else: another
 * game's answer, another route's payload, or a value out of range.
 *
 * Example: `rematchAnswer({ status: "possible", gameKey, minutesAgo: 2 }, gameKey)`
 * → `{ status: "possible", minutesAgo: 2, pulseId: null }`.
 */
function rematchAnswer(data: unknown, gameKey: string): Answer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { status, gameKey: about, minutesAgo, pulseId } = data as Record<string, unknown>;
  if (about !== gameKey) return null;
  if (status === "pending" || status === "none") return { status };
  if (status !== "possible" || typeof minutesAgo !== "number" || !Number.isInteger(minutesAgo)
    || minutesAgo < 0 || minutesAgo > 5) return null;
  return { status, minutesAgo, pulseId: isToon(pulseId) ? pulseId : null };
}

/**
 * Private hint that this barcode may be the opponent of the game just
 * played. Only the owner card mounts this. It asks the owner-only API and
 * takes no answer from the live envelope, so no overlay or stream view has it.
 * `large` is the second-screen brief, read from further away.
 *
 * It has one line for the whole game: that it is checking, that there is a
 * possible rematch, that there is no sign of one, or that it could not
 * check. The last is for a first request that failed, for one that was
 * refused, for an unexpected answer, and for a game before whose replay is
 * still missing after five minutes.
 *
 * Example: `<LiveRematchHint key={`rematch:${userId}:${live.gameKey}`} live={live} large={large} />`.
 */
export function LiveRematchHint({ live, large = false }: { live: Live; large?: boolean }) {
  const gameKey = rematchGameKey(live);
  if (!gameKey) return null;
  // The fragment scopes SWR to one game without sending the game key or player names to the API.
  const path = `/v1/opponents/live-rematch#${encodeURIComponent(gameKey)}`;
  return <PossibleRematch key={path} path={path} gameKey={gameKey} large={large} />;
}

function PossibleRematch({ path, gameKey, large }: { path: string; gameKey: string; large: boolean }) {
  // Never the previous answer: a hint from one game must not show on the next.
  const { data, error, isValidating, isPreviousData, mutate } = useApi<unknown>(path, {
    keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false,
    refreshInterval: 0, dedupingInterval: 30_000, shouldRetryOnError: false,
  }, { timeoutMs: 15_000 });
  const [retries, setRetries] = useState(0);
  // A request that fails later leaves the last answer in place, so the wait goes on. One that is refused takes it away.
  const isRefused = error?.status === 403 || error?.status === 404;
  const answer = isPreviousData || isRefused ? null : rematchAnswer(data, gameKey);
  const pending = answer?.status === "pending" && retries < MAX_RETRIES;
  useEffect(() => {
    if (!pending || isValidating) return;
    const timer = setTimeout(() => {
      setRetries(used => used + 1);
      void mutate();
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [pending, isValidating, mutate]);

  const frame = `flex min-w-0 items-center gap-2 rounded-lg border px-3 py-1 ${large ? LARGE : NORMAL}`;
  if (answer?.status !== "possible") {
    const line = pending || (data === undefined && !error) ? "Checking for a rematch…"
      : answer?.status === "none" ? "No sign of a rematch." : "Could not check for a rematch.";
    return (
      <div role="status" className={BOX}>
        <div className={`${frame} border-border text-text-muted`}>
          <Repeat2 aria-hidden className="h-5 w-5 shrink-0" />
          <span className="min-w-0">{line}</span>
        </div>
      </div>
    );
  }
  // Counted up to this game's start, so it stays true however long the game goes on.
  const gap = answer.minutesAgo < 1 ? "seconds" : `${answer.minutesAgo} min`;
  const found = `${frame} border-accent-cyan/30 bg-accent-cyan/5`;
  const text = (
    <>
      <Repeat2 aria-hidden className="h-5 w-5 shrink-0 text-accent-cyan" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <strong className={`block font-semibold ${answer.pulseId ? "text-accent underline" : "text-text"}`}>Possible rematch</strong>{" "}
        <span className={`block text-text-muted ${large ? "" : "text-micro"}`}>Same name and race as your last opponent, {gap} later.</span>
      </span>
    </>
  );
  return (
    <div role="status" className={BOX}>
      {answer.pulseId ? (
        <Link href={`/app/opponents/${encodeURIComponent(answer.pulseId)}`} prefetch={false}
          className={`${found} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`}>
          {text}{" "}<span className="sr-only">Open that opponent’s dossier</span>
        </Link>
      ) : <div className={found}>{text}</div>}
    </div>
  );
}
