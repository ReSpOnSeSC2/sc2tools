"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatDateTime } from "@/lib/i18n/format";
import { fetchTwitchClipJson, fetchTwitchClips, twitchClipSlug, twitchDownloadUrl, type TwitchClipSnapshot, type TwitchGameClip } from "@/lib/twitchClips";
import { DockCopyText } from "./DockCopyText";

const CLIP_NOTICES = new Map([
  ["disabled", "Automatic clips are off. Turn them on and save your changes in Clip settings."],
  ["live_game_missing", "The last replay didn’t match a live 1v1. Keep the paired desktop app running while you play."],
  ["no_moment", "The last game had no matching moment. You can choose more moments in Clip settings."],
  ["offline", "Twitch reported the channel offline when the last replay synced."],
  ["archive_missing", "Twitch didn’t list a VOD for the last game. Check that Twitch stores and publishes past broadcasts."],
  ["outside_broadcast", "The broadcast didn’t cover the full clip. Go live before the game starts."],
  ["reconnect", "Twitch couldn’t verify clip permission for the last game. Reconnect in Clip settings."],
  ["busy", "Clipping was busy when the last replay synced. The next game will be checked automatically."],
  ["lookup_failed", "SC2 Tools couldn’t check the broadcast for the last game. The next game will be checked automatically."],
]);

export function DockTwitchClips({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)} className="rounded-md border border-border bg-bg-surface px-3">
    <summary className="min-h-11 cursor-pointer content-center text-caption font-semibold">Twitch clips</summary>
    {open ? <ClipList key={token} token={token} /> : null}
  </details>;
}

function ClipList({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<TwitchClipSnapshot | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const path = `/v1/overlay/multichat/${encodeURIComponent(token)}/twitch-clips`;
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const result = await fetchTwitchClips(path, controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(result);
        setError(false);
        if (!result.available || result.reason === "disabled") return;
        const pending = result.clips.some(clip => clip.state === "pending");
        timer = window.setTimeout(refresh, pending ? 5_000 : 30_000);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt, path]);
  const notice = CLIP_NOTICES.get(snapshot?.reason ?? "");
  return <div className="space-y-2 pb-3">
    {loading ? <p role="status" className="text-caption text-text-muted">Loading Twitch clips…</p> : null}
    {error ? <p role="alert" className="text-caption text-danger">Couldn’t load Twitch clips.</p> : null}
    {snapshot?.available === false ? <p className="text-caption text-text-muted">Twitch clip creation is paused.</p> : null}
    {snapshot?.available && !error && (notice || !snapshot.clips.length) ? <p role="status" className="text-caption text-text-muted">
      {notice ?? "Waiting for a new live 1v1 with a selected moment and a Twitch VOD."}
    </p> : null}
    {snapshot?.available && snapshot.clips.length ? <ul className="space-y-2">{snapshot.clips.map(clip => <ClipRow key={clip.id} clip={clip} path={path} />)}</ul> : null}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" className="min-h-11" disabled={loading} onClick={() => { setLoading(true); setAttempt(value => value + 1); }}>Refresh Twitch clips</Button>
      <a href="/settings?tab=chat#twitch-clips" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-caption text-accent underline">Clip settings</a>
      <a href="/clip-wall" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-caption text-accent underline">Open Clip Wall</a>
    </div>
  </div>;
}

const STATE_LABELS = { pending: "Waiting for Twitch to confirm", unconfirmed: "Check Twitch to confirm the result", failed: "Twitch couldn’t make this clip" };

function ClipRow({ clip, path }: { clip: TwitchGameClip; path: string }) {
  return <li className="min-w-0 space-y-2 rounded-md border border-border bg-bg-elevated px-3 py-2">
    <div className="space-y-0.5">
      <h3 className="break-words text-caption font-semibold text-text">{clip.title}</h3>
      <time dateTime={clip.createdAt} className="text-micro text-text-muted">{formatDateTime(clip.createdAt)}</time>
    </div>
    {clip.state === "created" && clip.url ? <>
      <div className="flex min-w-0 flex-wrap gap-2">
        <a href={clip.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-caption text-accent underline">Open on Twitch</a>
        <DockCopyText value={clip.url} label="Copy link" />
        <a href={`/clip-wall#add-clip=${twitchClipSlug(clip.url)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-caption text-accent underline">Add to Clip Wall</a>
      </div>
      <ClipDownloads path={`${path}/${encodeURIComponent(clip.id)}/download`} />
    </> : clip.state !== "created" ? <p className="text-caption text-text-muted">{STATE_LABELS[clip.state]}</p> : null}
  </li>;
}

type Format = "landscape" | "portrait";

function ClipDownloads({ path }: { path: string }) {
  const current = useRef<{ controller: AbortController; popup: Window | null } | null>(null);
  const [pending, setPending] = useState<Format | null>(null);
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => () => { current.current?.controller.abort(); current.current?.popup?.close(); }, []);

  async function download(format: Format) {
    if (current.current) return;
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    const controller = new AbortController();
    current.current = { controller, popup };
    setPending(format); setNotice(""); setFallback(null);
    try {
      const response = await fetchTwitchClipJson(path, controller.signal) as Partial<Record<Format, unknown>> | null;
      const url = twitchDownloadUrl(response?.[format]);
      if (controller.signal.aborted) return;
      if (!url) throw new Error("Format unavailable");
      if (!popup || popup.closed) setFallback(url);
      else { popup.location.replace(url); setNotice("Twitch download opened."); }
    } catch {
      popup?.close();
      if (!controller.signal.aborted) setNotice("Twitch couldn’t provide that format. Try again for a fresh link.");
    } finally {
      if (!controller.signal.aborted) { current.current = null; setPending(null); }
    }
  }

  return <div className="space-y-1">
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" className="min-h-11" disabled={pending !== null} onClick={() => void download("landscape")}>Download landscape</Button>
      <Button size="sm" variant="secondary" className="min-h-11" disabled={pending !== null} onClick={() => void download("portrait")}>Download vertical</Button>
    </div>
    {pending ? <p role="status" className="text-caption text-text-muted">Getting a fresh download link…</p> : null}
    {notice ? <p role="status" className="text-caption text-text-muted">{notice}</p> : null}
    {fallback ? <a href={fallback} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-caption text-accent underline" onClick={() => setFallback(null)}>Open download</a> : null}
  </div>;
}
