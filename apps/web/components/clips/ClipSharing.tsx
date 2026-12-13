"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { ExternalLink } from "lucide-react";
import { Button, LinkButton } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { signInHref } from "@/lib/authLinks";
import { useApi, type ClientApiError } from "@/lib/clientApi";
import { formatDate } from "@/lib/i18n/format";
import { CLIP_NOTICES } from "@/lib/twitchClipNotices";
import { twitchClipSlug, type TwitchClipSnapshot, type TwitchGameClip } from "@/lib/twitchClips";
import { ClipConnection } from "./ClipConnection";

const API = "/v1/me/twitch-clips";
const READ = { revalidateOnFocus: false, shouldRetryOnError: false };
const TIMEOUT = { timeoutMs: 20_000 };
const LINK = "inline-flex min-h-11 items-center gap-1 text-caption text-accent underline";
const HINT = "text-caption text-text-muted";
const INVALID = "Paste a Twitch clip link from clips.twitch.tv or twitch.tv. Channel and video links won’t work.";
type Shares = TwitchClipSnapshot & { permission: boolean; automatic?: { sharing: boolean; reason: string | null } };
type Props = { available: boolean; initialClip: string; clips: TwitchGameClip[]; onChange: () => void };
type Feedback = { error: boolean; text: string; reconnect?: boolean };

function shareError(error: ClientApiError) {
  switch (error.code) {
    case "invalid_clip_id": return INVALID;
    case "clip_unavailable": return "Check that the clip is available on Twitch and comes from a StarCraft II stream on your connected channel.";
    case "clip_wall_limit": return "You have 40 active shares. Remove one before adding another.";
    case "clip_wall_closed": return "The clip wall is currently closed.";
    case "clips_permission_required": return "Reconnect Twitch clips, then try again.";
    case "clip_wall_changed": return "Your sharing settings changed. Refresh the page and try again.";
  }
  return error.status === 429 ? "Please wait a minute before trying again." : "Couldn’t update the wall. Check your shares and try again.";
}

export default function ClipSharing(props: Props) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const destination = "/clip-wall?add=1" + (props.initialClip ? "&clip=" + props.initialClip : "");
  return <section aria-label="Clip sharing" className="max-w-2xl space-y-3 rounded-xl border border-border bg-bg-surface p-4">
    <h2 className="font-display text-h3 font-semibold">{props.available ? "Share a Twitch clip" : "Manage my clips"}</h2>
    {!isLoaded ? <p className={HINT} role="status">Checking sign-in…</p>
      : isSignedIn && userId ? <OwnerSharing {...props} key={userId} owner={userId} />
      : <>
        <p className={HINT}>Sign in to manage your shares or choose a StarCraft II clip from your own Twitch channel.</p>
        <LinkButton href={signInHref(destination)}>Sign in to continue</LinkButton>
      </>}
  </section>;
}

