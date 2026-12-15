import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";

const RETRY_AFTER_MS = [5_000, 15_000, 30_000];

/**
 * The first request can finish before the replay index is ready. This notice
 * exists only while history is available but database search is unavailable.
 * Its resource key resets the budget when the opponent or database changes.
 */
export function OpponentDatabaseSearchNotice({ retry, refreshing, live = false, autoRetry = true }: {
  retry: () => Promise<unknown>;
  refreshing: boolean;
  live?: boolean;
  autoRetry?: boolean;
}) {
  const [attempts, setAttempts] = useState(0);
  const [pending, setPending] = useState(false);
  const busy = pending || refreshing;
  const delay = autoRetry ? RETRY_AFTER_MS[attempts] : undefined;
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
    if (busy || !delay) return;
    const timer = window.setTimeout(() => {
      setAttempts(count => count + 1);
      void refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [busy, delay, refresh]);

  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-caption text-warning">
      <p>
        The replay database is temporarily unavailable.{" "}
        {live ? "Possible identities stay hidden until the search completes." : "Only your replay history was searched."}
        {busy ? " Retrying…" : delay ? " We’ll retry automatically." : ""}
      </p>
      <Button
        variant="secondary"
        className="min-h-11"
        disabled={busy}
        onClick={() => void refresh()}
      >
        Retry database search
      </Button>
    </div>
  );
}
