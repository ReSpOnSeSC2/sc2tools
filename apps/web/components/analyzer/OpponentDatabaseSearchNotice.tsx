import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import type { ClientApiError } from "@/lib/clientApi";
import { requestErrorKind } from "@/lib/requestErrors";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";

const RETRY_AFTER_MS = [5_000, 15_000, 30_000];
const BUILD_AFTER_MS = [5_000, 10_000, 15_000, 20_000, 30_000, 40_000];
type DatabaseSearch = NonNullable<OpponentIdentityCandidatesResponse["scope"]["community"]>;

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

function connectionState() {
  return !navigator.onLine ? "offline" : document.hidden ? "hidden" : "online";
}

function interruption(error: ClientApiError) {
  const kind = requestErrorKind(error);
  if (error.status === 429 || kind === "rate_limited") return "Too many searches. Please wait before retrying.";
  if (kind === "busy") return "The site-wide replay search is busy.";
  if (kind === "timeout") return "The site-wide replay search timed out.";
  if (kind === "network" && !error.status) return "The connection to SC2 Tools was interrupted.";
  return error.message || "The site-wide replay search could not finish.";
}

/** A single retry budget survives transitions between a cold index and
 * transport errors. The parent scopes the notice to the resource key. */
export function OpponentDatabaseSearchNotice({
  retry, refreshing, live = false, autoRetry = true, reason, retryAfterMs, error, previous = false,
}: {
  retry: () => Promise<unknown>;
  refreshing: boolean;
  live?: boolean;
  autoRetry?: boolean;
  reason?: DatabaseSearch["reason"];
  retryAfterMs?: number;
  error?: ClientApiError;
  previous?: boolean;
}) {
  const connection = useSyncExternalStore(subscribe, connectionState, () => "online");
  const [attempts, setAttempts] = useState(0);
  const [pending, setPending] = useState(false);
  const busy = pending || refreshing;
  const clientError = error && error.status >= 400 && error.status < 500;
  const transient = !error || error.status === 408 || error.status === 503
    || (!clientError && ["network", "timeout", "busy"].includes(requestErrorKind(error)));
  const schedule = reason === "index_building" && !error ? BUILD_AFTER_MS : RETRY_AFTER_MS;
  const delay = autoRetry && transient && schedule[attempts];
  const wait = retryAfterMs && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 0;
  const [cooling, setCooling] = useState(Boolean(wait));
  useEffect(() => {
    setCooling(Boolean(wait));
    if (!wait || busy) return;
    const timer = window.setTimeout(() => setCooling(false), wait);
    return () => window.clearTimeout(timer);
  }, [wait, busy, error]);

  const refresh = useCallback(async () => {
    setPending(true);
    try {
      await retry();
    } catch {
      // SWR exposes request errors on the parent panel.
    } finally {
      setPending(false);
    }
  }, [retry]);

  useEffect(() => {
    if (busy || !delay || connection !== "online") return;
    const timer = window.setTimeout(() => {
      setAttempts(count => count + 1);
      void refresh();
    }, Math.max(delay, wait));
    return () => window.clearTimeout(timer);
  }, [busy, delay, refresh, wait, connection]);

  const message = error ? interruption(error)
    : reason === "index_building" ? "SC2 Tools is preparing the site-wide replay search."
    : reason === "busy" ? "The site-wide replay search is busy."
    : "The site-wide replay search is temporarily unavailable.";
  const offline = connection === "offline";
  return (
    <div role={error ? "alert" : "status"} className="flex flex-wrap items-center justify-between gap-2 text-caption leading-relaxed text-warning">
      <p className="min-w-0 [overflow-wrap:anywhere]">
        {previous ? <strong>Showing the previous comparison. </strong> : null}
        {message}
        {live ? " Possible identities stay hidden until the search completes." : ""}
        {busy ? " Retrying…" : offline ? " Waiting for a connection." : delay ? " We’ll retry automatically." : ""}
      </p>
      <Button
        variant="secondary"
        className="min-h-11"
        disabled={busy || cooling || offline}
        onClick={() => void refresh()}
      >
        {previous ? "Retry comparison" : error ? "Try again" : "Retry database search"}
      </Button>
    </div>
  );
}
