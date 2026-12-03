import { adBreakLine, type AdBreakNotice } from "@/lib/multichat/adBreakNotice";

const TONE = {
  hold: "border-warning/60 bg-warning/15",
  clear: "border-success/50 bg-success/10",
  info: "border-border bg-bg-elevated",
} as const;

/**
 * Tells the streamer a between-game Twitch ad break is coming or running, so
 * the next game is not queued into it. Lives in the Dock only and makes no
 * sound. The words are spoken from a live region that is always mounted, so a
 * screen reader hears each phase once, including "over, clear to queue". It
 * carries no role, so it is never mistaken for one of the Dock's error alerts.
 * The card and its running clock are for the eye only and never re-announce.
 */
export function DockAdBreakBanner({ adBreak, now }: { adBreak: AdBreakNotice | null; now: number }) {
  const line = adBreakLine(adBreak, now);
  return <>
    <p aria-live="assertive" aria-atomic="true" data-ad-break="spoken" className="sr-only">{line ? `${line.title}. ${line.detail}` : ""}</p>
    {line ? <div aria-hidden="true" data-ad-break={line.tone}
      className={`flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 ${TONE[line.tone]}`}>
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold text-text">{line.title}</p>
        <p className="text-caption text-text">{line.detail}</p>
      </div>
      {line.countdown ? <span className="shrink-0 font-mono text-h3 tabular-nums text-text">{line.countdown}</span> : null}
    </div> : null}
  </>;
}
