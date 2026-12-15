import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { ClientApiError } from "@/lib/clientApi";
import { formatNumber } from "@/lib/i18n/format";
import { opponentRace } from "@/lib/opponentPresentation";
import { requestErrorKind } from "@/lib/requestErrors";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";

const RETRY_AFTER_MS = [5_000, 15_000, 30_000];
// Six checks over the first two minutes, then one per minute for eight
// more minutes. Every interval starts after the last response settles.
const BUILD_AFTER_MS = [5_000, 10_000, 15_000, 20_000, 30_000, 40_000, ...Array<number>(8).fill(60_000)];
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

/** Successful preparation responses have a separate budget. A late timeout
 * can still recover, and switching stages cannot restart either schedule.
 * The parent scopes the notice to the resource key. */
export function OpponentDatabaseSearchNotice({
  retry, refreshing, live = false, autoRetry = true, reason, preparation, race, retryAfterMs, error, previous = false,
}: {
  retry: () => Promise<unknown>;
  refreshing: boolean;
  live?: boolean;
  autoRetry?: boolean;
  reason?: DatabaseSearch["reason"];
  preparation?: DatabaseSearch["preparation"];
  race?: string | null;
  retryAfterMs?: number;
  error?: ClientApiError;
  previous?: boolean;
}) {
  const connection = useSyncExternalStore(subscribe, connectionState, () => "online");
  const [attempts, setAttempts] = useState({ check: 0, failure: 0, manual: 0 });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const retryRef = useRef(retry);
  useLayoutEffect(() => { retryRef.current = retry; }, [retry]);
  const busy = pending || refreshing;
  const clientError = error && error.status >= 400 && error.status < 500;
  const transient = !error || error.status === 408 || error.status === 503
    || (!clientError && ["network", "timeout", "busy"].includes(requestErrorKind(error)));
  const preparing = reason === "index_building" && !error;
  const delay = autoRetry && transient && (preparing ? BUILD_AFTER_MS[attempts.check] : RETRY_AFTER_MS[attempts.failure]);
  const wait = retryAfterMs && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 0;
  const [cooling, setCooling] = useState(Boolean(wait));
  useEffect(() => {
    setCooling(Boolean(wait));
    if (!wait || busy) return;
    const timer = window.setTimeout(() => setCooling(false), wait);
    return () => window.clearTimeout(timer);
  }, [wait, busy, attempts, error?.status]);

  const refresh = useCallback(async (kind: "check" | "failure" | "manual") => {
    if (inFlight.current || connectionState() !== "online") return;
    inFlight.current = true;
    setPending(true);
    try {
      await retryRef.current();
    } catch {
      // SWR exposes request errors on the parent panel.
    } finally {
      inFlight.current = false;
      // A fast response can batch both pending changes. Advance the cycle
      // even when the next interval and profile count are identical.
      setAttempts(current => ({ ...current, [kind]: current[kind] + 1 }));
      setPending(false);
    }
  }, []);

  const remaining = useRef<number | null>(null);
  useEffect(() => {
    remaining.current = null;
  }, [busy, delay, preparing, attempts, wait]);
  useEffect(() => {
    if (busy || !delay || connection !== "online") return;
    // Pause the current interval while hidden or offline. Frequent tab
    // switches should neither spend a check nor restart a full minute.
    const started = Date.now();
    const interval = remaining.current ?? Math.max(delay, wait);
    const timer = window.setTimeout(() => {
      void refresh(preparing ? "check" : "failure");
    }, interval);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, interval - (Date.now() - started));
    };
  }, [busy, delay, preparing, attempts, refresh, wait, connection]);

  const offline = connection === "offline";
  const disabled = busy || cooling || offline;
  if (preparing) {
    const queued = preparation?.stage === "queued";
    const count = preparation?.stage === "building" ? preparation.profiles : undefined;
    const knownRace = opponentRace(race);
    const label = knownRace && knownRace !== "Random" ? `${knownRace} ` : "";
    const stopped = autoRetry && !delay;
    const active = connection === "online" && (busy || Boolean(delay));
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 text-caption leading-relaxed text-text-muted">
        <div role="status" aria-live="polite" aria-atomic="true" className="flex min-w-0 flex-[1_1_14rem] items-start gap-2">
          {active ? <Loader2 aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-accent-cyan motion-safe:animate-spin" /> : null}
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-semibold text-text">{queued ? "Site-wide replay search queued" : "Preparing the site-wide replay search"}</p>
            {count != null && Number.isSafeInteger(count) && count >= 0 ? (
              <p className="tabular-nums">{formatNumber(count)} {label}{count === 1 ? "profile" : "profiles"} prepared so far.</p>
            ) : null}
            <p>{offline ? "Waiting for a connection."
              : busy && !delay ? "Checking for results…"
              : stopped ? "Automatic checks have stopped. Check again to see if results are ready."
              : !autoRetry ? "Check again to see if results are ready."
              : "Results will appear here automatically."}</p>
          </div>
        </div>
        {stopped || !autoRetry ? (
          <Button variant="secondary" className="min-h-11" disabled={disabled} onClick={() => void refresh("manual")}>
            Check again
          </Button>
        ) : null}
      </div>
    );
  }

  const message = error ? interruption(error)
    : reason === "busy" ? "The site-wide replay search is busy."
    : "The site-wide replay search is temporarily unavailable.";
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
        disabled={disabled}
        onClick={() => void refresh("manual")}
      >
        {previous ? "Retry comparison" : error ? "Try again" : "Retry database search"}
      </Button>
    </div>
  );
}
