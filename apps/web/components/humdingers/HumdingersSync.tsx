"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import { dirtyKey } from "@/lib/humdingers/device";

/** Flush after sign-in even if the player doesn't reopen the game. The
 * offline launcher embeds just this authenticated component on reconnect. */
export function HumdingersSync({ bridge = false }: { bridge?: boolean }) {
  const { isSignedIn, userId, getToken } = useAuth();
  const token = useRef(getToken);
  token.current = getToken;
  useEffect(() => {
    if (!isSignedIn || !userId) return;
    const owner = userId;
    let busy = false;
    let active = true;
    async function flush() {
      if (busy || !navigator.onLine) return;
      busy = true;
      let ok = false;
      try {
        if (!localStorage.getItem(dirtyKey(owner))) { ok = true; return; }
        const { playerTokens, syncPlayer } = await import("@/lib/humdingers/sync");
        const tokens = playerTokens(owner, () => active ? token.current() : Promise.resolve(null));
        ok = await syncPlayer(owner, tokens);
      } catch {
        // Browser storage or the network is unavailable. Retry on resume.
      } finally {
        busy = false;
        if (bridge && active && window.parent !== window) {
          window.parent.postMessage({ type: "humdingers:sync", owner, ok }, location.origin);
        }
      }
    }
    function message(e: MessageEvent) {
      if (e.source === window.parent && e.origin === location.origin && e.data === "humdingers:flush") void flush();
    }
    void flush();
    const timer = window.setInterval(() => {
      try { if (localStorage.getItem(dirtyKey(owner))) void flush(); } catch { /* storage disabled */ }
    }, 60000);
    window.addEventListener("online", flush);
    if (bridge) window.addEventListener("message", message);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", flush);
      window.removeEventListener("message", message);
    };
  }, [bridge, isSignedIn, userId]);
  return null;
}
