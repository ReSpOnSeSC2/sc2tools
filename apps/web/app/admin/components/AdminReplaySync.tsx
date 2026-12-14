"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useId, useRef, useState } from "react";
import { apiCall, type ClientApiError } from "@/lib/clientApi";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Select } from "@/components/ui/Select";
import { ReplaySyncStatusCard, validSyncStatus, type ReplaySyncMode, type ReplaySyncStatus,
  type SyncControls } from "@/components/replaySync/ReplaySyncStatus";

type Approval = { mode: ReplaySyncMode; reason: string; supersedeRunId?: string };

export function AdminReplaySync({ userId }: { userId: string }) {
  const { userId: adminId } = useAuth();
  return <ReplaySyncStatusCard key={JSON.stringify([adminId, userId])} adminUserId={userId}>
    {controls => <OverrideForm userId={userId} {...controls} />}
  </ReplaySyncStatusCard>;
}

function OverrideForm({ userId, status, update, refresh }: SyncControls & { userId: string }) {
  const { getToken } = useAuth();
  const instructions = useId();
  const reasonId = useId(), modeId = useId();
  const pending = useRef<AbortController | null>(null);
  const [mode, setMode] = useState<ReplaySyncMode>("incremental");
  const [reason, setReason] = useState("");
  const [supersedeRunId, setSupersedeRunId] = useState<string>();
  const [review, setReview] = useState<Approval>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approved, setApproved] = useState(false);
  const active = status.activeRun;
  const granted = status.override !== null;
  const valid = reason.trim().length >= 5 && reason.trim().length <= 300
    && (!active || supersedeRunId === active.id);
  useEffect(() => () => pending.current?.abort(), []);

  async function approve() {
    if (!review || pending.current) return;
    if (granted || active?.id !== review.supersedeRunId) {
      setReview(undefined);
      setSupersedeRunId(undefined);
      setError("The run changed during review. Check its latest status before approving.");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await apiCall<ReplaySyncStatus>(getToken,
        `/v1/admin/users/${encodeURIComponent(userId)}/replay-sync/override`,
        { method: "POST", body: JSON.stringify(review), signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!validSyncStatus(result) || !result.override) {
        setError("Approval could not be verified. Check the refreshed status before retrying.");
        refresh();
        return;
      }
      setApproved(true);
      setReason("");
      setMode("incremental");
      update(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      const code = (err as ClientApiError)?.status;
      setError(code === 409 ? "The run or its approval changed. Review the latest status and try again."
        : code === 403 ? "You need administrator access to grant an override."
        : "Approval could not be verified. Check the refreshed status before retrying.");
      refresh();
    } finally {
      if (!controller.signal.aborted) {
        setSupersedeRunId(undefined);
        setReview(undefined);
        setBusy(false);
        pending.current = null;
      }
    }
  }

  return <div className="space-y-3 text-caption">
    {error ? <p role="alert" className="text-danger">{error}</p> : null}
    {granted ? <p role="status" className="text-text-muted">
      {approved ? "Approval recorded. " : ""}An existing approval must be used or expire before another can be granted.
    </p> : <>
      <p className="text-text-muted">Grant one run for troubleshooting or a migration. The approval expires in one hour.
        {" "}The user starts it from their desktop app.</p>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1 font-semibold">
          <label htmlFor={modeId}>Next desktop re-sync</label>
          <Select id={modeId} value={mode} onChange={event => setMode(event.target.value as ReplaySyncMode)} disabled={busy}>
            <option value="incremental">Allow an early incremental check</option>
            <option value="force">Force reprocessing of eligible replays</option>
          </Select>
          <span className="block font-normal text-text-muted">{mode === "force"
            ? "Bypass the cooldown and reprocess even current games. Large libraries can take a long time."
            : "Bypass the cooldown and skip games with current analysis."}</span>
        </div>
        <div className="min-w-0 space-y-1 font-semibold">
          <label htmlFor={reasonId}>Reason for approval</label>
          <Input id={reasonId} required minLength={5} maxLength={300} value={reason}
            onChange={event => setReason(event.target.value.replace(/\p{Cc}/gu, " "))} disabled={busy}
            autoComplete="off" aria-describedby={instructions} className="font-normal" />
          <span id={instructions} className="block font-normal text-text-muted">
            Recorded in the audit log. Use 5–300 characters and omit private details.
          </span>
        </div>
      </div>
      {active ? <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-warning/10 p-3 text-text">
        <input type="checkbox" checked={supersedeRunId === active.id} disabled={busy}
          onChange={event => setSupersedeRunId(event.target.checked ? active.id : undefined)} />
        Supersede the {active.stalled ? "stalled" : "active"} run. This ends its authorization immediately.
      </label> : null}
      <Button size="sm" disabled={!valid || busy} onClick={() => {
        setError("");
        setApproved(false);
        setReview({ mode, reason: reason.trim(), ...(active ? { supersedeRunId: active.id } : {}) });
      }}>Review one-time override</Button>
    </>}
    <ConfirmDialog open={Boolean(review)} title="Approve one desktop re-sync?"
      confirmLabel="Approve one run" intent={review?.mode === "force" || review?.supersedeRunId ? "danger" : "primary"}
      focusCancel loading={busy} onClose={() => { if (!pending.current) setReview(undefined); }}
      onConfirm={() => void approve()}>
      <div className="space-y-2 text-body [overflow-wrap:anywhere]">
        <p>Account <strong>{userId}</strong> can {review?.mode === "force"
          ? "reprocess all eligible replays, including current games" : "start an early incremental check"} within one hour.</p>
        {review?.supersedeRunId ? <p className="font-semibold text-warning">The existing run will lose authorization immediately.</p> : null}
        <p className="text-caption text-text-muted">Audit reason</p>
        <p>{review?.reason}</p>
      </div>
    </ConfirmDialog>
  </div>;
}
