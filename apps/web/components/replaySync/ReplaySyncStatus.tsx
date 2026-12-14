"use client";

import type { ReactNode } from "react";
import { useApi } from "@/lib/clientApi";
import { formatDateTime } from "@/lib/i18n/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { RequestError } from "@/components/ui/RequestError";

export type ReplaySyncMode = "incremental" | "force";
export type ReplaySyncStatus = {
  nextEligibleAt: string | null;
  activeRun: { id: string; startedAt: string; updatedAt: string; stalled: boolean } | null;
  override: { mode: ReplaySyncMode; expiresAt: string } | null;
};

const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
export function validSyncStatus(status?: ReplaySyncStatus): status is ReplaySyncStatus {
  if (!status || (status.nextEligibleAt !== null && !date(status.nextEligibleAt))) return false;
  const run = status.activeRun, grant = status.override;
  return (run === null || Boolean(run && typeof run.id === "string" && run.id.trim()
    && date(run.startedAt) && date(run.updatedAt) && typeof run.stalled === "boolean"))
    && (grant === null || Boolean(grant && ["incremental", "force"].includes(grant.mode) && date(grant.expiresAt)));
}

export type SyncControls = {
  status: ReplaySyncStatus;
  refresh: () => void;
  update: (status: ReplaySyncStatus) => void;
};

/** Manual desktop runs are account-wide. Archive coverage has its own endpoint. */
export function ReplaySyncStatusCard({ adminUserId, children }: {
  adminUserId?: string;
  children?: (controls: SyncControls) => ReactNode;
}) {
  const path = adminUserId === undefined
    ? "/v1/replay-sync/status"
    : `/v1/admin/users/${encodeURIComponent(adminUserId)}/replay-sync`;
  const { data, error, isLoading, isValidating, isPreviousData, mutate } = useApi<ReplaySyncStatus>(path, {
    keepPreviousData: false, revalidateOnFocus: true,
    refreshInterval: latest => latest?.activeRun ? 15_000 : latest?.override ? 30_000 : 60_000,
  });
  const refresh = () => void mutate();
  const status = !isPreviousData && validSyncStatus(data) ? data : null;

  return <Card padded>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body font-semibold text-text">Replay library re-sync</h2>
        <Button variant="ghost" size="sm" disabled={isValidating} onClick={refresh}>
          {isValidating ? "Checking…" : "Refresh re-sync status"}
        </Button>
      </div>
      {error ? <RequestError error={error} onRetry={refresh} /> : isLoading || isPreviousData ? (
        <p role="status" className="text-caption text-text-muted">Checking this account…</p>
      ) : !status ? (
        <p role="alert" className="text-caption text-warning">Couldn’t verify re-sync status. Refresh to check again.</p>
      ) : <>
        <RunStatus status={status} />
        <p className="text-caption leading-relaxed text-text-muted">
          One manual re-sync per account every 24 hours, measured from the start even if cancelled or interrupted.
          {" "}New games still sync normally.
        </p>
        {children ? children({ status, refresh, update: result => void mutate(result, { revalidate: false }) }) : (
          <p className="text-caption leading-relaxed text-text-muted">
            In the desktop app, choose <strong>All time</strong>, save settings, then use{" "}
            <strong>Settings → Maintenance → Re-sync replay library</strong>. The app checks for missing games and
            outdated analysis and skips current results unless a full reprocess is approved.
          </p>
        )}
      </>}
    </div>
  </Card>;
}

function RunStatus({ status }: { status: ReplaySyncStatus }) {
  // Both dates are null once expired on the server. A fast client clock
  // must not clear an account's cooldown or pending approval early.
  const { activeRun, nextEligibleAt, override: grant } = status;
  return <div role="status" className="space-y-2 rounded-lg bg-bg-elevated p-3 text-caption text-text">
    {activeRun ? <>
      <Badge variant={activeRun.stalled ? "warning" : "cyan"}>{activeRun.stalled ? "Re-sync stalled" : "Re-sync in progress"}</Badge>
      <p>Started {formatDateTime(activeRun.startedAt)} · Last update {formatDateTime(activeRun.updatedAt)}</p>
      <p>{activeRun.stalled ? "Check the desktop app that started this run. Contact support if it cannot resume." :
        "Only one re-sync can run at a time. Check progress in the desktop app that started it."}</p>
      {nextEligibleAt ? <p>Next regular re-sync available {formatDateTime(nextEligibleAt)}.</p> : null}
    </> : grant ? <>
      <Badge variant="success">One run approved</Badge>
      <p>{grant.mode === "force" ? "Reprocess every eligible replay" : "Run an early incremental check"}.
        {" "}Start in the desktop app before {formatDateTime(grant.expiresAt)}.</p>
    </> : nextEligibleAt ? <p>Next re-sync available <strong>{formatDateTime(nextEligibleAt)}</strong></p>
      : <p className="font-semibold">Ready for an incremental re-sync</p>}
  </div>;
}
