"use client";

import { createContext, Suspense, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useApi } from "@/lib/clientApi";
import { useFilters } from "@/lib/filterContext";
import type { OpponentIdentityCandidatesResponse } from "./OpponentIdentityCandidates.types";
import { DossierSkeleton } from "./OpponentDossierStates";

type Mode = "barcode" | "aliases" | null;

/** Keep the request and the panel on one authenticated, revision-scoped
 * SWR subscription. Read the getters even while the JS chunk is pending. */
export function useIdentityRequest(pulseId: string, mode: Mode, dbRev: number) {
  const path = mode
    ? `/v1/opponents/${encodeURIComponent(pulseId)}/identity-candidates${mode === "aliases" ? "?aliases=1" : ""}#${dbRev}`
    : null;
  const { data, error, isLoading, isValidating, isPreviousData, mutate } =
    useApi<OpponentIdentityCandidatesResponse>(path, {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      refreshInterval: 0,
      keepPreviousData: false,
      shouldRetryOnError: false,
    }, { timeoutMs: 30_000 });
  return { path, pulseId, dbRev, mode, data, error, isLoading, isValidating, isPreviousData, mutate };
}

export type IdentityRequest = ReturnType<typeof useIdentityRequest>;
export const IdentityRequestContext = createContext<IdentityRequest | null>(null);

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("hashchange", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

function intent() {
  if (document.hidden) return "hidden";
  return window.location.hash === "#dossier-identity" ? "direct" : "visible";
}

/** This boundary stays mounted from the profile skeleton through the full
 * dossier. A direct link may start only the barcode endpoint, whose server
 * eligibility check precedes the database search. Never request aliases
 * until the owner has explicitly asked on a loaded, named character. */
export function DossierIdentityRequest({ pulseId, mode, selectedBarcode = false, children }: {
  pulseId: string;
  mode: Mode | "pending";
  selectedBarcode?: boolean;
  children: ReactNode;
}) {
  const { dbRev } = useFilters();
  const page = useSyncExternalStore(subscribe, intent, () => "hidden");
  const [started, setStarted] = useState<{ mode: Mode; dbRev: number } | null>(null);
  // Do not start speculative work in background tabs. Once started, leave
  // the subscription mounted so the panel can pause its own retry timer.
  const wanted = mode === "pending" ? (page === "visible" && !selectedBarcode ? null : "barcode") : mode;
  const active = page !== "hidden" || (started?.mode === wanted && started.dbRev === dbRev) ? wanted : null;
  useEffect(() => {
    setStarted(active ? { mode: active, dbRev } : null);
  }, [active, dbRev]);
  const request = useIdentityRequest(pulseId, active, dbRev);
  useEffect(() => {
    // On a direct visit the section itself is waiting for the profile.
    // Ordinary visits load this chunk lazily through next/dynamic.
    if (active && mode === "pending") void import("./OpponentIdentityCandidates").catch(() => {});
  }, [active, mode]);
  // A route-level fallback would hide the authenticated request owner.
  // React runs layout cleanups when hiding it, aborting the in-flight GET
  // even if only a lazy panel is waiting for its first chunk.
  return (
    <IdentityRequestContext.Provider value={request}>
      <Suspense fallback={<DossierSkeleton />}>{children}</Suspense>
    </IdentityRequestContext.Provider>
  );
}
