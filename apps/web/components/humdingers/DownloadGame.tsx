"use client";

import { useEffect, useState, type RefObject } from "react";
import { useInstallState } from "@/lib/pwa/install";
import { DOWNLOAD_OWNER } from "@/lib/humdingers/device";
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

async function download(owner: string) {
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
  localStorage.setItem(DOWNLOAD_OWNER, owner);
  void navigator.storage?.persist?.().catch(() => false);
}

type Game = Window & { G?: { scenes?: { top(): { name: string } | null } } };
export function DownloadGame({ owner, frame, status }: {
  owner: string; frame: RefObject<HTMLIFrameElement | null>; status: string;
}) {
  const [stage, setStage] = useState<"new" | "busy" | "ready" | "error" | "unsupported">("new");
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(false);
  const { available, installed, platform, promptInstall } = useInstallState();
  useEffect(() => {
    const timer = setInterval(() => {
      try {
        const game = frame.current?.contentWindow as Game | null;
        const scene = game?.G?.scenes?.top()?.name;
        setTitle(scene === "title" || scene === "touchplay");
      } catch { setTitle(false); }
    }, 400);
    let active = true;
    async function check() {
      try {
        if (!window.caches || !navigator.serviceWorker) throw Error();
        await enableWorker();
        const cache = await caches.open(CACHE);
        if (localStorage.getItem(DOWNLOAD_OWNER) === owner && await cache.match(SHELL, { ignoreVary: true }) &&
            await cache.match(HUMDINGERS_FILE, { ignoreVary: true })) {
          if (active) setStage("ready");
        }
      } catch { if (active) setStage("unsupported"); }
    }
    void check();
    return () => { active = false; clearInterval(timer); };
  }, [owner, frame]);

  const ready = stage === "ready";
  function close() { setOpen(false); frame.current?.focus(); }
  async function prepare() {
    setStage("busy");
    try { await download(owner); setStage("ready"); }
    catch { setStage("error"); }
  }
  async function remove() {
    localStorage.removeItem(DOWNLOAD_OWNER);
    await caches.delete(CACHE);
    setStage("new");
  }
  if (!title && !open) return null;
  const button = "min-h-11 rounded-lg px-3 text-sm font-bold";
  return (
    <div className="fixed z-10 text-sm text-text" style={{ top: "max(6px, env(safe-area-inset-top))", right: "max(6px, env(safe-area-inset-right))" }}>
      {!open ? (
        <button type="button" className={button + " border-2 border-border-strong bg-bg-elevated shadow-lg"} onClick={() => setOpen(true)}>
          {ready ? "✓ Offline ready" : "↓ Play offline"}
        </button>
      ) : (
        <section aria-label="Play offline" className="grid max-h-[90dvh] w-[min(21rem,94vw)] gap-3 overflow-auto rounded-xl border-2 border-border-strong bg-bg-surface p-4 shadow-xl">
          <div className="flex items-center justify-between">
            <strong className="text-lg">{ready ? "Ready for offline play" : "Play offline"}</strong>
            <button className={button} onClick={close}>Close</button>
          </div>
          <p role="status" className="text-success">{status}</p>
          {stage === "unsupported" ? <p>Use a regular browser window with site storage enabled.</p> :
            ready ? (
              <>
                <p>Open this page or the installed game without a connection. Saves, play time and replays sync when you reconnect with this account.</p>
                {available && !installed && <button className={button + " bg-text text-bg"} onClick={() => void promptInstall()}>Install Humdingers</button>}
                {!installed && (platform.startsWith("ios") ?
                  <p>In Safari, choose Share → Add to Home Screen. Open the new icon online first and download there too if prompted.</p> :
                  <p>Bookmark this page or choose Install app in your browser menu.</p>)}
                <button className={button + " border border-border-strong"} onClick={prepare}>Update download</button>
                <button className={button} onClick={remove}>Remove download and keep saves</button>
              </>
            ) : (
              <>
                <p>Save the game on this device. Your progress, play time and replays sync when you reconnect or sign back in.</p>
                <p>Use a personal device. Anyone using this browser can play the downloaded account offline, even after sign-out. One account can download at a time.</p>
                {stage === "error" && <p role="alert">Download failed. Check your connection, sign-in and free space, then try again.</p>}
                <button className={button + " bg-text text-bg"} onClick={prepare} disabled={stage === "busy"}>
                  {stage === "busy" ? "Downloading…" : "Download game · 18 MB"}
                </button>
              </>
            )}
        </section>
      )}
    </div>
  );
}
