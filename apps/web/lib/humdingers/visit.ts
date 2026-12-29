import { deviceSaves } from "./device";
import { enqueue } from "./outbox";
import { newSessionId, PlayTracker } from "./playTracker";
import { localProgress } from "./saveSync";
import { canRecordTapes, tapeSource, TAPE_EVERY_MS } from "./tapeSync";

/** Both launchers use the same clock, replay format and durable event queue. */
export function visit(owner: string, frame: () => HTMLIFrameElement | null, sync: () => void, warn: () => void) {
  const saves = deviceSaves(owner, sync);
  const tracker = new PlayTracker(report => {
    enqueue(owner, { report, at: Date.now(), reportId: newSessionId() }, warn);
    sync();
  }, () => localProgress(saves.storage));
  const record = canRecordTapes();
  let started = false;
  let ended = false;
  function loaded() {
    const view = frame()?.contentWindow;
    if (!view || started) return;
    started = true;
    for (const type of ["keydown", "pointerdown", "touchstart"]) {
      view.addEventListener(type, () => tracker.input(), { capture: true, passive: true });
    }
    tracker.loaded();
  }
  function checkpoint(final = false) {
    if (!started) return;
    tracker.report(final);
    if (!record || ended) return;
    try {
      const tape = tapeSource(frame()?.contentWindow);
      const chunk = tape?.take();
      if (chunk && tape) {
        ended = !!chunk.end;
        enqueue(owner, { session: tracker.session, chunk, summary: tape.summary(), final: final || ended }, warn);
        sync();
      }
    } catch { warn(); }
  }
  const tick = window.setInterval(() => {
    if (Array.from(navigator.getGamepads?.() ?? []).some(pad => pad?.buttons.some(b => b.pressed))) tracker.input();
    tracker.tick(document.visibilityState === "visible");
  }, 1000);
  const timer = window.setInterval(checkpoint, TAPE_EVERY_MS);
  const hide = () => checkpoint(true);
  const visibility = () => document.hidden ? checkpoint() : sync();
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", hide);
  return {
    config: { v: 1 as const, admin: false, record, battleScope: owner, storage: saves.game },
    saves, loaded, checkpoint,
    dispose() {
      checkpoint(true);
      window.clearInterval(tick);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
    },
  };
}
