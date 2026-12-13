"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";
import { apiCall, useOwnerRequestScope } from "@/lib/clientApi";

type Props = {
  owner: string;
  available: boolean;
  permission: boolean;
  refreshing: boolean;
  refresh: () => void;
};

/** Same purpose-specific Twitch grant in settings and on the wall. */
export function ClipConnection({ owner, available, permission, refreshing, refresh }: Props) {
  const { getToken } = useAuth();
  const runOwned = useOwnerRequestScope(owner, getToken);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const popup = useRef<Window | null>(null);
  useEffect(() => () => { popup.current?.close(); }, []);

  async function connect() {
    if (busy) return;
    popup.current?.close();
    setWaiting(false);
    const opened = window.open("", "sc2tools-twitch-clips", "popup,width=620,height=760");
    if (!opened) { setError("Allow popups for SC2 Tools, then try again."); return; }
    popup.current = opened;
    setBusy(true);
    setError("");
    try {
      const result = await runOwned(owner, (token, signal) => apiCall<{ authorizeUrl: string }>(token, "/v1/me/integrations/twitch/connect", {
        method: "POST", body: JSON.stringify({ purpose: "clips" }), signal,
      }), 20_000);
      const url = new URL(result.authorizeUrl);
      if (url.origin !== "https://id.twitch.tv" || url.pathname !== "/oauth2/authorize" || url.username || url.password) throw new Error("Invalid Twitch authorization address.");
      opened.opener = null;
      opened.location.replace(url.href);
      setWaiting(true);
    } catch {
      opened.close();
      setError("Couldn’t open the Twitch connection. Try again.");
    } finally { setBusy(false); }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button variant={permission ? "secondary" : "primary"} loading={busy} disabled={!available} onClick={() => void connect()}>
        {permission ? "Reconnect clips" : "Connect clips"}
      </Button>
      <Button variant="secondary" disabled={refreshing || busy} onClick={() => { setWaiting(false); refresh(); }}>Refresh clip permission</Button>
    </div>
    {waiting ? <p role="status" className="text-caption text-text-muted">Finish connecting on Twitch, then return here and choose Refresh clip permission.</p> : null}
    {error ? <p role="alert" className="text-caption text-danger">{error}</p> : null}
  </div>;
}
