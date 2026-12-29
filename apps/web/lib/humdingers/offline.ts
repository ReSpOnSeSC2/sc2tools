import { DOWNLOAD_OWNER, dirtyKey } from "./device";
import { setHostConfig } from "./tapeSync";
import { visit } from "./visit";

const owner = localStorage.getItem(DOWNLOAD_OWNER);
if (owner && location.pathname === "/play/humdingers" && navigator.serviceWorker.controller) launch(owner);

function launch(player: string) {
  const bar = document.querySelector("aside")!;
  const status = bar.querySelector("span")!;
  const link = bar.querySelector("a")!;
  const frame = document.createElement("iframe");
  frame.title = "Humdingers";
  frame.allow = "fullscreen; autoplay; gamepad";
  frame.allowFullscreen = true;
  const show = (text: string, signIn = false) => {
    bar.hidden = false;
    link.hidden = !signIn;
    status.textContent = text + " ";
  };
  bar.querySelector("button")!.onclick = () => { bar.hidden = true; frame.focus(); };
  show("Offline · Progress and replays stay here until sync.");
  let bridge: HTMLIFrameElement | null = null;
  function reconnect() {
    if (!navigator.onLine || !localStorage.getItem(dirtyKey(player))) return;
    if (bridge) {
      bridge.contentWindow?.postMessage("humdingers:flush", location.origin);
      return;
    }
    const child = document.createElement("iframe");
    bridge = child;
    child.hidden = true;
    child.title = "Account sync";
    child.src = "/play/humdingers?sync=1";
    document.body.append(child);
    show("Connecting…");
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", receive);
      child.remove();
      bridge = null;
      show("Save first, then sign in to sync.", true);
    }, 30000);
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== child.contentWindow || event.data?.type !== "humdingers:sync") return;
      clearTimeout(timeout);
      if (event.data.owner !== player) {
        window.removeEventListener("message", receive);
        child.remove();
        bridge = null;
        show("Save first, then open with the original account.", true);
      } else if (event.data.ok) {
        show("Synced");
        setTimeout(() => { if (status.textContent === "Synced ") bar.hidden = true; }, 3000);
      } else show("Sync pending. Check your connection or sign in again.", true);
    }
    window.addEventListener("message", receive);
    child.addEventListener("error", () => window.removeEventListener("message", receive));
  }
  const session = visit(player, () => frame, reconnect, () => show("Storage problem. Some activity may be missing."));
  window.addEventListener("online", () => { session.checkpoint(); reconnect(); });
  setHostConfig(session.config);
  frame.onload = () => {
    if (!(frame.contentWindow as (Window & { G?: unknown }) | null)?.G) {
      show("Download missing. Open online to download again.", true);
      return;
    }
    frame.focus();
    session.loaded();
  };
  frame.src = "/play/humdingers.html?offline=1";
  document.body.prepend(frame);
  window.addEventListener("offline", () => show("Offline · Saved on this device"));
  window.setInterval(reconnect, 60000);
}
