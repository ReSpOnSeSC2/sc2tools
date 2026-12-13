"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { ClipConnection } from "@/components/clips/ClipConnection";
import { Input } from "@/components/ui/Input";
import { LazyHelpLink } from "@/components/help/LazyHelpLink";
import { useApi } from "@/lib/clientApi";
import { useSaveSource } from "./SettingsContext";

const MOMENTS = { burst: "One unit gets 5+ kills in 3 seconds", fight: "A decisive fight", win: "The game ends in a win" } as const;
type Moment = keyof typeof MOMENTS;
type ClipPreferences = { enabled: boolean; public: boolean; duration: number; moments: Moment[] };
type ClipStatus = ClipPreferences & { available: boolean; permission: boolean };
const DEFAULTS: ClipPreferences = { enabled: false, public: false, duration: 45, moments: ["burst", "fight", "win"] };
const CHECKBOX = "h-5 w-5 shrink-0 accent-accent";
const ROW = "flex min-h-11 min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5 text-caption";
const API = "/v1/me/twitch-clips";

export function SettingsTwitchClips() {
  const { userId } = useAuth();
  return userId ? <ClipEditor key={userId} owner={userId} /> : null;
}

function preferences(status?: ClipStatus): ClipPreferences {
  return status ? { enabled: status.enabled, public: status.public, duration: status.duration, moments: status.moments } : DEFAULTS;
}

function ClipEditor({ owner }: { owner: string }) {
  const query = useApi<ClipStatus>(API, { revalidateOnFocus: false }, { timeoutMs: 20_000 });
  const status = query.data;
  const [draft, setDraft] = useState<ClipPreferences | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const id = useId();

  const current = preferences(status);
  const next = draft ?? current;
  const momentsChanged = next.moments.length !== current.moments.length || next.moments.some(value => !current.moments.includes(value));
  const patch = { ...(next.enabled !== current.enabled ? { enabled: next.enabled } : {}), ...(next.public !== current.public ? { public: next.public } : {}),
    ...(next.duration !== current.duration ? { duration: next.duration } : {}), ...(momentsChanged ? { moments: next.moments } : {}) };
  const blocked = next.duration < 5 || next.duration > 60 || !Number.isInteger(next.duration) ? "Enter a length from 5 to 60 seconds"
    : next.enabled && !next.moments.length ? "Choose at least one moment" : null;
  const edit = (value: Partial<ClipPreferences>) => { setDraft({ ...next, ...value }); setFeedback(null); };
  useSaveSource("chat", {
    label: "Twitch clips", dirty: Object.keys(patch).length > 0, blocked, order: 4,
    save: async () => {
      try {
        const result = await query.request<ClipStatus>({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
        await query.mutate(result, { revalidate: false });
        setDraft(null); setFeedback({ text: "Twitch clip settings saved.", error: false });
        return true;
      } catch (error) {
        setFeedback({ text: (error as { message?: string })?.message || "Couldn’t save Twitch clip settings.", error: true });
        return false;
      }
    },
    reset: () => setDraft(null),
  }, "twitch-clips");

  return <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3 rounded-lg border border-border bg-bg-surface p-3">
    <div className="space-y-1">
      <h3 id={`${id}-title`} className="text-body font-semibold">Twitch game clips</h3>
      <p className="text-caption text-text-muted">Save your changes to clip up to one moment per new live 1v1. Keep the desktop app running and set Twitch to store and publish past broadcasts. Check Stream Dock → Clips for results.</p>
    </div>
    <ClipConnection owner={owner} available={!!status?.available} permission={!!status?.permission}
      refreshing={query.isValidating} refresh={() => void query.mutate()} />
    {status?.available === false ? <p className="text-caption text-text-muted">Twitch clip creation is paused on the server.</p> : null}
    {!status && query.isLoading ? <p role="status" className="text-caption text-text-muted">Loading clip settings…</p> : null}
    {query.error ? <p role="alert" className="text-caption text-danger">{query.error.message}</p> : null}
    <fieldset disabled={!status} className="space-y-3">
      <label className={ROW}><input className={CHECKBOX} type="checkbox" checked={next.enabled} disabled={!next.enabled && !status?.permission}
        onChange={event => edit({ enabled: event.target.checked })} /> Create clips after live games</label>
      <label className="grid max-w-xs gap-1 text-caption" htmlFor={`${id}-duration`}>Clip length (seconds)
        <Input id={`${id}-duration`} type="number" min={5} max={60} step={1} value={next.duration || ""} onChange={event => edit({ duration: Number(event.target.value) })} />
      </label>
      <fieldset className="space-y-1.5">
        <legend className="text-caption font-semibold">Moments to clip</legend>
        {Object.entries(MOMENTS).map(([key, label]) => {
          const kind = key as Moment;
          return <label key={key} className={ROW}><input className={CHECKBOX} type="checkbox" checked={next.moments.includes(kind)}
            onChange={event => edit({ moments: event.target.checked ? [...next.moments, kind] : next.moments.filter(value => value !== kind) })} />{label}</label>;
        })}
      </fieldset>
      <div className="space-y-1"><label className={ROW}><input className={CHECKBOX} type="checkbox" checked={next.public} disabled={!next.public && !status?.permission}
        onChange={event => edit({ public: event.target.checked })} /> List my clips on the public clip wall</label>
        <p className="text-caption text-text-muted">The wall shows confirmed 5+ kill clips for seven days. For new highlights, turn on clip creation and select the 5+ kills option above. Your channel may also appear in Streams as an SC2 Tools player. Turning this off removes all your clips from the wall, including individual shares.</p></div>
    </fieldset>
    <p className="text-caption text-text-muted">Want to choose your own highlights? <Link href="/clip-wall#add-clip" className="text-accent underline">Add a clip or manage your shares</Link> without enabling automatic sharing.</p>
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-caption text-danger" : "text-caption text-text-muted"}>{feedback.text}</p> : null}
    <LazyHelpLink slug="twitch-game-clips" className="inline-flex min-h-11 items-center underline">Twitch game clips help</LazyHelpLink>
  </section>;
}
