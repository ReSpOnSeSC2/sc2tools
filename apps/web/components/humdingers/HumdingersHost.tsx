"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { LazyReportIssueModal } from "@/components/feedback/LazyReportIssueModal";
import { HUMDINGERS_FILE } from "@/lib/humdingers";
import { PlayTracker, type PlayReport } from "@/lib/humdingers/playTracker";
import { SaveUploader, TokenCache, accountFetch, localProgress, pullSaves, slotOf } from "@/lib/humdingers/saveSync";
import { TAPE_EVERY_MS, TapeUploader, canRecordTapes, setHostConfig, tapeSource } from "@/lib/humdingers/tapeSync";

/** The game never waits longer than this on the account; it starts and syncs later. */
export const SYNC_TIMEOUT_MS = 4_000;
const INPUT_EVENTS = ["keydown", "pointerdown", "touchstart"] as const;
const BATTLE_SUBJECT = "Humdingers battle report";
const MAX_BATTLE_CHARS = 3_800; // Leave room for the player's notes in the form.

type Session = { uploader: SaveUploader; tracker: PlayTracker; tapes: TapeUploader | null };

/**
 * Runs Humdingers full screen in a same-origin frame (ADR 0102). Before the
 * game starts it brings the account's newer saves into this browser and tells
 * the game whether the player is a site admin (only admins get the title's
 * demo) and to record the visit; while the game runs it uploads each save,
 * reports play time, which the API adds to the daily totals and to this
 * visit's play session on the account (ADR 0103), and uploads the visit's run
 * tape so admins can replay it (ADR 0113). Middleware already requires sign-in.
 */