function OwnerSharing({ owner, available, initialClip, clips, onChange }: Props & { owner: string }) {
  const wall = useApi<Shares>(API + "/wall", READ, TIMEOUT);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const data = wall.data;
  const open = available && data?.available;
  const notice = CLIP_NOTICES.get(data?.automatic?.reason ?? "");
  const auto = new Set(clips.filter(clip => clip.kills >= 5).map(clip => clip.id));
  const shared = new Set(data?.clips.map(clip => clip.id));

  async function update(clipId: string, remove: boolean) {
    if (pending || !data) return false;
    setPending(clipId);
    setFeedback(null);
    try {
      const body = JSON.stringify({ clipId });
      const otherClips = data.clips.filter(clip => clip.id !== clipId);
      if (remove) {
        await wall.request({ method: "DELETE", body });
        await wall.mutate({ ...data, clips: otherClips }, { revalidate: false });
        setFeedback({ error: false, text: auto.has(clipId)
          ? "Individual share removed. This clip is still listed through automatic sharing."
          : "Removed from the wall. The original clip is still on Twitch." });
      } else {
        const { clip, added } = await wall.request<{ clip: TwitchGameClip; added: boolean }>({ method: "POST", body });
        await wall.mutate({ ...data, clips: [clip, ...otherClips] }, { revalidate: false });
        setFeedback({ error: false, text: added ? `Shared “${clip.title}” on the wall.` : "You already shared this clip." });
      }
      onChange();
      return true;
    } catch (error) {
      const failure = error as ClientApiError;
      setFeedback({ error: true, text: shareError(failure), reconnect: failure.code === "clips_permission_required" });
      void wall.mutate();
      return false;
    } finally { setPending(null); }
  }

  if (!data) return wall.error ? <>
    <p role="alert" className="text-caption text-danger">Couldn’t load your shares.</p>
    <Button variant="secondary" onClick={() => void wall.mutate()}>Retry</Button>
  </> : <p className={HINT} role="status">Checking your Twitch connection…</p>;

  return <>
    {open && !data.permission ? <>
      <p className={HINT}>Connect your Twitch channel, approve clip access, then refresh permission here. Automatic sharing stays off unless you enable it.</p>
      <ClipConnection owner={owner} available permission={false} refreshing={wall.isValidating} refresh={() => void wall.mutate()} />
    </> : null}
    {open && data.permission ? <ClipPicker owner={owner} initialClip={initialClip} pending={pending} shared={shared} auto={auto}
      reconnect={!!feedback?.reconnect} clearFeedback={() => setFeedback(null)} share={id => update(id, false)} /> : null}
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={`break-words text-caption font-semibold ${feedback.error ? "text-danger" : "text-accent"}`}>{feedback.text}</p> : null}
    {data.clips.length ? <div className="border-t border-border pt-3">
      <h3 className="font-semibold">Clips you shared</h3>
      <ul className="max-h-64 divide-y divide-border overflow-y-auto">
        {data.clips.map(clip => <li key={clip.id} className="flex items-center justify-between gap-2 py-1">
          <a className={`${LINK} min-w-0 break-words`} href={`https://clips.twitch.tv/${clip.id}`} target="_blank" rel="noopener noreferrer">
            <span className="min-w-0">{clip.title}</span><ExternalLink aria-hidden className="h-3.5 w-3.5 shrink-0" />
          </a>
          <Button size="sm" variant="secondary" className="min-h-11 shrink-0" aria-label={`Remove ${clip.title} from the wall`}
            disabled={pending !== null} loading={pending === clip.id} onClick={() => void update(clip.id, true)}>Remove</Button>
        </li>)}
      </ul>
    </div> : !open ? <p className={HINT}>You have no active shares.</p> : null}
    {open ? <div className="border-t border-border pt-3">
      <h3 className="text-caption font-semibold">{data.automatic?.sharing ? "Automatic sharing is on" : "Automatic highlights"}</h3>
      {notice ? <p className={HINT} role="status">{notice}</p> : null}
      <p className={HINT}>One unit must get 5+ kills in 3 seconds during a live 1v1. Twitch needs a published recording of that stream. Replays alone can’t create video clips.</p>
      <Link href="/settings?tab=chat#twitch-clips" className={LINK}>{data.automatic?.sharing ? "Clip settings" : "Set up automatic sharing"}</Link>
    </div> : null}
  </>;
}

