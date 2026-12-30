"use client";

import { useEffect, useState, useRef, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import { Download, RefreshCw, SquarePlus } from "lucide-react";
import { Button, buttonClassName } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { dirtyKey, DOWNLOAD_OWNER } from "@/lib/humdingers/device";
import { HUMDINGERS_FILE, HUMDINGERS_PATH } from "@/lib/humdingers";

const CACHE = "humdingers-download-v1";
const SHELL = "/play/offline.html";
const WORKER = "/play/humdingers-sw.js";

async function enableWorker() {
  const reg = await navigator.serviceWorker.register(WORKER, { scope: HUMDINGERS_PATH });
  const worker = reg.active ?? reg.installing ?? reg.waiting;
  if (!worker) throw Error("Missing worker");
  if (worker.state !== "activated") await new Promise<void>((resolve, reject) => {
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") resolve();
      if (worker.state === "redundant") reject(Error("Not installed"));
    });
  });
}

async function download() {
  await enableWorker();
  const [shell, game] = await Promise.all([SHELL, HUMDINGERS_FILE].map(async url => {
    const response = await fetch(url, { cache: "no-store", redirect: "error" });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw Error("Missing game");
    const text = await response.clone().text();
    if (!text.includes(url === SHELL ? "humdingers:flush" : "window.HUM_BUILD = ") ||
        !text.trimEnd().endsWith("</html>")) throw Error("Incomplete download");
    return response;
  }));
  const cache = await caches.open(CACHE);
  await cache.put(HUMDINGERS_FILE, game);
  await cache.put(SHELL, shell);
  void navigator.storage?.persist?.().catch(() => false);
}

async function hasDownload(owner: string) {
  if (localStorage.getItem(DOWNLOAD_OWNER) !== owner) return false;
  const cache = await caches.open(CACHE);
  return Boolean(await cache.match(SHELL, { ignoreVary: true }) &&
    await cache.match(HUMDINGERS_FILE, { ignoreVary: true }));
}

/** An installed web app can have storage separate from the browser that
 * installed it. Offer the account download there before starting the game. */
export function IconLaunch({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const [checked, setChecked] = useState<{ owner: string; ready: boolean } | null>(null);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void hasDownload(userId).catch(() => false).then(ready => {
      if (!cancelled) setChecked({ owner: userId, ready });
    });
    return () => { cancelled = true; };
  }, [userId]);
  if (!userId || checked?.owner !== userId) return <p role="status" className="p-6">Opening Humdingers…</p>;
  if (checked.ready) return children;
  return (
    <main className="mx-auto w-full max-w-lg space-y-4 px-4 py-12">
      <h1 className="text-h3 font-bold text-text">Set up offline play</h1>
      <p className="text-text-muted">This app has no download for your account. It may store files separately from your browser.</p>
      <DownloadGame fromIcon />
      <a className={buttonClassName({ variant: "ghost" })} href={HUMDINGERS_PATH}>Play online without downloading</a>
    </main>
  );
}

export function DownloadGame({ fromIcon = false }: { fromIcon?: boolean }) {
  const { userId, isSignedIn, getToken } = useAuth();
  return (
    <Section id="humdingers" className="scroll-mt-28" title="Humdingers"
      description="Download the game for offline play on this device. Saves, play time and replays sync when you reconnect with this account.">
      {userId && isSignedIn && <DownloadControls key={userId} owner={userId} getToken={getToken} fromIcon={fromIcon} />}
    </Section>
  );
}

function DownloadControls({ owner, getToken, fromIcon }: { owner: string; getToken: () => Promise<string | null>; fromIcon: boolean }) {
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<"checking" | "idle" | "busy" | "unsupported" | "error">("checking");
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let cancelled = false;
    async function check() {
      try {
        if (!window.caches || !navigator.serviceWorker) throw Error();
        const available = await hasDownload(owner);
        if (available) await enableWorker();
        if (!cancelled) {
          setReady(Boolean(available));
          setPending(Boolean(localStorage.getItem(dirtyKey(owner))));
          setStage("idle");
        }
      } catch { if (!cancelled) setStage("unsupported"); }
    }
    void check();
    return () => { cancelled = true; active.current = false; };
  }, [owner]);

  useEffect(() => {
    if (!ready) return;
    function refresh() {
      try {
        if (localStorage.getItem(DOWNLOAD_OWNER) !== owner) setReady(false);
        setPending(Boolean(localStorage.getItem(dirtyKey(owner))));
      } catch { setStage("unsupported"); }
    }
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("storage", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("storage", refresh); };
  }, [owner, ready]);

  async function prepare() {
    setStage("busy");
    try {
      const { playerTokens, syncPlayer } = await import("@/lib/humdingers/sync");
      const tokens = playerTokens(owner, () => active.current ? getToken() : Promise.resolve(null));
      const [, synced] = await Promise.all([download(), syncPlayer(owner, tokens, true)]);
      if (!active.current) return;
      localStorage.setItem(DOWNLOAD_OWNER, owner);
      if (!synced) localStorage.setItem(dirtyKey(owner), "refresh");
      setPending(!synced);
      setReady(true);
      setStage("idle");
    } catch { setStage("error"); }
  }
  async function remove() {
    try {
      if (localStorage.getItem(DOWNLOAD_OWNER) === owner) {
        await caches.delete(CACHE);
        localStorage.removeItem(DOWNLOAD_OWNER);
      }
      setReady(false);
      setStage("idle");
    } catch { setStage("error"); }
  }
  const busy = stage === "busy";
  return (
    <div className="space-y-3 rounded-xl border border-line bg-bg-surface p-4 text-caption text-text-muted">
      {stage === "unsupported" ? <p>Use a regular browser window with site storage enabled to download Humdingers.</p> : (
        <>
          {ready ? (
            <>
              <p role="status" className="font-semibold text-success">Offline ready{pending ? " · Save sync pending" : ""}</p>
              {!fromIcon && <p>Add a Humdingers icon to your home screen or desktop to open the game offline.</p>}
            </>
          ) : (
            <p>Use a personal device. Anyone using this browser can play offline after sign-out. Only one account can have a download at a time.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {ready && <a className={buttonClassName()} href={HUMDINGERS_PATH}>Open Humdingers</a>}
            {ready && !fromIcon && (
              <a className={buttonClassName({ variant: "secondary" })} href="/play/humdingers-icon.html">
                <SquarePlus size={16} aria-hidden /> Add app icon
              </a>
            )}
            <Button variant={ready ? "secondary" : "primary"} onClick={prepare} loading={busy}
              disabled={stage === "checking"} iconLeft={ready ? <RefreshCw size={16} aria-hidden /> : <Download size={16} aria-hidden />}>
              {busy ? "Downloading…" : ready ? "Update download" : "Download Humdingers · 18 MB"}
            </Button>
            {ready && <Button variant="ghost" onClick={remove} disabled={busy}>Remove download and keep saves</Button>}
          </div>
          {stage === "error" && <p role="alert" className="text-danger">Couldn’t change the download. Check your connection, sign-in and free space, then try again.</p>}
        </>
      )}
    </div>
  );
}