export function HumdingersHost() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const [ready, setReady] = useState(false);
  const [draft, setDraft] = useState<{ owner: typeof userId; message: string } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const sessionRef = useRef<Session | null>(null);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  // A blocked or slow sign-in script must not keep anyone from playing.
  useEffect(() => {
    if (isLoaded) return;
    const fallback = { v: 1, admin: false, record: false } as const;
    const timer = window.setTimeout(() => {
      setHostConfig(fallback);
      setReady(true);
    }, SYNC_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timer);
      if (window.HUMDINGERS_HOST === fallback) setHostConfig(null);
    };
  }, [isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    let active = true;
    let admin = false;
    const storage = window.localStorage;
    const tokens = new TokenCache(() => getTokenRef.current());
    const uploader = new SaveUploader(tokens, storage);
    const send = isSignedIn
      ? (report: PlayReport, keepalive: boolean) => sendPlay(tokens, report, keepalive)
      : () => undefined;
    const tracker = new PlayTracker(send, () => localProgress(storage));
    const record = Boolean(isSignedIn) && canRecordTapes();
    const tapes = record ? new TapeUploader(tokens, tracker.session, () => tapeSource(frameRef.current?.contentWindow)) : null;
    sessionRef.current = { uploader, tracker, tapes };
    // A frame can retain an old callback after sign-out or a switch to replay.
    // Pass only the text to the site's form. Its Send button is the sole upload.
    function reportBattle(message: string): boolean {
      if (!active || !isSignedIn || window.HUMDINGERS_HOST !== host) return false;
      if (typeof message !== "string" || message.length > MAX_BATTLE_CHARS || !message.startsWith(BATTLE_SUBJECT)) return false;
      if (!/^[\t\n\r\x20-\x7e\u00a0-\uffff]*$/.test(message)) return false;
      void leaveGameFullscreen(frameRef.current);
      setDraft((current) => current ?? { owner: userId, message });
      return true;
    }
    const host = {
      v: 1 as const, admin: false, record,
      ...(isSignedIn ? { reportBattle } : {}),
      ...(isSignedIn && userId ? { battleScope: userId } : {}),
    };
    const start = () => {
      if (!active) return;
      host.admin = admin;
      setHostConfig(host);
      setReady(true);
    };

    if (isSignedIn) {
      const pulled = pullSaves(tokens, storage).then((missing) => {
        for (const save of missing) uploader.queue(save.slot, save.data);
      });
      const adminKnown = isSiteAdmin(tokens).then((value) => { admin = value; });
      void Promise.race([Promise.allSettled([pulled, adminKnown]), wait(SYNC_TIMEOUT_MS)]).catch(() => undefined).finally(start);
    } else {
      start();
    }

    const onStorage = (event: StorageEvent) => {
      const slot = isSignedIn && event.storageArea === storage ? slotOf(event.key) : null;
      if (slot) uploader.queue(slot, event.newValue);
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      tracker.report(false);
      void uploader.flush();
      void tapes?.pull();
    };
    const onPageHide = () => {
      tracker.report(true);
      uploader.flushOnExit();
      tapes?.pullOnExit();
    };
    const tick = window.setInterval(() => {
      if (gamepadPressed()) tracker.input();
      tracker.tick(document.visibilityState === "visible");
    }, 1_000);
    const tapeTimer = tapes ? window.setInterval(() => { void tapes.pull(); }, TAPE_EVERY_MS) : 0;
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      active = false;
      window.clearInterval(tick);
      if (tapeTimer) window.clearInterval(tapeTimer);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      uploader.dispose();
      if (window.HUMDINGERS_HOST === host) setHostConfig(null);
      setDraft(null);
      sessionRef.current = null;
    };
  }, [isLoaded, isSignedIn, userId]);

  const onFrameLoad = useCallback(() => {
    const frame = frameRef.current;
    const view = frame?.contentWindow;
    // Focusing the frame sends key presses straight into the game.
    frame?.focus();
    const session = sessionRef.current;
    if (!view || !session) return;
    const input = () => session.tracker.input();
    for (const type of INPUT_EVENTS) view.addEventListener(type, input, { capture: true, passive: true });
    session.tracker.loaded();
  }, []);

  return (
    <div className="fixed inset-0 bg-black">
      {ready ? (
        <iframe
          ref={frameRef}
          src={HUMDINGERS_FILE}
          title="Humdingers"
          allow="fullscreen; autoplay; gamepad"
          allowFullScreen
          onLoad={onFrameLoad}
          className="block h-dvh w-full border-0"
        />
      ) : (
        <div className="flex h-dvh flex-col items-center justify-center gap-2 px-4 text-center text-caption text-white/70">
          <p role="status">Loading your saves…</p>
          {/* The owner's choice for telling players about replays (ADR 0113, notice B): the policy, the home card, What's New, and this line. */}
          <p className="text-micro text-white/60">
            We keep a replay of each visit to improve the game.{" "}
            <a href="/legal/privacy#humdingers" className="underline hover:text-white">Privacy policy</a>
          </p>
        </div>
      )}
      {isLoaded && isSignedIn && draft && draft.owner === userId && (
        <LazyReportIssueModal
          open
          prefill={{ type: "problem", subject: BATTLE_SUBJECT, message: draft.message }}
          onClose={() => { setDraft(null); frameRef.current?.focus(); }}
        />
      )}
    </div>
  );
}

/** Phones may have put the game frame above the site's dialog layer on first tap. */
async function leaveGameFullscreen(frame: HTMLIFrameElement | null): Promise<void> {
  if (!frame) return;
  const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
  try {
    if (doc.fullscreenElement === frame) await doc.exitFullscreen();
    else if (doc.webkitFullscreenElement === frame) doc.webkitExitFullscreen?.();
  } catch {
    // Back or Escape can still reveal the draft if the browser refuses.
  }
}

function sendPlay(tokens: TokenCache, report: PlayReport, keepalive: boolean): void {
  void accountFetch(tokens, "/v1/me/humdingers/plays", { method: "POST", body: JSON.stringify(report), keepalive }).catch(() => undefined);
}

/** `/v1/me` says whether this account is a site admin; anything else reads as no. */
async function isSiteAdmin(tokens: TokenCache): Promise<boolean> {
  try {
    const response = await accountFetch(tokens, "/v1/me");
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return Boolean(body && typeof body === "object" && (body as { isAdmin?: unknown }).isAdmin === true);
  } catch {
    return false;
  }
}

function gamepadPressed(): boolean {
  const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
  return Array.from(pads).some((pad) => Boolean(pad?.buttons.some((button) => button.pressed)));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}