function ClipPicker({ owner, initialClip, pending, shared, auto, reconnect, clearFeedback, share }: {
  owner: string; initialClip: string; pending: string | null; shared: Set<string>; auto: Set<string>; reconnect: boolean;
  clearFeedback: () => void; share: (id: string) => Promise<boolean>;
}) {
  const fieldId = useId();
  const [paste, setPaste] = useState(!!initialClip);
  const [url, setUrl] = useState(initialClip ? `https://clips.twitch.tv/${initialClip}` : "");
  const [selected, setSelected] = useState("");
  const [invalid, setInvalid] = useState(false);
  const recent = useApi<TwitchClipSnapshot & { popular?: boolean }>(paste ? null : API + "/recent", READ, TIMEOUT);
  const options = recent.data?.clips ?? [];
  const useLink = paste || (!options.length && !recent.isLoading);
  const picked = useLink ? undefined : options.find(clip => clip.id === selected);
  const clipId = useLink ? twitchClipSlug(url.trim()) : picked?.id;
  const duplicate = !!clipId && (shared.has(clipId) || auto.has(clipId));
  const busy = pending !== null;
  const sharing = busy && !shared.has(pending);

  // Twitch can revoke access after the stored grant was checked.
  if (reconnect || recent.error?.code === "clips_permission_required") return <>
    {!reconnect ? <p role="alert" className={HINT}>Reconnect your Twitch channel to load clips.</p> : null}
    <ClipConnection owner={owner} available permission refreshing={recent.isValidating}
      refresh={() => { clearFeedback(); if (!paste) void recent.mutate(); }} />
  </>;

  async function submit() {
    if (!clipId) { setInvalid(true); return; }
    if (!duplicate && await share(clipId)) { setUrl(""); setSelected(""); }
  }

  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(); }} noValidate>
    <p className={HINT}>Choose any StarCraft II clip from your channel. There’s no kill minimum. Your channel and the Twitch title will be public here for up to seven days.</p>
    {!paste && recent.error ? <p role="alert" className={HINT}>Couldn’t load recent clips. Paste a link or retry.</p>
      : !paste && !options.length && !recent.isLoading ? <p role="status" className={HINT}>No clips to suggest. Paste a clip link, or make a clip from a saved broadcast on Twitch first.</p> : null}
    {useLink ? <div className="space-y-1">
      <label htmlFor={fieldId} className="text-caption font-semibold">Twitch clip link</label>
      <Input id={fieldId} className="min-h-11" type="url" maxLength={500} placeholder="https://clips.twitch.tv/…" disabled={busy}
        autoComplete="off" autoCapitalize="none" spellCheck={false} value={url} invalid={invalid} aria-describedby={`${fieldId}-hint`}
        onChange={event => { setUrl(event.target.value); setInvalid(false); clearFeedback(); }} />
      <p id={`${fieldId}-hint`} className={invalid ? "text-caption text-danger" : HINT} role={invalid ? "alert" : undefined}>
        {invalid ? INVALID : "On Twitch, open a clip and choose Share → Copy link."}
      </p>
    </div> : recent.isLoading ? <p className={HINT} role="status">Looking for recent clips…</p>
      : <div className="min-w-0 space-y-1">
        <label htmlFor={fieldId} className="text-caption font-semibold">{recent.data?.popular ? "Popular clips from your channel" : "Recent clips from your channel"}</label>
        <Select id={fieldId} className="min-h-11" disabled={busy} value={selected} onChange={event => { setSelected(event.target.value); clearFeedback(); }}>
          <option value="">{recent.data?.popular ? "Choose a clip from any date" : "Choose a clip from the past 30 days"}</option>
          {options.map(clip => <option key={clip.id} value={clip.id}>{clip.title} · {formatDate(clip.createdAt)}</option>)}
        </Select>
        {picked ? <p className="break-words text-caption text-text-muted">{picked.title} · {picked.channel}</p> : null}
      </div>}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {paste || !useLink ? <Button size="sm" variant="secondary" className="min-h-11" disabled={busy}
        onClick={() => { setPaste(!paste); setInvalid(false); clearFeedback(); }}>{paste ? "Choose from my clips" : "Paste a link"}</Button>
        : <Button variant="secondary" size="sm" className="min-h-11" disabled={busy || recent.isValidating} onClick={() => void recent.mutate()}>Refresh recent clips</Button>}
      {clipId ? <a className={LINK} href={`https://clips.twitch.tv/${clipId}`} target="_blank" rel="noopener noreferrer">
        Preview on Twitch <ExternalLink aria-hidden className="h-3.5 w-3.5" />
      </a> : null}
    </div>
    {duplicate ? <p role="status" className={HINT}>{auto.has(clipId) ? "This clip is already on the wall through automatic sharing." : "You already shared this clip."}</p> : null}
    <Button type="submit" className="w-full sm:w-auto" loading={sharing} disabled={busy || duplicate || (useLink ? !url.trim() : !clipId)}>
      {sharing ? "Sharing…" : "Share publicly"}
    </Button>
  </form>;
}
