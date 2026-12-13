"use client";

import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { ExternalLink, Play, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { buttonClassName } from "@/components/ui/buttonStyles";
import { Select } from "@/components/ui/Select";
import { SkeletonBar, SkeletonCard, SkeletonRegion } from "@/components/ui/Skeleton";
import { CLIP_RACE_NAMES, clipUnitLabel, fetchTwitchClips, twitchClipSlug, type ClipRace, type TwitchClipSnapshot, type TwitchGameClip } from "@/lib/twitchClips";

const GRID = "grid gap-3 sm:grid-cols-2 xl:grid-cols-3";
const MESSAGE = "rounded-xl border border-border bg-bg-surface p-4 text-body text-text-muted";
const RACES = Object.keys(CLIP_RACE_NAMES) as ClipRace[];
const REFRESH_MS = 60_000;
const ClipSharing = lazy(() => import("./ClipSharing"));

export function TwitchClipWall() {
  const [snapshot, setSnapshot] = useState<TwitchClipSnapshot | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [race, setRace] = useState("");
  const [unit, setUnit] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [initialClip, setInitialClip] = useState("");
  const playTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    // Auth returns to an allowlisted query. The Dock passes only the clip
    // slug in a fragment. Neither entry point publishes a clip.
    const fromAuth = /^\?add=1(?:&clip=([\w-]{1,128}))?$/.exec(window.location.search);
    if (fromAuth) { setInitialClip(fromAuth[1] ?? ""); setSharing(true); }
    const reveal = () => {
      const match = /^#add-clip(?:=([\w-]{1,128}))?$/.exec(window.location.hash);
      if (match) { setInitialClip(match[1] ?? ""); setSharing(true); }
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = () => void fetchTwitchClips("/v1/game-clips", controller.signal).then(next => {
      if (!controller.signal.aborted) { setSnapshot(next); setUnavailable(false); }
    }, () => {
      if (!controller.signal.aborted) { setSnapshot(null); setUnavailable(true); }
    });
    load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") load(); }, REFRESH_MS);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [attempt]);

  if (unavailable) return <div className={`${MESSAGE} space-y-3`}>
    <p role="status">The clip wall is unavailable right now.</p>
    <Button variant="secondary" onClick={() => { setUnavailable(false); setAttempt(count => count + 1); }}>Retry clips</Button>
  </div>;
  if (!snapshot) return <SkeletonRegion label="Loading game clips" className="space-y-4">
    <SkeletonBar className="h-11 max-w-xl" />
    <div className={GRID}>{Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} className="h-40 space-y-3">
      <SkeletonBar className="h-6 w-2/3" /><SkeletonBar className="h-4 w-28" /><SkeletonBar className="h-11 w-40" />
    </SkeletonCard>)}</div>
  </SkeletonRegion>;
  const ranked = (snapshot.available ? snapshot.clips : []).filter(clip => clip.state === "created" && clip.url)
    .sort((a, b) => b.kills - a.kills || Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  const hasStats = ranked.some(clip => clip.race || clip.unit);
  const selectedRace = hasStats ? race : "";
  const units = [...new Set(ranked.flatMap(clip => clip.unit && (!selectedRace || selectedRace === clip.race) ? [clip.unit] : []))]
    .sort((a, b) => clipUnitLabel(a).localeCompare(clipUnitLabel(b)));
  const selectedUnit = units.includes(unit) ? unit : "";
  const filtered = ranked.filter(clip => (!selectedRace || selectedRace === clip.race) && (!selectedUnit || clip.unit === selectedUnit));
  const selectedClip = filtered.find(clip => clip.id === playing);
  function refreshWall() {
    setRace(""); setUnit(""); setPlaying(null);
    setAttempt(count => count + 1);
  }
  return <div className="min-w-0 space-y-4">
    <div id="add-clip" className="scroll-mt-28 space-y-3">
      {!snapshot.available ? <p role="status" className={MESSAGE}>The clip wall is currently closed.</p> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Button variant={sharing || !snapshot.available ? "secondary" : "primary"} aria-expanded={sharing} aria-controls="clip-sharing"
          onClick={() => { setInitialClip(""); setSharing(value => !value); }}>
          {sharing ? <X aria-hidden className="h-4 w-4" /> : snapshot.available ? <Plus aria-hidden className="h-4 w-4" /> : null}
          {sharing ? "Close" : snapshot.available ? "Add a clip" : "Manage my clips"}
        </Button>
        <Link href="/help/twitch-game-clips#clip-wall" className="inline-flex min-h-11 items-center text-caption text-accent underline">How to share clips</Link>
      </div>
      <div id="clip-sharing" hidden={!sharing}>
        {sharing ? <Suspense fallback={<p role="status" className={MESSAGE}>Loading clip sharing…</p>}>
          <ClipSharing key={initialClip} initialClip={initialClip} available={snapshot.available} clips={ranked} onChange={refreshWall} />
        </Suspense> : null}
      </div>
    </div>
    {snapshot.available && !ranked.length && !sharing ? <div className={`${MESSAGE} space-y-1`}>
      <h2 className="font-semibold text-text">No clips have been shared this week.</h2>
      <p>Choose <strong>Add a clip</strong> to pick a recent highlight or paste a Twitch clip link. Older clips are welcome.</p>
      <details>
        <summary className="min-h-11 cursor-pointer content-center text-caption font-semibold text-accent">Why didn’t my game show up?</summary>
        <p className="max-w-prose text-caption">An SC2 replay records game events. Automatic clips need Twitch video from the same live 1v1 and one unit with 5+ kills in 3 seconds. Open <strong>Add a clip</strong> to check your settings or share a clip with any kill count.</p>
      </details>
    </div> : null}
    {hasStats ? <div className="grid max-w-xl gap-3 sm:grid-cols-2">
      <label className="min-w-0 space-y-1 text-caption font-semibold">Race
        <Select className="min-h-11" value={race} onChange={event => { setRace(event.target.value); setUnit(""); setPlaying(null); }}>
          <option value="">All races</option>{RACES.map(key => <option key={key} value={key}>{CLIP_RACE_NAMES[key]}</option>)}
        </Select>
      </label>
      <label className="min-w-0 space-y-1 text-caption font-semibold">Unit
        <Select className="min-h-11" value={selectedUnit} onChange={event => { setUnit(event.target.value); setPlaying(null); }}>
          <option value="">All units</option>{units.map(value => <option key={value} value={value}>{clipUnitLabel(value)}</option>)}
        </Select>
      </label>
    </div> : null}
    {selectedClip ? <ClipPlayer clip={selectedClip} close={() => { setPlaying(null); playTrigger.current?.focus(); }} /> : null}
    {ranked.length ? <p aria-live="polite" className="text-caption text-text-muted">{filtered.length} {filtered.length === 1 ? "clip" : "clips"} · {hasStats ? "Most kills first" : "Newest shares first"}</p> : null}
    {filtered.length ? <ul className={GRID}>{filtered.map(clip => <ClipCard key={clip.id} clip={clip} onPlay={event => {
      playTrigger.current = event.currentTarget; setPlaying(clip.id);
    }} />)}</ul>
      : ranked.length ? <div className={MESSAGE}><p role="status">No clips match these filters.</p>
        <Button className="mt-2" variant="secondary" onClick={() => { setRace(""); setUnit(""); }}>Clear filters</Button>
      </div> : null}
  </div>;
}

function ClipCard({ clip, onPlay }: { clip: TwitchGameClip; onPlay: (event: MouseEvent<HTMLButtonElement>) => void }) {
  const details = [clip.race && CLIP_RACE_NAMES[clip.race], clip.unit && clipUnitLabel(clip.unit)].filter(Boolean).join(" · ");
  return <li className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-bg-surface p-4">
    <div className="min-w-0 space-y-1">
      {clip.kills > 0 ? <p className="text-caption font-semibold tabular-nums text-accent">{clip.kills} {clip.kills === 1 ? "kill" : "kills"}</p> : null}
      <h2 className="break-words text-base font-semibold text-text">{clip.title}</h2>
      <p className="break-words text-caption text-text-muted">{[clip.channel, details].filter(Boolean).join(" · ")}</p>
    </div>
    <div className="flex min-w-0 flex-wrap gap-2">
      <Button variant="secondary" className="hidden min-h-11 sm:inline-flex" aria-label={`Play ${clip.title} here`} onClick={onPlay}><Play aria-hidden className="h-4 w-4" /> Play here</Button>
      {clip.url ? <a href={clip.url} target="_blank" rel="noopener noreferrer" aria-label={`Watch ${clip.title} on Twitch`} className={buttonClassName({ variant: "secondary", className: "min-h-11" })}>
        Watch on Twitch <ExternalLink aria-hidden className="h-4 w-4" />
      </a> : null}
    </div>
  </li>;
}

function ClipPlayer({ clip, close }: { clip: TwitchGameClip; close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [clip.id]);
  const slug = twitchClipSlug(clip.url);
  if (!slug) return null;
  const params = new URLSearchParams({ clip: slug, parent: window.location.hostname, autoplay: "false" });
  return <section aria-label="Selected clip" className="hidden space-y-3 rounded-xl border border-border bg-bg-surface p-4 sm:block">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 ref={heading} tabIndex={-1} className="min-w-0 break-words text-base font-semibold">{clip.title}</h2>
      <Button variant="secondary" className="min-h-11" onClick={close}>Close player</Button>
    </div>
    <iframe title={`Twitch clip: ${clip.title}`} src={`https://clips.twitch.tv/embed?${params}`} allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin" className="aspect-video min-h-[300px] w-full rounded-lg border-0 bg-black" />
  </section>;
}
