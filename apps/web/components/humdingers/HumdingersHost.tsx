"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { LazyReportIssueModal } from "@/components/feedback/LazyReportIssueModal";
import { HUMDINGERS_FILE } from "@/lib/humdingers";
import { accountFetch, slotOf, TokenCache } from "@/lib/humdingers/saveSync";
import { setHostConfig } from "@/lib/humdingers/tapeSync";
import { playerTokens, syncPlayer } from "@/lib/humdingers/sync";
import { visit } from "@/lib/humdingers/visit";
import { DownloadGame } from "./DownloadGame";

/** The game never waits longer than this on the account; it starts and syncs later. */
export const SYNC_TIMEOUT_MS = 4_000;
const BATTLE_SUBJECT = "Humdingers battle report";
const MAX_BATTLE_CHARS = 3_800; // Leave room for the player's notes in the form.

type Session = ReturnType<typeof visit>;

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
  const [ready, setReady] = useState<string | null>(null);
  const [status, setStatus] = useState("Checking saves…");
  const [draft, setDraft] = useState<{ owner: typeof userId; message: string } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const sessionRef = useRef<Session | null>(null);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) {
      const fallback = { v: 1, admin: false, record: false } as const;
      setHostConfig(fallback);
      setReady(null);
      return () => { if (window.HUMDINGERS_HOST === fallback) setHostConfig(null); };
    }
    const owner = userId;
    let active = true;
    let admin = false;
    const tokens = playerTokens(owner, () => active ? getTokenRef.current() : Promise.resolve(null));
    let timer = 0;
    let busy = false;
    let again = false;
    let merge = true;
    const pending = "Saved on device · Sync pending";
    async function flush() {
      if (!active) return;
      if (busy) { again = true; return; }
      busy = true;
      const ok = await syncPlayer(owner, tokens, merge);
      merge = !ok;
      busy = false;
      if (!active) return;
      setStatus(ok ? "Synced with your account" : pending);
      if (again || !ok) schedule(again ? 100 : 30000);
      again = false;
    }
    function schedule(ms = 100) {
      if (!active) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, ms);
    }
    const session = visit(owner, () => frameRef.current, () => schedule(), () => setStatus("Storage full · Some activity may be missing"));
    sessionRef.current = session;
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
    const host = { ...session.config, reportBattle };
    const adminKnown = isSiteAdmin(tokens).then(value => { admin = value; });
    void Promise.race([Promise.allSettled([flush(), adminKnown]), wait(SYNC_TIMEOUT_MS)]).then(() => {
      if (!active) return;
      host.admin = admin;
      setHostConfig(host);
      setReady(owner);
    });
    const offline = () => { setStatus(pending); session.checkpoint(); };
    const online = () => { merge = true; session.checkpoint(); void flush(); };
    const storage = (event: StorageEvent) => {
      const { prefix } = session.saves;
      if (event.key?.startsWith(prefix) && slotOf(event.key.slice(prefix.length))) schedule();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      session.dispose();
      if (window.HUMDINGERS_HOST === host) setHostConfig(null);
      setDraft(null);
      sessionRef.current = null;
    };
  }, [isLoaded, isSignedIn, userId]);

  const onFrameLoad = useCallback(() => {
    frameRef.current?.focus();
    sessionRef.current?.loaded();
  }, []);

  return (
    <div className="fixed inset-0 bg-black">
      {ready && ready === userId ? (
        <iframe
          key={ready}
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
      {ready && ready === userId && <DownloadGame key={"download-" + ready} frame={frameRef} owner={ready} status={status} />}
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

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}
