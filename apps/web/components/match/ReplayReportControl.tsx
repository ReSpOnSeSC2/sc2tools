"use client";

import { useRef, type Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SkeletonBar, SkeletonRegion } from "@/components/ui/Skeleton";
import { useReplayAccept } from "@/components/instant/useReplayAccept";
import { seatLabel, type RoomAction, type Seat } from "@/lib/matchRoom";
import type { ReplayOutcome } from "@/lib/matchRoomReplay";
import { RoomButton } from "./RoomButton";
import { useRoomReplay } from "./useRoomReplay";

function ReplayOutcomes({ blocked, report }: { blocked: boolean; report: (outcome: ReplayOutcome) => void }) {
  return <div className="space-y-3">
    <p className="text-body text-text-muted">Choose your result to report it to the room.</p>
    <div className="grid gap-2">
      <RoomButton variant="secondary" fullWidth blocked={blocked} onClick={() => report("Win")}>I won</RoomButton>
      <RoomButton variant="secondary" fullWidth blocked={blocked} onClick={() => report("Loss")}>I lost</RoomButton>
    </div>
  </div>;
}

function useReportInput() {
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const accept = useReplayAccept();
  return { input, trigger, accept, choose: () => input.current?.click() };
}

export type ReplayReportFeedback = { actionError: string; connectionError: string; reconnect: () => void };

export function ReplayReportControl({ ref, roomId, seat, blocked, send, feedback }: {
  ref: Ref<HTMLDivElement>; roomId: string; seat: Seat; blocked: boolean; send: (action: RoomAction) => Promise<boolean>;
  feedback: ReplayReportFeedback;
}) {
  const { input, trigger, accept, choose } = useReportInput();
  const { state, sending, read, report, close } = useRoomReplay({ roomId, seat, send });
  return <>
    <div ref={ref} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed border-line p-2"
      onDragOver={event => { event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); if (!blocked) void read(event.dataTransfer.files); }}>
      <RoomButton ref={trigger} variant="secondary" blocked={blocked} onClick={choose}>Choose replay</RoomButton>
      <span className="text-caption text-text-muted">Or drop one replay here. The file stays on this device.</span>
      <input ref={input} type="file" hidden aria-label="Match replay" accept={accept ? ".SC2Replay" : undefined}
        onChange={event => { void read(event.currentTarget.files); event.currentTarget.value = ""; }} />
    </div>
    <Modal open={state.kind !== "idle"} onClose={close} title={"Report replay as " + seatLabel(seat)}
      description="The room receives the winner, map, timing and room-specific fingerprints when you report. Player names stay on this device."
      returnFocusRef={trigger} size="sm">
      {state.kind === "reading" && <SkeletonRegion label="Reading replay" className="space-y-2">
        <p className="text-body text-text">Reading replay on this device…</p>
        <SkeletonBar className="h-11 w-full" />
        <SkeletonBar className="h-11 w-full" />
      </SkeletonRegion>}
      {state.kind === "ready" && <>
        <ReplayOutcomes blocked={blocked || sending} report={outcome => { void report(outcome); }} />
        {state.failed && <p role="alert" className="text-body text-danger">
          {feedback.actionError || "The report could not be saved. Try reporting again."}
        </p>}
      </>}
      {feedback.connectionError && <div className="space-y-2">
        <p role="alert" className="text-body text-danger">{feedback.connectionError}</p>
        <Button variant="secondary" onClick={feedback.reconnect}>Retry connection</Button>
      </div>}
      {sending && <p role="status" className="text-caption text-text-muted">Sending report…</p>}
      {state.kind === "error" && <div className="space-y-3">
        <p role="alert" className="text-body text-danger">{state.message}</p>
        <RoomButton variant="secondary" blocked={blocked} onClick={choose}>Choose another replay</RoomButton>
      </div>}
    </Modal>
  </>;
}
