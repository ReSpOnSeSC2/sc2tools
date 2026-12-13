"use client";

import { useId, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LazyHelpLink } from "@/components/help/LazyHelpLink";
import { apiCall, useApi, useOwnerRequestScope } from "@/lib/clientApi";
import { useSaveSource } from "./SettingsContext";

const MOMENTS = { burst: "A unit gets five or more kills", fight: "A decisive fight", win: "The game ends in a win" } as const;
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
  const { getToken } = useAuth();
  const runOwned = useOwnerRequestScope(owner, getToken);
  const query = useApi<ClipStatus>(API, { revalidateOnFocus: false }, { timeoutMs: 20_000 });
  const status = query.data;
  const [draft, setDraft] = useState<ClipPreferences | null>(null);
  const [connectBusy, setConnectBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const popup = useRef<Window | null>(null);
  const id = useId();
  useEffect(() => () => { popup.current?.close(); }, []);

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

  async function connect() {
    if (connectBusy) return;
    popup.current?.close();
    const opened = window.open("", "sc2tools-twitch-clips", "popup,width=620,height=760");
    if (!opened) { setFeedback({ text: "Allow popups for SC2 Tools, then try again.", error: true }); return; }
    popup.current = opened;
    setConnectBusy(true); setFeedback(null);
    try {
      const result = await runOwned(owner, (token, signal) => apiCall<{ authorizeUrl: string }>(token, "/v1/me/integrations/twitch/connect", {
        method: "POST", body: JSON.stringify({ purpose: "clips" }), signal,
      }), 20_000);
      const url = new URL(result.authorizeUrl);
      if (url.origin !== "https://id.twitch.tv" || url.pathname !== "/oauth2/authorize" || url.username || url.password) throw new Error("Invalid Twitch authorization address.");
      opened.opener = null;
      opened.location.replace(url.href);
      setFeedback({ text: "Complete the Twitch connection, then refresh permission here.", error: false });
    } catch (error) {
      opened.close();
      setFeedback({ text: (error as { message?: string })?.message || "Couldn’t open the Twitch connection.", error: true });
    } finally { setConnectBusy(false); }
  }

  return <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3 rounded-lg border border-border bg-bg-surface p-3">
    <div className="space-y-1">
      <h3 id={`${id}-title`} className="text-body font-semibold">Twitch game clips</h3>
      <p className="text-caption text-text-muted">Save your changes to clip one selected moment per live 1v1. Keep the desktop app running and enable past broadcasts on Twitch. Check Stream Dock → Clips for results.</p>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" className="min-h-11" disabled={connectBusy || !status?.available} onClick={() => void connect()}>{status?.permission ? "Reconnect clips" : "Connect clips"}</Button>
      <Button variant="secondary" className="min-h-11" disabled={query.isValidating || connectBusy} onClick={() => void query.mutate()}>Refresh clip permission</Button>
    </div>
    {status?.available === false ? <p className="text-caption text-text-muted">Twitch clip creation is paused on the server.</p> : null}
    {!status && query.isLoading ? <p role="status" className="text-caption text-text-muted">Loading clip settings…</p> : null}
    {query.error ? <p role="alert" className="text-caption text-danger">{query.error.message}</p> : null}
    <fieldset disabled={!status || connectBusy} className="space-y-3">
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
        <p className="text-caption text-text-muted">The wall shows clips with five or more kills from the past seven days. Turn this off to remove your channel and clips from the wall.</p></div>
    </fieldset>
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-caption text-danger" : "text-caption text-text-muted"}>{feedback.text}</p> : null}
    <LazyHelpLink slug="twitch-game-clips" className="inline-flex min-h-11 items-center underline">Twitch game clips help</LazyHelpLink>
  </section>;
}
