"use client";

import { useRef, useState, type FormEvent, type MouseEventHandler } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { apiCall, useApi, useOwnerRequestScope, type ClientApiError } from "@/lib/clientApi";

const PATH = "/v1/me/replay-watch";
type Action = "open" | "save";
type Device = { id: string; label: string; online: boolean };
type Result = { code: string; build?: number };

const resultText: Record<string, string> = {
  opened: "Sent to StarCraft II on your PC.",
  queued: "Added to your PC’s Watch later queue. The desktop agent saves it when it connects.",
  saved: "Saved to Watch later on your PC. Open it from there when you’re ready.",
  install_unknown: "Saved to Watch later. The agent couldn’t locate your StarCraft II installation.",
  open_failed: "Saved to Watch later. Windows couldn’t open the replay. Check which app opens .SC2Replay files.",
  not_found: "This replay is unavailable. You can check whether its original is still available for download.",
  invalid_original: "The downloaded file couldn’t be read as a StarCraft II replay.",
  download_failed: "Your PC couldn’t download this replay. Use Download replay or try again.",
  folder_unavailable: "Your PC couldn’t write to Watch later outside the folders it syncs.",
  owner_changed: "The desktop pairing changed. Refresh the PC list and try again.",
  busy: "Your PC is already fetching a replay. Try again in a moment.",
  agent_offline: "The selected PC is offline. Send it to Watch later or use Download replay.",
  device_unavailable: "This PC is no longer paired. Refresh the PC list to continue.",
  replay_watch_queue_full: "This PC’s Watch later queue is full. Let the desktop agent catch up, then try again.",
  agent_ack_unknown: "Your PC didn’t confirm the request. Check StarCraft II or Watch later on the PC.",
};

export default function ReplayWatchDialog({ gameId, handle, close, download }: {
  gameId: string; handle?: string; close: () => void; download?: MouseEventHandler<HTMLButtonElement>;
}) {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const owner = isLoaded && isSignedIn ? userId ?? null : null;
  const runOwned = useOwnerRequestScope(owner, getToken);
  const { data, error, isLoading, mutate } = useApi<{ devices: Device[] }>(owner ? PATH : null, { revalidateOnFocus: true });
  const requestPending = useRef(false);
  const [selection, setSelection] = useState<{ owner: string; id: string } | null>(null);
  const [reply, setReply] = useState<{ owner: string; action: Action; loading: boolean; result?: Result } | null>(null);
  const devices = data?.devices ?? [];
  const selected = devices.find((device) => selection?.owner === owner && device.id === selection?.id)
    ?? devices.find((device) => device.online) ?? devices[0];
  const status = reply?.owner === owner ? reply : null;
  const result = status?.result;
  const success = result && ["opened", "queued", "saved"].includes(result.code);
  const downloadAction = download && <Button variant="secondary" className="min-h-11" disabled={status?.loading}
    onClick={(event) => { download(event); close(); }}>Download replay</Button>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const action = submitter?.value === "save" ? "save" : "open";
    if (!owner || !selected || (action === "open" && !selected.online) || requestPending.current) return;
    requestPending.current = true;
    setReply({ owner, action, loading: true });
    try {
      const response = await runOwned(owner, (token, signal) => apiCall<Result>(token, PATH, {
        method: "POST", signal, body: JSON.stringify({ gameId, handle, deviceId: selected.id, action }),
      }), 45_000);
      setReply({ owner, action, loading: false, result: response });
    } catch (cause) {
      const code = (cause as ClientApiError)?.code || "request_failed";
      setReply({ owner, action, loading: false, result: { code } });
      if (code === "agent_offline" || code === "device_unavailable") void mutate();
    } finally {
      requestPending.current = false;
    }
  }

  return <div role="presentation" onClick={(event) => event.stopPropagation()}>
    <Modal open onClose={close} title="Open in StarCraft" description="Choose a paired PC to watch this replay." size="sm">
      {!isLoaded || isLoading ? <div className="space-y-3" role="status">
        <p className="text-body text-text-muted">Checking your paired PCs…</p>
        <div className="h-11 rounded-md bg-bg-elevated motion-safe:animate-pulse" aria-hidden />
      </div> : !owner ? <div className="space-y-3">
        <p className="text-body text-text-muted">Sign in to send a replay to your PC, or use Download replay.</p>
        {downloadAction}
      </div>
      : error ? <div className="space-y-3">
        <p className="text-body text-text-muted" role="alert">We couldn’t check your paired PCs. You can still download the replay.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="min-h-11" onClick={() => void mutate()}>Retry</Button>
          {downloadAction}
        </div>
      </div> : devices.length === 0 ? <div className="space-y-3">
        <p className="text-body text-text-muted">
          Pair the SC2 Tools desktop agent on your gaming PC to open replays there.
        </p>
        {downloadAction}
      </div> : <form className="space-y-4" onSubmit={submit}>
        <label className="grid min-w-0 gap-2 text-body-sm font-medium text-text">
          Desktop PC
          <select
            value={selected?.id ?? ""}
            onChange={(event) => { setSelection({ owner, id: event.target.value }); setReply(null); }}
            disabled={status?.loading}
            className="min-h-11 w-full rounded-md border border-border-strong bg-bg-elevated px-3 text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {devices.map((device) => <option key={device.id} value={device.id}>
              {device.label}{device.online ? "" : " (offline or needs update)"}
            </option>)}
          </select>
        </label>
        <p className="text-body-sm text-text-muted">{selected?.online
          ? "Open the replay now or save it to the Watch later folder on your PC."
          : "Your PC is offline or needs an agent update. Queue the replay for later or use Download replay."}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" value="open" className="min-h-11" disabled={!selected?.online || status?.loading}
            loading={status?.loading && status.action === "open"}>Open now</Button>
          <Button type="submit" value="save" className="min-h-11" variant="secondary" disabled={status?.loading}
            loading={status?.loading && status.action === "save"}>Send to my PC</Button>
          {(!selected?.online || (result && !success)) && downloadAction}
        </div>
        {result ? <p role={success ? "status" : "alert"} className="text-body-sm text-text">
          {result.code === "version_missing"
            ? `Saved to Watch later. StarCraft II build ${result.build ?? "for this replay"} is missing from this PC.`
            : resultText[result.code] ?? "We couldn’t confirm this request. Check your PC or use Download replay."}
        </p> : null}
      </form>}
    </Modal>
  </div>;
}
