"use client";

import { useEffect, useRef, useState } from "react";

/** The wait before the first, second and third extra request. */
export const PARTIAL_REFETCH_DELAYS_MS: readonly number[] = [2_000, 5_000, 10_000];

/**
 * Ask again a few times while an answer says more is on its way.
 *
 * `partial` is the answer's own flag. While it is true this waits, calls
 * `refetch`, and once that request has settled waits again: at most three
 * extra requests, about 2 s, 5 s and 10 s after the previous answer. Then
 * it stops for good, whatever the last answer says. There is no polling
 * beyond that. A failed request counts as one of the three. A new `scope`
 * (another opponent) starts a new count.
 *
 * Returns true while another request is still planned or under way, so the
 * caller can show a quiet "checking" line.
 *
 * Example:
 *   const checking = usePartialRefetch(record.partial, () => response.mutate(), pulseId);
 */
export function usePartialRefetch(partial: boolean, refetch: () => unknown, scope: string): boolean {
  const [progress, setProgress] = useState({ scope, used: 0 });
  const used = progress.scope === scope ? progress.used : 0;
  const latest = useRef(refetch);
  useEffect(() => {
    latest.current = refetch;
  });
  const pending = partial && used < PARTIAL_REFETCH_DELAYS_MS.length;
  useEffect(() => {
    if (!pending) return;
    let current = true;
    const settled = () => {
      if (current) setProgress({ scope, used: used + 1 });
    };
    const timer = setTimeout(() => {
      let answer: unknown;
      try {
        answer = latest.current();
      } catch {
        answer = undefined;
      }
      void Promise.resolve(answer).then(settled, settled);
    }, PARTIAL_REFETCH_DELAYS_MS[used]);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [pending, used, scope]);
  return pending;
}
