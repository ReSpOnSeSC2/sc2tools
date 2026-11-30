"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { apiCall, useApi, useOwnerRequestScope } from "@/lib/clientApi";
import { parseTwitchClips, type TwitchGameClip } from "@/lib/twitchClips";
import type { DiscordHook } from "@/components/integrations/DiscordSettings";

export function StreamTwitchClips({ streamId, clips }: { streamId: string; clips: TwitchGameClip[] }) {
  const [open, setOpen] = useState(false);
  const confirmed = parseTwitchClips({ available: true, clips }).clips.filter(row => row.state === "created" && row.url);
  if (!confirmed.length) return null;
  return <Card>
    <h2 className="mb-2 text-body font-semibold text-text">Twitch clips from this stream</h2>
    <ul className="space-y-1">
      {confirmed.map(clip => <li key={clip.id} className="min-w-0">
        <a href={clip.url ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 break-words items-center text-caption text-accent underline">{clip.title}</a>
      </li>)}
    </ul>
    <details className="mt-2 space-y-2" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer content-center text-caption font-semibold">Post a clip to Discord</summary>
      {open ? <DiscordClipForm streamId={streamId} clips={confirmed} /> : null}
    </details>
  </Card>;
}

function DiscordClipForm({ streamId, clips }: { streamId: string; clips: TwitchGameClip[] }) {
  const { userId, getToken } = useAuth();
  const runOwned = useOwnerRequestScope(userId ?? null, getToken);
  const { data, error, isLoading } = useApi<{ available: boolean; hooks: DiscordHook[] }>("/v1/me/integrations/discord", { shouldRetryOnError: false });
  const channels = data?.available ? data.hooks.filter(hook => hook.enabled && hook.status === "active" && hook.events.result && hook.options.replayLink) : [];
  const [clipId, setClipId] = useState("");
  const [hookId, setHookId] = useState("");
  const [posting, setPosting] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const channel = channels.find(row => row.id === hookId);

  async function post() {
    if (posting || !userId || !channel || !clips.some(row => row.id === clipId)) return;
    setPosting(true); setFeedback(null);
    try {
      const result = await runOwned(userId, (token, signal) => apiCall<{ queued: number }>(token,
        `/v1/reports/streams/${encodeURIComponent(streamId)}/clips/discord`, {
          method: "POST", body: JSON.stringify({ hookId: channel.id, clipId }), signal,
        }), 15_000);
      setFeedback({ error: false, text: result.queued ? `Clip queued for ${channel.label}.` : `This clip was already queued or posted to ${channel.label}.` });
    } catch (failure) {
      setFeedback({ error: true, text: (failure as { message?: string })?.message || "Couldn’t queue the clip." });
    } finally { setPosting(false); }
  }

  if (isLoading) return <p role="status" className="text-caption text-text-muted">Loading Discord channels…</p>;
  if (error) return <p role="alert" className="text-caption text-danger">Couldn’t read the Discord settings.</p>;
  if (!channels.length) return <p className="text-caption text-text-muted">Enable results and replay links for a channel in Discord settings first.</p>;
  return <div className="space-y-2">
    <div className="grid max-w-xl gap-2 sm:grid-cols-2">
      <label className="min-w-0 space-y-1 text-caption">Clip
        <Select className="min-h-11" value={clipId} disabled={posting} onChange={event => setClipId(event.target.value)}>
          <option value="">Choose a clip</option>{clips.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
        </Select>
      </label>
      <label className="min-w-0 space-y-1 text-caption">Discord channel
        <Select className="min-h-11" value={hookId} disabled={posting} onChange={event => setHookId(event.target.value)}>
          <option value="">Choose a channel</option>{channels.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </Select>
      </label>
    </div>
    <Button size="sm" variant="secondary" className="min-h-11" loading={posting} disabled={!channel || !clipId} onClick={() => void post()}>
      {channel ? `Post to ${channel.label}` : "Post clip"}
    </Button>
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-caption text-danger" : "text-caption text-text-muted"}>{feedback.text}</p> : null}
  </div>;
}
