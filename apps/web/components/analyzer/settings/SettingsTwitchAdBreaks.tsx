"use client";

import { useId } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { SkeletonBar, SkeletonRegion } from "@/components/ui/Skeleton";
import { Toggle } from "@/components/ui/Toggle";
import { delayChoices, gapChoices, lengthChoices, lengthLabel, receiptText, type AdBreakSettings, type AdBreakSettingsView } from "@/lib/twitchAdBreaks";
import { useTwitchAdBreakSettings } from "./twitchAdBreakSettingsModel";

/** What the streamer can do next, in the order the steps happen. */
function permissionText(status: AdBreakSettingsView): string {
  if (!status.serverEnabled) return "Ad breaks are paused by the server owner. Nothing here can start one until they are turned on.";
  if (!status.connected) return "Twitch is not connected. Connect ad breaks to link your channel and ask for the ad permission in one step.";
  if (!status.permission) return "Twitch is connected, but ad breaks have not been allowed. Connect ad breaks to approve the permission.";
  return "Twitch has allowed ad breaks from SC2 Tools.";
}

export function SettingsTwitchAdBreaks() {
  const { isLoaded, userId } = useAuth();
  if (!isLoaded) return <SkeletonRegion label="Loading account"><SkeletonBar className="h-24 w-full" /></SkeletonRegion>;
  return userId ? <AdBreakEditor key={userId} owner={userId} /> : <p className="text-caption">Sign in to manage ad breaks.</p>;
}

function AdBreakEditor({ owner }: { owner: string }) {
  const id = useId();
  const { status, busy, error, message, refresh, save, connect } = useTwitchAdBreakSettings(owner);
  const canSwitchOn = status?.reason === null;
  const change = (patch: Partial<AdBreakSettings>) => { if (status) void save({ ...status.settings, ...patch }); };
  const last = receiptText(status?.last ?? null);
  return <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3 rounded-lg border border-border bg-bg-surface p-3">
    <div className="space-y-1">
      <h3 id={`${id}-title`} className="text-body font-semibold">Between-game ad breaks</h3>
      <p className="text-caption text-text-muted">After a game you played is uploaded, SC2 Tools waits a few seconds and asks Twitch to run one ad break, so ads land between games instead of in the middle of one. The Stream Dock shows a countdown so you know when to hold your next game. Ad breaks start off.</p>
    </div>
    {status ? <p role="status" className="rounded-md border border-border bg-bg-elevated px-3 py-2 text-caption">{permissionText(status)}</p>
      : busy ? <SkeletonRegion label="Checking ad break status"><SkeletonBar className="h-10 w-full" /></SkeletonRegion> : null}
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" className="min-h-11" disabled={busy || !status?.serverEnabled} onClick={() => void connect()}>
        {status?.permission ? "Reconnect ad breaks" : "Connect ad breaks"}
      </Button>
      <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void refresh()}>Refresh status</Button>
    </div>
    <label htmlFor={`${id}-switch`} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-border px-3 text-caption">
      <span className="min-w-0">Run an ad break after each game</span>
      <Toggle id={`${id}-switch`} checked={status?.settings.enabled === true} disabled={busy || !status || !status.settings.enabled && !canSwitchOn} onChange={enabled => change({ enabled })} />
    </label>
    {status ? <div className="grid gap-3 sm:grid-cols-3">
      <label className="min-w-0 text-caption">Break length
        <Select className="mt-1 min-h-11 w-full" value={status.settings.lengthSec} disabled={busy} onChange={event => change({ lengthSec: Number(event.target.value) })}>
          {lengthChoices(status).map(value => <option key={value} value={value}>{lengthLabel(value)}</option>)}
        </Select>
      </label>
      <label className="min-w-0 text-caption">Wait after the game
        <Select className="mt-1 min-h-11 w-full" value={status.settings.delaySec} disabled={busy} onChange={event => change({ delaySec: Number(event.target.value) })}>
          {delayChoices(status).map(value => <option key={value} value={value}>{value} seconds</option>)}
        </Select>
      </label>
      <label className="min-w-0 text-caption">At most one break every
        <Select className="mt-1 min-h-11 w-full" value={status.settings.minGapMin} disabled={busy} onChange={event => change({ minGapMin: Number(event.target.value) })}>
          {gapChoices(status).map(value => <option key={value} value={value}>{value} minutes</option>)}
        </Select>
      </label>
    </div> : null}
    <p className="text-caption text-text-muted">Every change saves as soon as you make it. A break is skipped when your next game has already started, when your channel is offline, or when your last break was too recent. Twitch runs ad breaks only for Affiliate and Partner channels, and its own scheduled ads keep their own timer.</p>
    {last ? <p className="text-caption">{last}</p> : null}
    {error ? <p role="alert" className="text-caption text-danger">{error}</p> : null}
    {message ? <p role="status" className="text-caption text-success">{message}</p> : null}
  </section>;
}
